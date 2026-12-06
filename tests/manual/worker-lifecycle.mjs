import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { listenPrivateWorkerEndpoint } from '../../dist/inference/ipc.js';

const fixture = fileURLToPath(new URL('../fixtures/synthetic-worker-child.mjs', import.meta.url));
const children = new Set();
const endpoints = new Set();

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 500))]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 500))]);
  }
}

async function run(mode) {
  const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
    version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
  }));
  endpoints.add(endpoint);
  const child = spawn(process.execPath, [fixture, mode], { shell: false, env: { PATH: process.env.PATH ?? '' }, stdio: ['pipe', 'pipe', 'ignore', 'ignore'] });
  children.add(child);
  child.stdin.end(`${JSON.stringify({ token: endpoint.token, socketPath: endpoint.socketPath })}\n`);
  return { child, endpoint };
}

async function ready(child, timeoutMs = 1_000) {
  let timer;
  try {
    return await Promise.race([
      new Promise((resolve, reject) => {
        let output = '';
        child.stdout.setEncoding('utf8').on('data', part => { output += part; if (output.includes('READY\n')) resolve(); });
        child.once('exit', code => reject(new Error(`fixture exited ${code}`)));
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('readiness timeout')), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

try {
  const healthy = await run('ready-hold');
  await ready(healthy.child);
  console.log('PASS: fixed synthetic child authenticated and reported readiness within 1000 ms');
  await stop(healthy.child);
  children.delete(healthy.child);
  await healthy.endpoint.close();
  endpoints.delete(healthy.endpoint);
  await assert.rejects(lstat(healthy.endpoint.directory));
  console.log('PASS: parent teardown stopped the child and removed its owned IPC endpoint');

  const failed = await run('exit-early');
  await assert.rejects(ready(failed.child), /fixture exited 17/);
  console.log('PASS: startup exit before readiness was detected');

  const unauthorized = await run('bad-credential');
  await assert.rejects(ready(unauthorized.child), /fixture exited/);
  console.log('PASS: child using an invalid credential did not become ready');
} finally {
  await Promise.all([...children].map(stop));
  await Promise.all([...endpoints].map(endpoint => endpoint.close()));
}
