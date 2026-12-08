import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTrustedReasons, buildTargetedReport, buildUpstreamArgs, projectTargetedMode, runBoundedProcess } from '../../benchmarks/synthetic-v1/targeted-report.mjs';
import { createTrustedReasonCollector } from '../../benchmarks/synthetic-v1/trusted-reason-collector.mjs';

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
    { id: 'same-fixture', phase: 'first', label: 'redact', outcome: 'blocked' },
    { id: 'same-fixture', phase: 'warm', label: 'redact', outcome: 'blocked' },
  ];
  const collector = createTrustedReasonCollector({ nonce: 'nonce' });
  collector.beginRequest({ requestId: 3, fixtureId: 'same-fixture', phase: 'first' });
  collector.observe({ kind: 'mcp-shield-inference-reason', nonce: 'nonce', event: { requestId: 3, method: 'tools/call', reason: 'invalid-response' } });
  collector.completeResponse({ jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
  collector.beginRequest({ requestId: 4, fixtureId: 'same-fixture', phase: 'warm' });
  collector.observe({ kind: 'mcp-shield-inference-reason', nonce: 'nonce', event: { requestId: 4, method: 'tools/call', reason: 'source-verification-mismatch' } });
  collector.completeResponse({ jsonrpc: '2.0', id: 4, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
  collector.close();
  const projected = projectTargetedMode({ first: { latencyMs: {} }, rows: applyTrustedReasons(rows, collector.snapshot()) });
  assert.deepEqual(projected.rows.map(row => row.cause), ['invalid-response', 'source-verification-mismatch']);
});

test('ambiguous fixture-phase associations do not attribute trusted reasons', () => {
  const row = { id: 'fixture', phase: 'first', label: 'redact', outcome: 'blocked' };
  const event = { requestId: 3, fixtureId: 'fixture', phase: 'first', reason: 'deadline' };
  assert.deepEqual(applyTrustedReasons([row], { reasons: [event, { ...event, requestId: 4, reason: 'invalid-response' }] }).map(r => r.cause), ['unknown']);
  assert.deepEqual(applyTrustedReasons([row, { ...row }], { reasons: [event] }).map(r => r.cause), ['unknown', 'unknown']);
});

test('only the current validated mismatch can supply cause detail', () => {
  const row = { id: 'fixture', phase: 'first', label: 'redact', outcome: 'blocked', causeDetail: 'raw sensitive text' };
  const event = { requestId: 3, fixtureId: 'fixture', phase: 'first', reason: 'deadline' };
  for (const receipt of [null, { poisoned: true, reasons: [] }, { reasons: [] }, { reasons: [event] }]) {
    const [result] = projectTargetedMode({ rows: applyTrustedReasons([row], receipt) }).rows;
    assert.equal(Object.hasOwn(result, 'causeDetail'), false);
    assert.doesNotMatch(JSON.stringify(result), /raw sensitive text/);
  }
  const [mismatch] = applyTrustedReasons([row], { reasons: [{ ...event, reason: 'source-verification-mismatch', detail: 'text-mismatch' }] });
  assert.equal(mismatch.causeDetail, 'text-mismatch');
});

test('trusted reason collector is temporal and conservative', () => {
  const blocked = id => ({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
  const event = (nonce, requestId, reason = 'deadline') => ({ kind: 'mcp-shield-inference-reason', nonce, event: { requestId, method: 'tools/call', reason } });

  const beforeStart = createTrustedReasonCollector({ nonce: 'nonce' });
  beforeStart.observe(event('nonce', 3));
  beforeStart.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  beforeStart.completeResponse(blocked(3));
  beforeStart.close();
  assert.equal(beforeStart.snapshot().poisoned, true);

  const lateDuplicate = createTrustedReasonCollector({ nonce: 'nonce' });
  lateDuplicate.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  lateDuplicate.observe(event('nonce', 3));
  lateDuplicate.completeResponse(blocked(3));
  lateDuplicate.beginRequest({ requestId: 4, fixtureId: 'other', phase: 'first' });
  lateDuplicate.observe(event('nonce', 3));
  assert.equal(lateDuplicate.snapshot().poisoned, true);

  const disconnect = createTrustedReasonCollector({ nonce: 'nonce' });
  disconnect.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  disconnect.observe(event('nonce', 3));
  disconnect.completeResponse(blocked(3));
  disconnect.disconnect(false);
  assert.equal(disconnect.snapshot().poisoned, true);

  const positive = createTrustedReasonCollector({ nonce: 'nonce' });
  positive.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  positive.observe(event('nonce', 3, 'invalid-response'));
  positive.completeResponse(blocked(3));
  positive.close();
  assert.deepEqual(positive.snapshot().reasons, [{ requestId: 3, fixtureId: 'fixture', phase: 'first', reason: 'invalid-response' }]);

  const extraResponse = createTrustedReasonCollector({ nonce: 'nonce' });
  extraResponse.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  extraResponse.observe(event('nonce', 3));
  extraResponse.completeResponse({ jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'Response blocked by MCP Shield.', data: 'unexpected' } });
  assert.equal(extraResponse.snapshot().poisoned, true);

  const shutdownLate = createTrustedReasonCollector({ nonce: 'nonce' });
  shutdownLate.beginRequest({ requestId: 3, fixtureId: 'fixture', phase: 'first' });
  shutdownLate.observe(event('nonce', 3));
  shutdownLate.completeResponse(blocked(3));
  shutdownLate.close();
  shutdownLate.observe(event('nonce', 3));
  assert.equal(shutdownLate.snapshot().poisoned, true);
});

test('bounded activation helper terminates a hanging child', async () => {
  await assert.rejects(() => runBoundedProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore', timeoutMs: 20 }), /activation-timeout/);
});
