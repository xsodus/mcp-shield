import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('real-daemon pilot rejects unavailable readiness without metrics', () => {
  const result = spawnSync(process.execPath, ['scripts/ollama-pilot.mjs', 'synthetic-fixture', 'a'.repeat(64), '--local-only'], { encoding: 'utf8', timeout: 5000, maxBuffer: 100_000 });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'UNAVAILABLE');
  assert.equal(report.metrics, null);
  assert.equal(report.cases.every((entry) => entry.status === 'not-run'), true);
});
