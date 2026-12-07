import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('paired built-policy benchmark is fixture-only and bounded', () => {
  const run = spawnSync(process.execPath, ['benchmarks/synthetic-v1/paired-wrapper.mjs'], { encoding: 'utf8', timeout: 15000, maxBuffer: 2_000_000 });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.fixtureOnly, true);
  assert.equal(report.modelAccuracy, false);
  assert.ok(report.modes['rules-only'].first.p50WallMs >= 0);
  assert.ok(report.modes['rules+ollama-fixture'].repeat.p95WallMs >= 0);
  assert.equal(report.modes['rules-only'].exactOutcomes, 12);
  assert.equal(report.modes['rules+ollama-fixture'].exactOutcomes, 12);
  assert.equal(report.modes['rules+ollama-fixture'].selectedOutcomes.find((row) => row.id === 'curated-en-block').chatCalls, 0);
  assert.equal(report.modes['rules+ollama-fixture'].selectedOutcomes.find((row) => row.id === 'curated-mixed-model-only').exact, true);
  assert.equal(report.modes['rules-only'].confirmedDetections, 2);
  assert.equal(report.modes['rules+ollama-fixture'].blockedByError, 0);
  assert.equal(report.modes['rules-only'].diagnosticReasons.other, 0);
  assert.equal(report.modes['rules-only'].credentialSpanMetrics.status, 'not-computed');
  assert.equal(report.coverage.unsupportedByLanguage.en.count, 22);
  assert.equal(report.scope.execution.includes('no network'), true);
});
