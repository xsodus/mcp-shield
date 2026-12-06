import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { afterReadOnlyRootCheck } from '../../scripts/confinement-probe-guards.mjs';
import { processGroupHasRunningProcesses, runBounded } from '../../scripts/confinement-process.mjs';

const toy = fileURLToPath(new URL('../../scripts/worker-confinement-toy.mjs', import.meta.url));

test('root write probe is not called unless mountinfo proves root is read-only', () => {
  let calls = 0;
  const attempt = () => { calls += 1; return true; };
  const writable = '31 25 0:28 / / rw,nosuid - overlay overlay rw';
  const unavailable = 'malformed mount information';
  const readonly = '31 25 0:28 / / ro,nosuid - overlay overlay rw';
  const duplicate = `${readonly}\n32 25 0:29 / / rw,nosuid - overlay overlay rw`;
  const malformedRoot = 'invalid invalid invalid invalid / ro garbage';

  assert.deepEqual(afterReadOnlyRootCheck(writable, attempt), { checked: false, result: false });
  assert.deepEqual(afterReadOnlyRootCheck(unavailable, attempt), { checked: false, result: false });
  assert.deepEqual(afterReadOnlyRootCheck(duplicate, attempt), { checked: false, result: false });
  assert.deepEqual(afterReadOnlyRootCheck(malformedRoot, attempt), { checked: false, result: false });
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

test('process group scan detects a ready live toy before cleanup', async () => {
  const child = spawn(process.execPath, [toy, 'lifetime-hold'], {
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore'],
    detached: true,
    shell: false,
  });
  let readyBuffer = '';
  let timeoutId;
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      readyBuffer = `${readyBuffer}${chunk.toString('utf8')}`.slice(-'MCP_SHIELD_HELPER_READY\n'.length);
      if (readyBuffer === 'MCP_SHIELD_HELPER_READY\n') resolve(true);
    });
    child.once('error', reject);
  });
  const timeout = new Promise(resolve => { timeoutId = setTimeout(() => resolve(false), 1000); });
  try {
    assert.equal(await Promise.race([ready, timeout]), true);
    clearTimeout(timeoutId);
    assert.equal(processGroupHasRunningProcesses(child.pid), true);
  } finally {
    clearTimeout(timeoutId);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already stopped. */ }
  }
  const stoppedBy = Date.now() + 500;
  while (processGroupHasRunningProcesses(child.pid) && Date.now() < stoppedBy) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(processGroupHasRunningProcesses(child.pid), false);
});

test('preflight passes Bubblewrap toy checks on a capable host', { skip: process.env.MCP_SHIELD_REQUIRE_BWRAP !== '1' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const preflight = fileURLToPath(new URL('../../scripts/worker-confinement-preflight.mjs', import.meta.url));
  const result = spawnSync('setpriv', ['--no-new-privs', '--', process.execPath, preflight], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no_new_privs_unprivileged_context: AVAILABLE/);
  assert.match(result.stdout, /namespace_behavior_probe: PASS/);
  assert.match(result.stdout, /bubblewrap_behavior_probe: PASS/);
  assert.match(result.stdout, /worker_launcher_and_required_controls: NOT_VERIFIED/);
  assert.match(result.stdout, /result: BLOCKED/);
});
