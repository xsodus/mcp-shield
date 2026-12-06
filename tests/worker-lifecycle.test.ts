import { spawn, type ChildProcess } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { listenPrivateWorkerEndpoint, type WorkerRequest } from '../src/inference/ipc.js';

const fixture = fileURLToPath(new URL('./fixtures/synthetic-worker-child.mjs', import.meta.url));
const children = new Set<ChildProcess>();
const endpoints: Awaited<ReturnType<typeof listenPrivateWorkerEndpoint>>[] = [];

async function waitForExit(child: ChildProcess, timeoutMs = 500): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const onExit = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { child.removeListener('exit', onExit); reject(new Error('worker exit timeout')); }, timeoutMs);
    child.once('exit', onExit);
  });
}

async function stop(child: ChildProcess): Promise<'SIGTERM' | 'SIGKILL' | 'already-exited'> {
  if (child.exitCode !== null || child.signalCode !== null) return 'already-exited';
  child.kill('SIGTERM');
  try {
    await waitForExit(child);
    return 'SIGTERM';
  } catch {
    child.kill('SIGKILL');
    await waitForExit(child);
    return 'SIGKILL';
  }
}

async function launch(mode: 'ready-hold' | 'stubborn-hold' | 'exit-early' | 'bad-credential') {
  const endpoint = await listenPrivateWorkerEndpoint((request: WorkerRequest) => Promise.resolve({
    version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
  }));
  endpoints.push(endpoint);
  const child = spawn(process.execPath, [fixture, mode], {
    shell: false,
    env: { PATH: process.env.PATH ?? '' },
    stdio: ['pipe', 'pipe', 'ignore', 'ignore'],
  });
  children.add(child);
  child.stdin.end(JSON.stringify({ token: endpoint.token, socketPath: endpoint.socketPath }) + '\n');
  return { child, endpoint };
}

async function boundedReady(child: ChildProcess, timeoutMs = 1_000): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([
    new Promise<string>((resolve, reject) => {
      let output = '';
      child.stdout?.setEncoding('utf8').on('data', (part: string) => {
        output += part;
        if (output.includes('READY\n')) resolve('ready');
      });
      child.once('exit', code => reject(new Error(`fixture exited ${code}`)));
    }),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('readiness timeout')), timeoutMs); }),
  ]); } finally { if (timer) clearTimeout(timer); }
}

afterEach(async () => {
  const childResults = await Promise.allSettled([...children].map(stop));
  children.clear();
  const endpointResults = await Promise.allSettled(endpoints.splice(0).map(endpoint => endpoint.close()));
  const failures: unknown[] = [];
  for (const result of [...childResults, ...endpointResults]) if (result.status === 'rejected') failures.push(result.reason);
  if (failures.length > 0) throw new AggregateError(failures, 'Synthetic worker teardown failed.');
});

describe('synthetic subprocess lifecycle seam', () => {
  it('starts one fixed fixture, hands credentials over private stdin, reaches bounded readiness, and removes owned IPC', async () => {
    const { child, endpoint } = await launch('ready-hold');
    expect(await boundedReady(child)).toBe('ready');
    expect(child.spawnargs).toEqual([process.execPath, fixture, 'ready-hold']);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.token);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.socketPath);
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    expect(await stop(child)).toBe('SIGTERM');
    expect(child.exitCode).toBe(0);
    children.delete(child);
    await endpoint.close();
    endpoints.splice(endpoints.indexOf(endpoint), 1);
    await expect(lstat(endpoint.directory)).rejects.toThrow();
  });

  it('reports startup exit before readiness and rejects an invalid private credential', async () => {
    const early = await launch('exit-early');
    await expect(boundedReady(early.child)).rejects.toThrow('fixture exited 17');
    const invalid = await launch('bad-credential');
    await expect(boundedReady(invalid.child)).rejects.toThrow('fixture exited');
  });

  it('escalates to SIGKILL and confirms exit when the child ignores SIGTERM', async () => {
    const { child } = await launch('stubborn-hold');
    await boundedReady(child);
    expect(await stop(child)).toBe('SIGKILL');
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('uses only the repository-owned fixed fixture entry point and explicit test environment', () => {
    expect(fixture).toBe(join(process.cwd(), 'tests/fixtures/synthetic-worker-child.mjs'));
  });
});
