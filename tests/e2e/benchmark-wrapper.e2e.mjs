import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('paired built-policy benchmark is fixture-only and bounded', () => {
  const run = spawnSync(process.execPath, ['benchmarks/synthetic-v1/paired-wrapper.mjs'], { encoding: 'utf8', timeout: 15000, maxBuffer: 2_000_000 });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.fixtureOnly, true);
  assert.equal(report.modelAccuracy, false);
  assert.ok(report.modes['rules-only'].cold.p50WallMs >= 0);
  assert.ok(report.modes['rules+ollama-fixture'].warm.p95WallMs >= 0);
});
