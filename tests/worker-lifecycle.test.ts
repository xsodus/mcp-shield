import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenPrivateWorkerEndpoint, type WorkerRequest } from '../src/inference/ipc.js';
import { startSyntheticFixture, stopSyntheticFixture, waitForSyntheticReady } from './fixtures/synthetic-worker-lifecycle.mjs';

const fixture = fileURLToPath(new URL('./fixtures/synthetic-worker-child.mjs', import.meta.url));
const children = new Set<ChildProcess>();
const endpoints: Awaited<ReturnType<typeof listenPrivateWorkerEndpoint>>[] = [];
const cleanupErrors: Error[] = [];

async function launch(mode: 'ready-hold' | 'stubborn-hold' | 'exit-early' | 'bad-credential' | 'no-ready', spawnChild = spawn) {
  const endpoint = await listenPrivateWorkerEndpoint((request: WorkerRequest) => Promise.resolve({
    version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
  }));
  endpoints.push(endpoint);
  const child = await startSyntheticFixture(endpoint, mode, {
    onChild: owned => children.add(owned),
    onCleanupError: error => cleanupErrors.push(error),
    spawnChild,
  });
  return { child, endpoint };
}

afterEach(async () => {
  const childResults = await Promise.allSettled([...children].map(stopSyntheticFixture));
  children.clear();
  const endpointResults = await Promise.allSettled(endpoints.splice(0).map(endpoint => endpoint.close()));
  const failures: unknown[] = [];
  for (const result of [...childResults, ...endpointResults]) if (result.status === 'rejected') failures.push(result.reason);
  failures.push(...cleanupErrors.splice(0));
  if (failures.length > 0) throw new AggregateError(failures, 'Synthetic worker teardown failed.');
});

