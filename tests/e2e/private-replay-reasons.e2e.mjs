import test from 'node:test';
import assert from 'node:assert/strict';
import { runMockReplay } from '../fixtures/private-reason-harness.mjs';

test('opt-in private replay reports only trusted reasons for blocked synthetic gold fixtures', async () => {
  const report = await runMockReplay({ diagnostics: true });
  assert.equal(report.status, 'completed');
  assert.deepEqual(report.modes['rules+ollama'].rows.map(row => ({ id: row.id, cause: row.cause, operationalBlock: row.operationalBlock })), [
    { id: 'en-jwt-4', cause: 'invalid-response', operationalBlock: true },
    { id: 'en-api-key-4', cause: 'source-verification-mismatch', operationalBlock: true },
  ]);
  assert.equal(report.modes['rules+ollama'].rows[1].causeDetail, 'text-mismatch');
  for (const row of report.modes['rules+ollama'].rows) assert.equal(Object.hasOwn(row, 'requestId'), false);
});

test('default and malformed private channels remain unknown without changing generic blocking', async () => {
  const disabled = await runMockReplay({ diagnostics: false });
  assert.equal(disabled.status, 'completed');
  assert.deepEqual(disabled.modes['rules+ollama'].rows.map(row => row.cause), ['unknown', 'unknown']);

  for (const eventMode of ['absent', 'invalid', 'duplicate', 'late', 'throw', 'unmatched', 'wrong-nonce']) {
    const report = await runMockReplay({ diagnostics: true, eventMode });
    assert.equal(report.status, 'completed', eventMode);
    assert.deepEqual(report.modes['rules+ollama'].rows.map(row => row.cause), ['unknown', 'unknown'], eventMode);
    assert.ok(report.modes['rules+ollama'].rows.every(row => row.operationalBlock === true), eventMode);
  }
  const disconnected = await runMockReplay({ diagnostics: true, eventMode: 'disconnect' });
  assert.equal(disconnected.status, 'completed');
  assert.ok(disconnected.modes['rules+ollama'].rows.every(row => row.operationalBlock === true));
  const transportFailure = await runMockReplay({ diagnostics: true, transportError: true });
  assert.equal(transportFailure.status, 'completed');
  assert.deepEqual(transportFailure.modes['rules+ollama'].rows.map(row => row.cause), ['unknown', 'unknown']);
});
