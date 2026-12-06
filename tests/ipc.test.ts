import { chmod, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  listenPrivateWorkerEndpoint,
  requestPrivateWorker,
  WorkerRequestSchema,
  WorkerResponseSchema,
} from '../src/inference/ipc.js';

describe('bounded private worker IPC contract', () => {
  it('accepts only strict versioned operations and response shapes', () => {
    const id = randomUUID();
    expect(WorkerRequestSchema.safeParse({ version: 1, id, operation: 'health' }).success).toBe(true);
    expect(WorkerRequestSchema.safeParse({ version: 2, id, operation: 'health' }).success).toBe(false);
    expect(WorkerRequestSchema.safeParse({ version: 1, id, operation: 'health', secret: 'extra' }).success).toBe(false);
    expect(WorkerRequestSchema.safeParse({ version: 1, id, operation: 'execute', command: 'x' }).success).toBe(false);
    expect(WorkerResponseSchema.safeParse({ version: 1, id, ok: true, operation: 'health', status: 'ready' }).success).toBe(true);
    expect(WorkerResponseSchema.safeParse({ version: 1, id, ok: true, operation: 'health', status: 'ready', detail: 'raw payload' }).success).toBe(false);
  });

  it('serves synthetic requests over a private authenticated Unix socket', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => {
      if (request.operation === 'health') return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'health', status: 'ready' });
      if (request.operation === 'infer') return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'infer', output: '{"chunkId":"fixture","findings":[]}' });
      return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'shutdown', status: 'stopping' });
    });
    try {
      const [directoryStat, socketStat] = await Promise.all([lstat(endpoint.directory), lstat(endpoint.socketPath)]);
      expect(directoryStat.mode & 0o777).toBe(0o700);
      expect(socketStat.mode & 0o777).toBe(0o600);
      expect(socketStat.isSocket()).toBe(true);

      const healthId = randomUUID();
      await expect(requestPrivateWorker(endpoint, { version: 1, id: healthId, operation: 'health' })).resolves.toEqual({
        version: 1, id: healthId, ok: true, operation: 'health', status: 'ready',
      });
      const inferId = randomUUID();
      await expect(requestPrivateWorker(endpoint, {
        version: 1, id: inferId, operation: 'infer', chunkId: 'fixture', prompt: 'synthetic fixture only',
      })).resolves.toEqual({
        version: 1, id: inferId, ok: true, operation: 'infer', output: '{"chunkId":"fixture","findings":[]}',
      });
    } finally {
      await endpoint.close();
    }
    await expect(lstat(endpoint.directory)).rejects.toThrow();
  });

  it('rejects an invalid session token without exposing an auth diagnostic', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    try {
      await expect(requestPrivateWorker({ ...endpoint, token: '0'.repeat(64) }, {
        version: 1, id: randomUUID(), operation: 'health',
      })).rejects.toThrow('Worker IPC request failed safely.');
    } finally {
      await endpoint.close();
    }
  });

  it('enforces the endpoint operation allowlist before invoking the handler', async () => {
    let calls = 0;
    const endpoint = await listenPrivateWorkerEndpoint(request => {
      calls += 1;
      return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'health', status: 'ready' });
    }, { allowedOperations: ['health'] });
    try {
      const id = randomUUID();
      await expect(requestPrivateWorker(endpoint, { version: 1, id, operation: 'shutdown' })).resolves.toEqual({
        version: 1, id, ok: false, error: 'unauthorized',
      });
      expect(calls).toBe(0);
    } finally {
      await endpoint.close();
    }
  });

  it('refuses to connect when endpoint permissions are broadened', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    try {
      await chmod(endpoint.socketPath, 0o660);
      await expect(requestPrivateWorker(endpoint, { version: 1, id: randomUUID(), operation: 'health' }))
        .rejects.toThrow('Worker IPC request failed safely.');
    } finally {
      await endpoint.close();
    }
  });

  it('binds response IDs and operations to the request', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(() => Promise.resolve({
      version: 1, id: randomUUID(), ok: true, operation: 'health', status: 'ready',
    }));
    try {
      const id = randomUUID();
      await expect(requestPrivateWorker(endpoint, { version: 1, id, operation: 'health' })).resolves.toEqual({
        version: 1, id, ok: false, error: 'worker_failure',
      });
    } finally {
      await endpoint.close();
    }
  });

  it('uses a validated request snapshot across asynchronous endpoint checks', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    try {
      const request = { version: 1 as const, id: randomUUID(), operation: 'health' as const };
      const expectedId = request.id;
      const pending = requestPrivateWorker(endpoint, request);
      Object.assign(request, { id: 'mutated', operation: 'infer' });
      await expect(pending).resolves.toEqual({ version: 1, id: expectedId, ok: true, operation: 'health', status: 'ready' });
    } finally { await endpoint.close(); }
  });

  it('connects to the snapshotted endpoint when the caller mutates endpoint fields during setup', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
      version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
    }));
    try {
      const mutableEndpoint = { directory: endpoint.directory, socketPath: endpoint.socketPath, token: endpoint.token };
      const pending = requestPrivateWorker(mutableEndpoint, { version: 1, id: randomUUID(), operation: 'health' });
      mutableEndpoint.directory = '/definitely-not-the-private-endpoint';
      mutableEndpoint.socketPath = '/definitely-not-the-private-endpoint/worker.sock';
      mutableEndpoint.token = '0'.repeat(64);
      await expect(pending).resolves.toMatchObject({ ok: true, operation: 'health', status: 'ready' });
    } finally { await endpoint.close(); }
  });

  it('rejects a response that arrives after the absolute deadline', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(async request => {
      await new Promise(resolve => setTimeout(resolve, 25));
      return { version: 1, id: request.id, ok: true, operation: 'health', status: 'ready' };
    });
    try {
      await expect(requestPrivateWorker(endpoint, { version: 1, id: randomUUID(), operation: 'health' }, { timeoutMs: 5 }))
        .rejects.toThrow('Worker IPC request failed safely.');
    } finally { await endpoint.close(); }
  });

  it('disconnects idle and partial clients during idempotent shutdown and removes the private directory', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(() => new Promise(() => {}));
    const idle = createConnection(endpoint.socketPath);
    const partial = createConnection(endpoint.socketPath);
    idle.on('error', () => undefined);
    partial.on('error', () => undefined);
    await Promise.all([idle, partial].map(socket => new Promise<void>(resolve => socket.once('connect', () => resolve()))));
    partial.write('{"version":1');
    const closingA = endpoint.close();
    const closingB = endpoint.close();
    expect(closingA).toBe(closingB);
    await Promise.all([closingA, closingB]);
    expect(idle.destroyed).toBe(true);
    expect(partial.destroyed).toBe(true);
    await expect(lstat(endpoint.directory)).rejects.toThrow();
  });

  it('bounds accepted connections', async () => {
    const endpoint = await listenPrivateWorkerEndpoint(() => new Promise(() => {}));
    const sockets = Array.from({ length: 40 }, () => createConnection(endpoint.socketPath));
    for (const socket of sockets) socket.on('error', () => undefined);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(sockets.filter(socket => socket.destroyed).length).toBeGreaterThan(0);
    await endpoint.close();
    for (const socket of sockets) socket.destroy();
  });

  it('rejects payloads beyond frame and timeout bounds before dispatch', async () => {
    let calls = 0;
    const endpoint = await listenPrivateWorkerEndpoint(request => {
      calls += 1;
      return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'health', status: 'ready' });
    });
    try {
      await expect(requestPrivateWorker(endpoint, {
        version: 1, id: randomUUID(), operation: 'infer', chunkId: 'fixture', prompt: 'x'.repeat(1_100_000),
      })).rejects.toThrow('Worker IPC request failed safely.');
      await expect(requestPrivateWorker(endpoint, { version: 1, id: randomUUID(), operation: 'health' }, { timeoutMs: 60_001 }))
        .rejects.toThrow('Worker IPC request failed safely.');
      expect(calls).toBe(0);
    } finally {
      await endpoint.close();
    }
  });

  it('rejects malformed and oversized inbound frames before calling the worker handler', async () => {
    let calls = 0;
    const endpoint = await listenPrivateWorkerEndpoint(request => {
      calls += 1;
      return Promise.resolve({ version: 1, id: request.id, ok: true, operation: 'health', status: 'ready' });
    });
    const sendRaw = async (frame: Buffer) => {
      const socket = createConnection(endpoint.socketPath);
      await new Promise<void>(resolve => {
        socket.once('connect', () => socket.write(frame));
        socket.once('close', resolve);
        socket.once('error', () => resolve());
      });
    };
    try {
      await sendRaw(Buffer.from(`${JSON.stringify({ version: 1, token: endpoint.token, request: { version: 9, id: randomUUID(), operation: 'health' } })}\n`));
      await sendRaw(Buffer.alloc(1_048_577, 0x61));
      expect(calls).toBe(0);
    } finally {
      await endpoint.close();
    }
  });
});
