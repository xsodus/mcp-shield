import { spawn } from 'node:child_process';
import type { OutputSchema } from '../policy/output-schema.js';
import { inspect, inspectWithOllama } from '../policy/response.js';
import type { Settings } from '../storage/state.js';
import { StateError, StateStore } from '../storage/state.js';
import { acceptedFrames, frameDeadlineExpired, waitForBackpressure } from './frames.js';
import type { OllamaTransport } from '../inference/ollama.js';
import { trustedInferenceReason, trustedInferenceDetail, type InferenceReason, type InferenceDetail } from '../inference/reasons.js';

type InferenceReasonEvent = { requestId: number; method: 'tools/call'; reason: InferenceReason; detail?: InferenceDetail };
type InternalRuntime = {
  ollamaTransport?: OllamaTransport;
  inferenceReasonSink?: (event: InferenceReasonEvent) => void;
};

async function waitForStdoutCapacity(deadlineAt: number): Promise<boolean> {
  return waitForBackpressure(
    () => process.stdout.writableNeedDrain,
    timeoutMs => new Promise<boolean>(resolve => {
      const timer: NodeJS.Timeout = setTimeout(() => finish(false), timeoutMs);
      const finish = (drained: boolean): void => {
        clearTimeout(timer);
        process.stdout.removeListener('drain', onDrain);
        process.stdout.removeListener('error', onUnavailable);
        process.stdout.removeListener('close', onUnavailable);
        resolve(drained);
      };
      const onDrain = (): void => finish(true);
      const onUnavailable = (): void => finish(false);
      process.stdout.once('drain', onDrain);
      process.stdout.once('error', onUnavailable);
      process.stdout.once('close', onUnavailable);
    }),
    deadlineAt,
  );
}

function isResponseFor(value: unknown, id: string | number): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  if (message.jsonrpc !== '2.0' || JSON.stringify(message.id) !== JSON.stringify(id)) return false;
  if (Object.hasOwn(message, 'method') || Object.hasOwn(message, 'params')) return false;
  if (Object.hasOwn(message, 'result')) {
    return Object.keys(message).length === 3 && typeof message.result === 'object' && message.result !== null && !Array.isArray(message.result);
  }
  if (!Object.hasOwn(message, 'error') || Object.keys(message).length !== 3 ||
      typeof message.error !== 'object' || message.error === null || Array.isArray(message.error)) return false;
  const error = message.error as Record<string, unknown>;
  return Object.keys(error).every(key => key === 'code' || key === 'message' || key === 'data') &&
    Number.isSafeInteger(error.code) && typeof error.message === 'string';
}

