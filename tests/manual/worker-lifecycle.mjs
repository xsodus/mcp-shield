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
  const waitForExit = () => new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const onExit = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { child.removeListener('exit', onExit); reject(new Error('worker exit timeout')); }, 500);
    child.once('exit', onExit);
  });
  child.kill('SIGTERM');
  try { await waitForExit(); }
  catch {
    child.kill('SIGKILL');
    await waitForExit();
  }
  if (child.exitCode === null && child.signalCode === null) throw new Error('worker exit was not confirmed');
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

let runError;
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

  const stubborn = await run('stubborn-hold');
  await ready(stubborn.child);
  await stop(stubborn.child);
  assert.equal(stubborn.child.signalCode, 'SIGKILL');
  console.log('PASS: SIGTERM-resistant child was killed and exit was confirmed within the bounded cleanup budget');

  const unauthorized = await run('bad-credential');
  await assert.rejects(ready(unauthorized.child), /fixture exited/);
  console.log('PASS: child using an invalid credential did not become ready');
} catch (error) { runError = error; }

const childResults = await Promise.allSettled([...children].map(stop));
const endpointResults = await Promise.allSettled([...endpoints].map(endpoint => endpoint.close()));
const failures = [];
for (const result of [...childResults, ...endpointResults]) if (result.status === 'rejected') failures.push(result.reason);
if (runError !== undefined) failures.unshift(runError);
if (failures.length > 0) throw new AggregateError(failures, 'Synthetic worker lifecycle or teardown failed.');
