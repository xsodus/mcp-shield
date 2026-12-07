import test from 'node:test';
import assert from 'node:assert/strict';
import { runPrivateReplay } from '../../benchmarks/synthetic-v1/private-replay-reasons.mjs';

test('opt-in private replay reports only trusted reasons for blocked synthetic gold fixtures', async () => {
  const report = await runPrivateReplay({ diagnostics: true });
  assert.equal(report.status, 'completed');
  assert.equal(report.channel, 'private-opt-in');
  assert.deepEqual(report.rows.map(row => ({ id: row.id, cause: row.cause, operationalBlock: row.operationalBlock })), [
    { id: 'en-jwt-4', cause: 'invalid-response', operationalBlock: true },
    { id: 'en-api-key-4', cause: 'source-verification-mismatch', operationalBlock: true },
  ]);
  for (const row of report.rows) assert.equal(Object.hasOwn(row, 'requestId'), false);
});

test('default and malformed private channels remain unknown without changing generic blocking', async () => {
  const disabled = await runPrivateReplay({ diagnostics: false });
  assert.equal(disabled.status, 'completed');
  assert.deepEqual(disabled.rows.map(row => row.cause), ['unknown', 'unknown']);

  for (const eventMode of ['absent', 'invalid', 'duplicate', 'late', 'throw', 'unmatched', 'wrong-nonce']) {
    const report = await runPrivateReplay({ diagnostics: true, eventMode });
    assert.equal(report.status, 'completed', eventMode);
    assert.deepEqual(report.rows.map(row => row.cause), ['unknown', 'unknown'], eventMode);
    assert.ok(report.rows.every(row => row.operationalBlock === true), eventMode);
  }
  const disconnected = await runPrivateReplay({ diagnostics: true, eventMode: 'disconnect' });
  assert.equal(disconnected.status, 'completed');
  assert.ok(disconnected.rows.every(row => row.operationalBlock === true));
  const transportFailure = await runPrivateReplay({ diagnostics: true, transportError: true });
  assert.equal(transportFailure.status, 'completed');
  assert.deepEqual(transportFailure.rows.map(row => row.cause), ['unknown', 'unknown']);
});
