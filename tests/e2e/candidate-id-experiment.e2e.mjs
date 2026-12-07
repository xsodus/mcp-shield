import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAdditionalRedactions, countExactReachable, enumerateCandidates, residualGoldSpans, runExperiment } from '../../benchmarks/synthetic-v1/candidate-id-experiment.mjs';

test('candidate-ID experiment is frozen, bounded, and reports only safe outcomes', async () => {
  const report = await runExperiment();
  assert.equal(report.fixtureOnly, true);
  assert.equal(report.modelAccuracy, false);
  assert.equal(report.trial.frozen, true);
  assert.equal(report.trial.fixtureSha256, '41bb28285e52e9986c184507cfca4ca155c3cb3ce3ddc4bf2ce506455b42c1e8');
  assert.equal(report.trial.caseIds.length, 10);
  assert.equal(report.candidateRecallCeiling.rawAll.annotatedTotal, 8);
  assert.equal(report.candidateRecallCeiling.rawAll.reachable, 7);
  assert.equal(report.candidateRecallCeiling.postRulesUnresolved.annotatedTotal, 1);
  assert.equal(report.candidateRecallCeiling.postRulesUnresolved.reachable, 1);
  assert.equal(report.modes.rulesOnly.exactActions, 8);
  assert.equal(report.modes.modelSpanGoldUpperBound.exactActions, 10);
  assert.equal(report.modes.candidateIdCanned.exactActions, 8);
  assert.equal(report.modes.candidateIdCanned.harnessFailures, 1);
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /sk_test_SYNTHETIC|eyJhbGci|example-password|fixture-access-phrase/);
  assert.ok(report.rows.every(row => row.id && !Object.hasOwn(row, 'text')));
});

test('classifier seam receives only masked context and opaque IDs', async () => {
  const requests = [];
  const report = await runExperiment({ classifier: request => {
    requests.push(request);
    return { fieldId: request.fieldId, verdicts: request.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' })) };
  } });
  assert.ok(requests.length > 0);
  for (const request of requests) {
    assert.deepEqual(Object.keys(request).sort(), ['candidateIds', 'context', 'fieldId']);
    assert.ok(request.candidateIds.every(id => /^candidate-\d+$/.test(id)));
    assert.ok(!('positions' in request));
    assert.ok(!('findings' in request));
    assert.doesNotMatch(request.context, /sk_test_SYNTHETIC|eyJhbGci|example-password|fixture-access-phrase/);
  }
  assert.equal(report.modes.candidateIdCanned.harnessFailures, 1); // the owned scanner failure remains operationally unknown.
  assert.equal(report.modes.candidateIdCanned.exactActions, 8); // deterministic redactions remain authoritative.
});

test('invalid candidate verdicts become blocked-by-error, never clean detection', async () => {
  for (const fault of ['duplicate', 'conflict', 'missing', 'unknown', 'malformed']) {
    const report = await runExperiment({ fault });
    assert.ok(report.modes.candidateIdCanned.harnessFailures > 0, fault);
    assert.ok(report.modes.candidateIdCanned.noResultBlocks > 0, fault);
    assert.ok(report.rows.some(row => row.candidateId.action === 'blocked-by-error'), fault);
  }
});

test('candidate enumeration cap is explicit and bounded', () => {
  const text = Array.from({ length: 65 }, (_, index) => `candidate${index}abcdefgh`).join(' ');
  assert.throws(() => enumerateCandidates(text), /candidate-cap/);
});

test('post-rules ceiling counts whole exact spans and rejects partial overlap', () => {
  const candidates = [{ id: 'candidate-1', start: 0, end: 3 }, { id: 'candidate-2', start: 10, end: 13 }];
  assert.equal(countExactReachable(candidates, [{ start: 0, end: 3, text: 'one' }, { start: 5, end: 8, text: 'two' }]), 1);
  assert.deepEqual(residualGoldSpans([{ start: 0, end: 3 }, { start: 2, end: 5 }], [{ start: 0, end: 3 }]), [{ start: 2, end: 5 }]);
  assert.throws(() => applyAdditionalRedactions('one two', 'one two', [{ start: 0, end: 3, text: 'one' }], [{ start: 2, end: 5, text: 'e t' }]), /span-overlap/);
});
