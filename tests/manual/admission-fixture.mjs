import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { AdmissionError, InferenceAdmission } from '../../dist/inference/admission.js';
import { listenPrivateWorkerEndpoint } from '../../dist/inference/ipc.js';

const clientPath = fileURLToPath(new URL('../fixtures/admission-client.mjs', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label) {
  const end = Date.now() + 2_000;
  while (Date.now() < end) { if (predicate()) return; await pause(2); }
  throw new Error(`Timed out waiting for ${label}`);
}

const queue = new InferenceAdmission();
let releaseFirst;
const firstGate = new Promise(resolve => { releaseFirst = resolve; });
const attempts = [];
const started = [];
const endpoint = await listenPrivateWorkerEndpoint(request => {
  if (request.operation !== 'infer') throw new Error('unexpected operation');
  const id = request.chunkId;
  attempts.push(id);
  return queue.submit(async () => {
    started.push(id);
    if (id === 'job-01') await firstGate;
    return { version: 1, id: request.id, ok: true, operation: 'infer', output: 'synthetic-ok' };
  }, { deadlineAt: performance.now() + 5_000 }).catch(error => {
    if (error instanceof AdmissionError) return { version: 1, id: request.id, ok: false, error: 'overloaded' };
    throw error;
  });
});
const clients = [];
const cleanups = [];
const streamFailures = [];
function waitForClose(child, timeoutMs = 750) {
  if (child.fixtureClosed || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => { child.removeListener('close', onClose); resolve(false); }, timeoutMs);
    const onClose = () => { clearTimeout(timer); resolve(true); };
    child.once('close', onClose);
  });
}
async function stopClient(child, firstSignal = 'SIGTERM') {
  if (child.fixtureClosed || child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill(firstSignal); } catch { /* bounded close check reports failure */ }
  if (await waitForClose(child)) return;
  try { child.kill('SIGKILL'); } catch { /* bounded close check reports failure */ }
  if (!await waitForClose(child)) throw new Error('Synthetic client teardown failed safely.');
}
function startClient(name) {
  const child = spawn(process.execPath, [clientPath], { shell: false, env: { PATH: process.env.PATH ?? '' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const waiters = new Map();
  lines.on('line', line => {
    if (line === 'READY') { const ready = waiters.get('READY'); if (ready) { waiters.delete('READY'); ready(); } return; }
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const waiter = waiters.get(message.tag);
    if (waiter) { waiters.delete(message.tag); waiter(message); }
  });
  child.on('error', () => streamFailures.push(new Error('Synthetic client process failed safely.')));
  child.stdin.on('error', () => streamFailures.push(new Error('Synthetic client input failed safely.')));
  child.stdout.on('error', () => streamFailures.push(new Error('Synthetic client output failed safely.')));
  child.on('close', () => { child.fixtureClosed = true; });
  const waitFor = key => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiters.delete(key); reject(new Error(`Client ${name} timed out`)); }, 2_000);
    waiters.set(key, value => { clearTimeout(timer); resolve(value); });
  });
  const ready = waitFor('READY');
  child.stdin.write(`${JSON.stringify(endpoint)}\n`);
  clients.push({ name, child, waitFor });
  cleanups.push(() => stopClient(child));
  return ready;
}

let failure;
try {
  await Promise.all([startClient('alpha'), startClient('beta'), startClient('gamma')]);
  const send = async (client, n, expectReply = true) => {
    const tag = `${client.name}-${n}`;
    const command = { tag, id: randomUUID(), chunkId: `job-${String(n).padStart(2, '0')}` };
    const result = expectReply
      ? client.waitFor(tag).then(value => ({ value }), error => ({ error }))
      : Promise.resolve(undefined);
    client.child.stdin.write(`${JSON.stringify(command)}\n`);
    return result;
  };
  const activeCaller = clients[0];
  await send(activeCaller, 1, false);
  await until(() => started.includes('job-01'), 'first handler entry');
  assert.deepEqual(queue.snapshot(), { active: true, waiting: 0 });
  console.log('PASS: first client owns the single physically active handler');

  const ordered = [];
  for (let n = 2; n <= 9; n += 1) {
    const client = clients[1 + ((n - 2) % 2)];
    ordered.push({ client, n, result: send(client, n) });
    await until(() => attempts.length >= n - 1, `submission ${n}`);
    await until(() => queue.snapshot().waiting === n - 1, `queue position ${n - 1}`);
  }
  const overflow = send(clients[1], 10);
  await until(() => attempts.length === 9, 'bounded overload attempt');
  const rejected = await overflow;
  assert.equal(rejected.value?.result?.ok, false);
  assert.equal(queue.snapshot().waiting, 8);
  console.log('PASS: three client processes share exactly eight waiting slots; the ninth waiting request is rejected');

  await stopClient(activeCaller.child, 'SIGKILL');
  await pause(10);
  assert.deepEqual(queue.snapshot(), { active: true, waiting: 8 });
  assert.deepEqual(started, ['job-01']);
  console.log('PASS: dropping the active caller leaves its physical work in the active slot');

  releaseFirst();
  const outcomes = await Promise.all(ordered.map(x => x.result));
  assert(outcomes.every(x => x.value?.result?.ok === true));
  assert.deepEqual(started, attempts.slice(0, 9));
  assert.deepEqual(started, ['job-01', 'job-02', 'job-03', 'job-04', 'job-05', 'job-06', 'job-07', 'job-08', 'job-09']);
  assert.deepEqual(queue.snapshot(), { active: false, waiting: 0 });
  console.log('PASS: barriers establish FIFO start order across clients and release all slots after work settles');
} catch (error) { failure = error; }

releaseFirst();
const cleanupResults = await Promise.allSettled(cleanups.map(cleanup => cleanup()));
for (const result of cleanupResults) if (result.status === 'rejected') failure ??= result.reason;
for (const streamFailure of streamFailures) failure ??= streamFailure;
try { await endpoint.close(); } catch (error) { failure ??= error; }
if (failure) throw failure;
