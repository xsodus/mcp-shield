import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('targeted diagnostic replay is bounded and non-disclosing', async () => {
  const { stdout, stderr } = await run(process.execPath, ['scripts/targeted-diagnostic-replay.mjs'], { timeout: 5000 });
  assert.equal(stderr, '');
  const report = JSON.parse(stdout);
  assert.equal(report.reasonClassification, 'unsolved-without-private-runtime-channel');
  assert.deepEqual(report.rows.map((row) => row.id), ['en-api-key-1', 'th-api-key-1']);
  assert.ok(report.rows.every((row) => row.action === 'release' && row.exact === true && row.diagnosticReason === 'other'));
  assert.doesNotMatch(stdout, /sk_test|SYNTHETIC|alice@example/);
});
