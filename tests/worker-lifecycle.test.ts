import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { listenPrivateWorkerEndpoint, type WorkerRequest } from '../src/inference/ipc.js';

const fixture = fileURLToPath(new URL('./fixtures/synthetic-worker-child.mjs', import.meta.url));
const children = new Set<ChildProcess>();
const endpoints: Awaited<ReturnType<typeof listenPrivateWorkerEndpoint>>[] = [];

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 500))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 500))]);
  }
}

async function launch(mode: 'ready-hold' | 'exit-early' | 'bad-credential') {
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
  await Promise.all([...children].map(stop));
  children.clear();
  await Promise.all(endpoints.splice(0).map(endpoint => endpoint.close()));
});

describe('synthetic subprocess lifecycle seam', () => {
  it('starts one fixed fixture, hands credentials over private stdin, reaches bounded readiness, and removes owned IPC', async () => {
    const { child, endpoint } = await launch('ready-hold');
    expect(await boundedReady(child)).toBe('ready');
    expect(child.spawnargs).toEqual([process.execPath, fixture, 'ready-hold']);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.token);
    expect(child.spawnargs.join(' ')).not.toContain(endpoint.socketPath);
    child.kill('SIGTERM');
    await once(child, 'exit');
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

  it('uses only the repository-owned fixed fixture entry point and explicit test environment', () => {
    expect(fixture).toBe(join(process.cwd(), 'tests/fixtures/synthetic-worker-child.mjs'));
  });
});
