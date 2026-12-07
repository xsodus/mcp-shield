import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTrustedReasons, buildTargetedReport, buildUpstreamArgs, projectTargetedMode, runBoundedProcess } from '../../benchmarks/synthetic-v1/targeted-report.mjs';

test('targeted report projects only action and harness outcomes', () => {
  const projected = projectTargetedMode({ first: { latencyMs: { p50: 1, p95: 2 } }, rows: [
    { id: 'redact', phase: 'first', label: 'redact', outcome: 'exact' },
    { id: 'block', phase: 'first', label: 'redact', outcome: 'blocked' },
    { id: 'fail', phase: 'first', label: 'redact', outcome: 'failure' },
  ] });
  assert.deepEqual(projected, { samples: 3, exactActions: 1, operationalBlocks: 1, harnessFailures: 1, timingMs: { p50: 1, p95: 2 }, rows: [
    { id: 'redact', phase: 'first', expectedAction: 'redact', exactAction: true, operationalBlock: false, harnessFailure: false, cause: 'unknown' },
    { id: 'block', phase: 'first', expectedAction: 'redact', exactAction: false, operationalBlock: true, harnessFailure: false, cause: 'unknown' },
    { id: 'fail', phase: 'first', expectedAction: 'redact', exactAction: false, operationalBlock: false, harnessFailure: true, cause: 'unknown' },
  ] });
  const report = buildTargetedReport({ modes: { 'rules-only': { first: { latencyMs: {} }, rows: [{ id: 'fail', phase: 'first', label: 'redact', outcome: 'failure' }] } }, model: 'synthetic', digest: 'd', fixtureSha256: 'f', fixtureSelection: ['x'], selected: 1 });
  assert.equal(report.status, 'INCOMPLETE');
  assert.doesNotMatch(JSON.stringify(report), /\b(tp|fp|fn|precision|recall)\b/);
  assert.deepEqual(buildUpstreamArgs(true), ['--upstream', '--targeted']);
  assert.deepEqual(buildUpstreamArgs(false), ['--upstream']);
});

test('trusted reason projection observes distinct owned reasons without fixture inference', () => {
  const rows = [
    { id: 'same-fixture', phase: 'first', label: 'redact', requestId: 3, outcome: 'blocked' },
    { id: 'same-fixture', phase: 'warm', label: 'redact', requestId: 4, outcome: 'blocked' },
  ];
  const projected = projectTargetedMode({ first: { latencyMs: {} }, rows: applyTrustedReasons(rows, [
    { kind: 'mcp-shield-inference-reason', nonce: 'nonce', event: { requestId: 3, method: 'tools/call', reason: 'invalid-response' } },
    { kind: 'mcp-shield-inference-reason', nonce: 'nonce', event: { requestId: 4, method: 'tools/call', reason: 'source-verification-mismatch' } },
  ], { nonce: 'nonce', requestRows: new Map([[3, { fixtureId: 'same-fixture', phase: 'first' }], [4, { fixtureId: 'same-fixture', phase: 'warm' }]]) }) });
  assert.deepEqual(projected.rows.map(row => row.cause), ['invalid-response', 'source-verification-mismatch']);
});

test('bounded activation helper terminates a hanging child', async () => {
  await assert.rejects(() => runBoundedProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore', timeoutMs: 20 }), /activation-timeout/);
});
