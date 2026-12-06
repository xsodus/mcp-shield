import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('synthetic scope enforces memory limit and cleans up', { skip: process.env.MCP_SHIELD_TEST_SYSTEMD !== '1' || process.platform !== 'linux' }, () => {
  const script = fileURLToPath(new URL('../manual/systemd-resource-probe.py', import.meta.url));
  const result = spawnSync('python3', [script], { encoding: 'utf8', timeout: 40000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    memory_limit: 67108864, swap_limit: 0, task_limit: 32,
    inherited: true, oom_kill: true, invalid_limit_rejected: true, cleaned_up: true,
  });
});
