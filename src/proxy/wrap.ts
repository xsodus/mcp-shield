import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { StateError, StateStore } from '../storage/state.js';

/** Read bounded newline-delimited frames without ever accumulating an oversized frame. */
async function* frames(stream: Readable, limit: number): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let length = 0;
  for await (const value of stream) {
    const chunk: Buffer = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      length += part.length;
      if (length > limit) throw new Error('Frame exceeds limit');
      parts.push(part);
      if (newline === -1) break;
      yield Buffer.concat(parts, length);
      parts = [];
      length = 0;
      start = newline + 1;
    }
  }
  if (length !== 0) throw new Error('Incomplete frame');
}

/**
 * Fail-closed transport scaffold. No upstream payload is released until the
 * protocol inspection and sanitization gates are implemented (P02–P05).
 */
export async function wrap(command: string, args: string[], state = new StateStore()): Promise<void> {
  // Do not start an upstream process if persisted settings cannot be trusted.
  const initial = await state.readSettings();
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.resume();
  const pending = new Map<string, string | number>();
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
    for await (const frame of frames(process.stdin, initial.limits.maxFrameBytes)) {
      const request: unknown = JSON.parse(frame.toString('utf8'));
      if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('Invalid client message');
      if ('id' in request) {
        const id = request.id;
        if ((typeof id !== 'string' && typeof id !== 'number') || pending.size >= 1024) throw new Error('Invalid client ID');
        const key = JSON.stringify(id);
        if (pending.has(key)) throw new Error('Duplicate client ID');
        pending.set(key, id);
      }
      if (!child.stdin.write(Buffer.concat([frame, Buffer.from('\n')]))) {
        await new Promise<void>((resolve, reject) => {
          child.stdin.once('drain', resolve);
          child.stdin.once('error', reject);
        });
      }
    }
    child.stdin.end();
  })().catch(() => { failure = new Error('Invalid or oversized client frame.'); terminate(); });
  // A closed pipe can race with client shutdown; consume the error safely.
  child.stdin.on('error', () => { terminate(); });
  const output = (async () => {
    for await (const frame of frames(child.stdout, initial.limits.maxFrameBytes)) {
      // Re-read on every response so a settings file corrupted during a session
      // fails closed too. No payload from this scaffold is ever forwarded.
      await state.readSettings();
      const value: unknown = JSON.parse(frame.toString('utf8'));
      if (typeof value !== 'object' || value === null || !('id' in value)) throw new Error('Uncorrelated upstream frame');
      const upstreamId = value.id;
      if (typeof upstreamId !== 'string' && typeof upstreamId !== 'number') throw new Error('Invalid request ID');
      const key = JSON.stringify(upstreamId);
      const id = pending.get(key);
      if (id === undefined) throw new Error('Uncorrelated upstream ID');
      pending.delete(key);
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } })}\n`);
    }
  })().catch((error: unknown) => {
    failure = error instanceof StateError ? error : new Error('Upstream response could not be safely processed.');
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
