import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { afterReadOnlyRootCheck } from '../../scripts/confinement-probe-guards.mjs';
import { runBounded } from '../../scripts/confinement-process.mjs';

const toy = fileURLToPath(new URL('../../scripts/worker-confinement-toy.mjs', import.meta.url));

test('root write probe is not called unless mountinfo proves root is read-only', () => {
  let calls = 0;
  const attempt = () => { calls += 1; return true; };
  const writable = '31 25 0:28 / / rw,nosuid - overlay overlay rw';
  const unavailable = 'malformed mount information';
  const readonly = '31 25 0:28 / / ro,nosuid - overlay overlay rw';

  assert.deepEqual(afterReadOnlyRootCheck(writable, attempt), { checked: false, result: false });
  assert.deepEqual(afterReadOnlyRootCheck(unavailable, attempt), { checked: false, result: false });
  assert.equal(calls, 0);
  assert.deepEqual(afterReadOnlyRootCheck(readonly, attempt), { checked: true, result: true });
  assert.equal(calls, 1);
});

test('hard timeout kills the fixed toy and its forked helper within the bound', async () => {
  const started = Date.now();
  const result = await runBounded(process.execPath, [toy, 'lifetime-parent'], {
    PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C',
  }, 500, 'MCP_SHIELD_HELPER_READY\n');

  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.equal(result.readySeen, true);
  assert.equal(result.childrenStopped, true);
  assert.ok(Date.now() - started < 1800);
});
