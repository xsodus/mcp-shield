import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import { listenPrivateWorkerEndpoint } from '../../dist/inference/ipc.js';
import { startSyntheticFixture, stopSyntheticFixture, waitForSyntheticReady } from '../fixtures/synthetic-worker-lifecycle.mjs';

const children = new Set();
const endpoints = new Set();
const cleanupErrors = [];

async function run(mode) {
  const endpoint = await listenPrivateWorkerEndpoint(request => Promise.resolve({
    version: 1, id: request.id, ok: true, operation: 'health', status: 'ready',
  }));
  endpoints.add(endpoint);
  const child = await startSyntheticFixture(endpoint, mode, {
    onChild: owned => children.add(owned),
    onCleanupError: error => cleanupErrors.push(error),
  });
  return { child, endpoint };
}

let runError;
try {
  const healthy = await run('ready-hold');
  await waitForSyntheticReady(healthy.child);
  console.log('PASS: fixed synthetic child authenticated and reported readiness within 1000 ms');
  await stopSyntheticFixture(healthy.child);
  children.delete(healthy.child);
  await healthy.endpoint.close();
  endpoints.delete(healthy.endpoint);
  await assert.rejects(lstat(healthy.endpoint.directory));
  console.log('PASS: parent teardown stopped the child and removed its owned IPC endpoint');

  const failed = await run('exit-early');
  await assert.rejects(waitForSyntheticReady(failed.child), /Synthetic worker readiness failed safely\./);
  console.log('PASS: startup exit before readiness was detected');

  const stubborn = await run('stubborn-hold');
  await waitForSyntheticReady(stubborn.child);
  await stopSyntheticFixture(stubborn.child);
  assert.equal(stubborn.child.signalCode, 'SIGKILL');
  console.log('PASS: SIGTERM-resistant child was killed and exit was confirmed within the bounded cleanup budget');

  const unauthorized = await run('bad-credential');
  await assert.rejects(waitForSyntheticReady(unauthorized.child), /Synthetic worker readiness failed safely\./);
  console.log('PASS: child using an invalid credential did not become ready');

  const noReady = await run('no-ready');
  await assert.rejects(waitForSyntheticReady(noReady.child), /Synthetic worker readiness failed safely\./);
  console.log('PASS: non-exact readiness marker was rejected');
} catch (error) { runError = error; }

const childResults = await Promise.allSettled([...children].map(stopSyntheticFixture));
const endpointResults = await Promise.allSettled([...endpoints].map(endpoint => endpoint.close()));
const failures = [];
for (const result of [...childResults, ...endpointResults]) if (result.status === 'rejected') failures.push(result.reason);
failures.push(...cleanupErrors);
if (runError !== undefined) failures.unshift(runError);
if (failures.length > 0) throw new AggregateError(failures, 'Synthetic worker lifecycle or teardown failed.');