describe('synthetic subprocess lifecycle seam', () => {
  it('starts one fixed fixture, hands credentials over private stdin, reaches bounded readiness, and removes owned IPC', async () => {
    const { child, endpoint } = await launch('ready-hold');
    await waitForSyntheticReady(child);
    expect(child.spawnargs).toEqual([process.execPath, fixture, 'ready-hold']);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.token);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.socketPath);
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    await stopSyntheticFixture(child);
    expect(child.exitCode).toBe(0);
    children.delete(child);
    await endpoint.close();
    endpoints.splice(endpoints.indexOf(endpoint), 1);
    await expect(lstat(endpoint.directory)).rejects.toThrow();
  });

  it('reports startup exit before readiness and rejects an invalid private credential', async () => {
    const early = await launch('exit-early');
    await expect(waitForSyntheticReady(early.child)).rejects.toThrow('Synthetic worker readiness failed safely.');
    const invalid = await launch('bad-credential');
    await expect(waitForSyntheticReady(invalid.child)).rejects.toThrow('Synthetic worker readiness failed safely.');
  });

  it('escalates to SIGKILL and confirms exit when the child ignores SIGTERM', async () => {
    const { child } = await launch('stubborn-hold');
    await waitForSyntheticReady(child);
    await stopSyntheticFixture(child);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('rejects a non-exact readiness marker without buffering child output', async () => {
    const { child } = await launch('no-ready');
    await expect(waitForSyntheticReady(child)).rejects.toThrow('Synthetic worker readiness failed safely.');
  });

  it.each(['error', 'close', 'stdin-error'] as const)('fails safely before credential handoff on startup %s', async failure => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    endpoints.push(endpoint);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(() => true),
    });
    const end = vi.spyOn(child.stdin, 'end');
    const spawnChild = (() => {
      queueMicrotask(() => {
        if (failure === 'error') child.emit('error', new Error(`raw diagnostic ${endpoint.token}`));
        if (failure === 'close') child.emit('close', 127, null);
        if (failure === 'stdin-error') {
          child.stdin.emit('error', new Error(`raw credential ${endpoint.token}`));
          child.emit('close', 1, null);
        }
      });
      return child as unknown as ChildProcess;
    }) as typeof spawn;
    const startResult = await startSyntheticFixture(endpoint, 'ready-hold', {
      onChild: owned => children.add(owned), onCleanupError: error => cleanupErrors.push(error), spawnChild,
    }).catch((error: unknown) => error);
    expect(startResult).toBeInstanceOf(Error);
    if (!(startResult instanceof Error)) throw new Error('Expected a sanitized startup failure.');
    expect(startResult.message).toBe('Synthetic worker startup failed safely.');
    expect(startResult.message).not.toContain(endpoint.token);
    expect(startResult.message).not.toContain('raw diagnostic');
    expect(startResult.message).not.toContain('raw credential');
    expect(end).not.toHaveBeenCalled();
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('rejects a credential write callback error and retains ownership through child teardown', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    endpoints.push(endpoint);
    const stdin = Object.assign(new EventEmitter(), {
      end: vi.fn((_frame: string, callback: (error?: Error) => void) => {
        queueMicrotask(() => callback(new Error(`raw credential write diagnostic ${endpoint.token}`)));
        return stdin;
      }),
    });
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout: new PassThrough(), kill: vi.fn(() => {
        queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
        return true;
      }),
    });
    const spawnChild = (() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as typeof spawn;
    const startResult = await startSyntheticFixture(endpoint, 'ready-hold', {
      onChild: owned => children.add(owned), onCleanupError: error => cleanupErrors.push(error), spawnChild,
    }).catch((error: unknown) => error);
    expect(startResult).toBeInstanceOf(Error);
    if (!(startResult instanceof Error)) throw new Error('Expected a sanitized handoff failure.');
    expect(startResult.message).toBe('Synthetic worker startup failed safely.');
    expect(startResult.message).not.toContain(endpoint.token);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(children.has(child as unknown as ChildProcess)).toBe(true);
  });

  it('bounds spawn wait without signaling an unspawned child, then stops a late spawn', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    endpoints.push(endpoint);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(() => {
        queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
        return true;
      }),
    });
    const end = vi.spyOn(child.stdin, 'end');
    const spawnChild = (() => child as unknown as ChildProcess) as typeof spawn;
    const startResult = await startSyntheticFixture(endpoint, 'ready-hold', {
      onChild: owned => children.add(owned),
      onCleanupError: error => cleanupErrors.push(error),
      spawnChild,
      spawnTimeoutMs: 10,
    }).catch((error: unknown) => error);
    expect(startResult).toBeInstanceOf(Error);
    if (!(startResult instanceof Error)) throw new Error('Expected a bounded startup failure.');
    expect(startResult.message).toBe('Synthetic worker startup failed safely.');
    expect(child.kill).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    await expect(stopSyntheticFixture(child as unknown as ChildProcess)).rejects.toThrow('Synthetic worker spawn status is unresolved safely.');
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.emit('spawn');
    await closed;
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('reports a late-spawn teardown failure without leaking process diagnostics', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    endpoints.push(endpoint);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(() => true),
    });
    const spawnChild = (() => child as unknown as ChildProcess) as typeof spawn;
    const startResult = await startSyntheticFixture(endpoint, 'ready-hold', {
      onChild: owned => children.add(owned),
      onCleanupError: error => cleanupErrors.push(error),
      spawnChild,
      spawnTimeoutMs: 10,
    }).catch((error: unknown) => error);
    expect(startResult).toBeInstanceOf(Error);
    await expect(stopSyntheticFixture(child as unknown as ChildProcess)).rejects.toThrow('Synthetic worker spawn status is unresolved safely.');
    const cleanupReported = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(poll); reject(new Error('cleanup failure was not reported')); }, 1_500);
      const poll = setInterval(() => {
        if (cleanupErrors.length > 0) { clearTimeout(timeout); clearInterval(poll); resolve(); }
      }, 10);
    });
    child.emit('spawn');
    await cleanupReported;
    expect(child.kill).toHaveBeenCalledTimes(2);
    expect(cleanupErrors[0]?.message).toBe('Synthetic worker teardown failed safely.');
    expect(cleanupErrors[0]?.message).not.toContain(endpoint.token);
    cleanupErrors.splice(0);
    child.emit('close', null, 'SIGKILL');
  });

  it('bounds a stalled stdin handoff and confirms child termination', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    endpoints.push(endpoint);
    const stdin = Object.assign(new EventEmitter(), { end: vi.fn(() => stdin) });
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout: new PassThrough(), kill: vi.fn(() => {
        queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
        return true;
      }),
    });
    const spawnChild = (() => {
      queueMicrotask(() => child.emit('spawn'));
      return child as unknown as ChildProcess;
    }) as typeof spawn;
    const startResult = await startSyntheticFixture(endpoint, 'ready-hold', {
      onChild: owned => children.add(owned),
      onCleanupError: error => cleanupErrors.push(error),
      spawnChild,
      handoffTimeoutMs: 10,
    }).catch((error: unknown) => error);
    expect(startResult).toBeInstanceOf(Error);
    if (!(startResult instanceof Error)) throw new Error('Expected a bounded handoff failure.');
    expect(startResult.message).toBe('Synthetic worker startup failed safely.');
    expect(child.kill).toHaveBeenCalledOnce();
    expect(children.has(child as unknown as ChildProcess)).toBe(true);
  });

  it('uses only the repository-owned fixed fixture entry point and explicit test environment', () => {
    expect(fixture).toBe(join(process.cwd(), 'tests/fixtures/synthetic-worker-child.mjs'));
  });
});
