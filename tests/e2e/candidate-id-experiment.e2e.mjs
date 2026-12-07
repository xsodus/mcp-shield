import test from 'node:test';
import assert from 'node:assert/strict';
import { runExperiment } from '../../benchmarks/synthetic-v1/candidate-id-experiment.mjs';

test('candidate-ID experiment is frozen, bounded, and reports only safe outcomes', async () => {
  const report = await runExperiment();
  assert.equal(report.fixtureOnly, true);
  assert.equal(report.modelAccuracy, false);
  assert.equal(report.trial.frozen, true);
  assert.equal(report.trial.caseIds.length, 9);
  assert.equal(report.candidateRecallCeiling.goldSpans, 7);
  assert.equal(report.candidateRecallCeiling.reachable, 6);
  assert.equal(report.modes.rulesOnly.exactActions, 9);
  assert.equal(report.modes.modelSpanCanned.exactActions, 9);
  assert.equal(report.modes.candidateIdCanned.exactActions, 9);
  assert.equal(report.modes.candidateIdCanned.candidateFailures, 0);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /sk_test_SYNTHETIC|eyJhbGci|example-password|fixture-access-phrase/);
  assert.ok(report.rows.every(row => row.id && !Object.hasOwn(row, 'text')));
});

test('invalid candidate verdicts become blocked-by-error, never clean detection', async () => {
  for (const fault of ['duplicate', 'missing', 'unknown', 'malformed']) {
    const report = await runExperiment({ fault });
    assert.ok(report.modes.candidateIdCanned.candidateFailures > 0, fault);
    assert.ok(report.modes.candidateIdCanned.noResultBlocks > 0, fault);
    assert.ok(report.rows.some(row => row.candidateId.action === 'blocked-by-error'), fault);
  }
});