export async function wrap(command: string, args: string[], state = new StateStore(), runtime: InternalRuntime = {}): Promise<void> {
  // Do not start an upstream process if persisted settings cannot be trusted.
  const initial = await state.readSettings();
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  let generation = 0;
  let initialized = false;
  let catalog: Map<string, OutputSchema | undefined> | undefined;
  let catalogMode: Settings['mode'] | undefined;
  const pending = new Map<string, { id: string | number; method: string; name?: string; generation: number; eligible: boolean; settings: Settings; cancelled: boolean; controller: AbortController }>();
  let failure: Error | undefined;
  let killTimer: NodeJS.Timeout | undefined;
  const terminate = (): void => {
    child.kill('SIGTERM');
    // A misbehaving upstream must not keep the wrapper alive indefinitely.
    killTimer ??= setTimeout(() => { child.kill('SIGKILL'); }, 500);
    killTimer.unref();
  };
  const interrupted = (): void => { terminate(); };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  const exited = new Promise<void>((resolve) => {
    child.once('error', () => { failure = new Error('Unable to start upstream server.'); resolve(); });
    child.once('exit', () => { resolve(); });
  });
  const input = (async () => {
    for await (const frame of acceptedFrames(process.stdin, initial.limits.maxFrameBytes)) {
      const request: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.data));
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('Invalid client message');
      if (!('id' in request)) {
        const notification = request as { jsonrpc?: unknown; method?: unknown; params?: unknown };
        if (notification.jsonrpc !== '2.0') throw new Error('Unsupported client notification');
        if (notification.method === 'notifications/initialized') {
          if (!initialized || Object.keys(request).some(key => key !== 'jsonrpc' && key !== 'method' && key !== 'params') ||
              (notification.params !== undefined && (typeof notification.params !== 'object' || notification.params === null ||
                Array.isArray(notification.params) || Object.keys(notification.params).length !== 0))) {
            throw new Error('Invalid initialized notification');
          }
          if (!child.stdin.write(Buffer.concat([frame.data, Buffer.from('\n')]))) {
            await new Promise<void>((resolve, reject) => {
              child.stdin.once('drain', resolve);
              child.stdin.once('error', reject);
            });
          }
          continue;
        }
        if (notification.method !== 'notifications/cancelled' ||
            typeof notification.params !== 'object' || notification.params === null || Array.isArray(notification.params) ||
            Object.keys(request).some(key => key !== 'jsonrpc' && key !== 'method' && key !== 'params')) {
          throw new Error('Unsupported client notification');
        }
        const params = notification.params as { requestId?: unknown; reason?: unknown };
        if (Object.keys(params).some(key => key !== 'requestId' && key !== 'reason') ||
            (params.requestId !== undefined && typeof params.requestId !== 'string' &&
              (typeof params.requestId !== 'number' || !Number.isSafeInteger(params.requestId))) ||
            (params.reason !== undefined && typeof params.reason !== 'string')) {
          throw new Error('Invalid cancellation notification');
        }
        const cancelled = params.requestId === undefined ? undefined : pending.get(JSON.stringify(params.requestId));
        // JSON-RPC cancellation is advisory. Ignore a valid notification that
        // does not identify a currently pending client request.
        if (cancelled !== undefined) {
          if (cancelled.method === 'initialize') throw new Error('Initialization cannot be cancelled');
          cancelled.cancelled = true;
          cancelled.controller.abort();
          if (!child.stdin.write(Buffer.concat([frame.data, Buffer.from('\n')]))) {
            await new Promise<void>((resolve, reject) => {
              child.stdin.once('drain', resolve);
              child.stdin.once('error', reject);
            });
          }
        }
        continue;
      }
      if ('id' in request) {
        const id = request.id;
        if ((typeof id !== 'string' && (typeof id !== 'number' || !Number.isSafeInteger(id))) || pending.size >= 1024) throw new Error('Invalid client ID');
        const key = JSON.stringify(id);
        if (pending.has(key)) throw new Error('Duplicate client ID');
        if (!('method' in request) || typeof request.method !== 'string' || !('jsonrpc' in request) || request.jsonrpc !== '2.0') throw new Error('Invalid request');
        const settings = await state.readSettings();
        if (request.method === 'tools/list' || request.method === 'initialize') {
          generation++;
          catalog = undefined;
        }
        const params = 'params' in request ? request.params : null;
        const name = params && typeof params === 'object' && 'name' in params && typeof params.name === 'string' ? params.name : '';
        const eligible = generation === 0 || (catalogMode === settings.mode && catalog?.has(name) === true);
        pending.set(key, { id, method: request.method, name, generation, eligible, settings, cancelled: false, controller: new AbortController() });
      }
      if (!child.stdin.write(Buffer.concat([frame.data, Buffer.from('\n')]))) {
        await new Promise<void>((resolve, reject) => {
          child.stdin.once('drain', resolve);
          child.stdin.once('error', reject);
        });
      }
    }
    child.stdin.end();
  })().catch(() => { failure = new Error('Invalid or oversized client frame.'); for (const entry of pending.values()) entry.controller.abort(); terminate(); });
  // A closed pipe can race with client shutdown; consume the error safely.
  child.stdin.on('error', () => { terminate(); });
  const output = (async () => {
    // Leave incomplete uncorrelated-frame timers out of the live shared transport:
    // this reader cannot know which pending request owns a partial frame yet.
    for await (const frame of acceptedFrames(child.stdout, initial.limits.maxFrameBytes)) {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.data));
      if (typeof value !== 'object' || value === null || !('id' in value)) throw new Error('Uncorrelated upstream frame');
      if ('method' in value) throw new Error('Unexpected upstream request or notification');
      const upstreamId = value.id;
      if (typeof upstreamId !== 'string' && typeof upstreamId !== 'number') throw new Error('Invalid request ID');
      const key = JSON.stringify(upstreamId);
      const entry = pending.get(key);
      if (entry === undefined) throw new Error('Uncorrelated upstream ID');
      const responseEnvelopeValid = isResponseFor(value, entry.id);
      // A cancellation request does not prove that the upstream stopped. Keep
      // the ID pending until its frame arrives, then discard the late payload.
      if (entry.cancelled) {
        if (!responseEnvelopeValid) throw new Error('Invalid response for cancelled request');
        pending.delete(key);
        continue;
      }
      const compute = async (): Promise<{ outgoing: unknown; nextCatalog?: Map<string, OutputSchema | undefined>; reason?: InferenceReason; detail?: InferenceDetail }> => {
        let outgoing: unknown;
        let nextCatalog: Map<string, OutputSchema | undefined> | undefined;
        let reason: InferenceReason | undefined;
        let detail: InferenceDetail | undefined;
        try {
          if (entry.generation !== generation || (entry.method === 'tools/call' && !entry.eligible)) throw new Error('Stale discovery');
          const discovered = new Map<string, OutputSchema | undefined>();
          if (entry.settings.mode === 'rules+ollama') {
            const fresh = await state.readSettings();
            if (failure || entry.cancelled || entry.controller.signal.aborted || entry.generation !== generation || fresh.mode !== entry.settings.mode ||
                JSON.stringify(fresh.ollama ?? null) !== JSON.stringify(entry.settings.ollama ?? null) ||
                JSON.stringify(fresh.limits) !== JSON.stringify(entry.settings.limits)) throw new Error('Stale policy');
            outgoing = await inspectWithOllama(value, entry.method, entry.settings, discovered, catalog?.get(entry.name ?? ''), {
              signal: entry.controller.signal, deadlineAt: frame.ingressAt + entry.settings.limits.responseDeadlineMs, transport: runtime.ollamaTransport,
              beforeField: async () => {
                const current = await state.readSettings();
                if (failure || entry.cancelled || entry.controller.signal.aborted || entry.generation !== generation || current.mode !== entry.settings.mode ||
                    JSON.stringify(current.ollama ?? null) !== JSON.stringify(entry.settings.ollama ?? null) ||
                    JSON.stringify(current.limits) !== JSON.stringify(entry.settings.limits)) throw new Error('Stale policy');
              },
            });
          } else {
            outgoing = inspect(value, entry.method, entry.settings, discovered, catalog?.get(entry.name ?? ''));
          }
          if (entry.settings.mode !== 'original' && frameDeadlineExpired(frame.ingressAt, entry.settings.limits.responseDeadlineMs, performance.now())) {
            throw new Error('Response deadline expired');
          }
          if (entry.method === 'tools/list') {
            nextCatalog = discovered;
          }
        } catch (error) {
          reason = trustedInferenceReason(error);
          detail = trustedInferenceDetail(error);
          outgoing = { jsonrpc: '2.0', id: entry.id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } };
        }
        return { outgoing, nextCatalog, reason, detail };
      };
      const release = (current: Settings, computed: { outgoing: unknown; nextCatalog?: Map<string, OutputSchema | undefined>; reason?: InferenceReason; detail?: InferenceDetail }, outputReady = true): void => {
        let outgoing = computed.outgoing;
        let nextCatalog = computed.nextCatalog;
        let reason = computed.reason;
        if (!outputReady || entry.controller.signal.aborted || entry.cancelled || failure || current.mode !== entry.settings.mode ||
            JSON.stringify(current.ollama ?? null) !== JSON.stringify(entry.settings.ollama ?? null) ||
            JSON.stringify(current.limits) !== JSON.stringify(entry.settings.limits) ||
            frame.data.length > Math.min(current.limits.maxFrameBytes, entry.settings.limits.maxFrameBytes) ||
            entry.generation !== generation || (entry.method === 'tools/call' && !entry.eligible)) {
          outgoing = { jsonrpc: '2.0', id: entry.id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } };
          nextCatalog = undefined;
          reason = undefined;
        }
        let encoded = JSON.stringify(outgoing) + '\n';
        if (entry.settings.mode !== 'original' &&
            frameDeadlineExpired(frame.ingressAt, entry.settings.limits.responseDeadlineMs, performance.now())) {
          outgoing = { jsonrpc: '2.0', id: entry.id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } };
          nextCatalog = undefined;
          reason = undefined;
          encoded = JSON.stringify(outgoing) + '\n';
        }
        if (pending.get(key) !== entry) return;
        if (entry.cancelled && !responseEnvelopeValid) throw new Error('Invalid response for cancelled request');
        if (entry.cancelled && responseEnvelopeValid) { pending.delete(key); return; }
        pending.delete(key);
        if (nextCatalog) {
          catalog = nextCatalog;
          catalogMode = current.mode;
        }
        if (entry.method === 'initialize' && typeof outgoing === 'object' && outgoing !== null && 'result' in outgoing) initialized = true;
        process.stdout.write(encoded);
        if (reason && entry.method === 'tools/call' && entry.settings.mode === 'rules+ollama' && typeof entry.id === 'number' &&
            Number.isSafeInteger(entry.id) && entry.id > 0 && !entry.cancelled && !entry.controller.signal.aborted && entry.generation === generation && !failure) {
          try { runtime.inferenceReasonSink?.({ requestId: entry.id, method: 'tools/call', reason, ...(computed.detail ? { detail: computed.detail } : {}) }); } catch { /* diagnostics never affect the wrapped path */ }
        }
      };
      const computed = await compute();
      if (entry.settings.mode === 'original') await state.withSettingsForRelease((current) => release(current, computed));
      else {
        const deadlineAt = frame.ingressAt + entry.settings.limits.responseDeadlineMs;
        const outputReady = await waitForStdoutCapacity(deadlineAt);
        await state.withSettingsForRelease((current) => release(current, computed, outputReady));
      }
    }
  })().catch((error: unknown) => {
    failure = error instanceof StateError ? error : new Error('Upstream response could not be safely processed.');
    for (const entry of pending.values()) entry.controller.abort();
    terminate();
  });
  await exited;
  if (killTimer) clearTimeout(killTimer);
  // Do not wait for an open client stdin after the child exits.
  process.stdin.pause();
  await output;
  void input;
  process.removeListener('SIGINT', interrupted);
  process.removeListener('SIGTERM', interrupted);
  if (failure) throw failure;
}
