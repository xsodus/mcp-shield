import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('built wrapper propagates matching client cancellation and discards the late result', () => {
  const result = spawnSync(process.execPath, ['tests/manual/stdio-cancellation.mjs'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /PASS: built CLI suppressed late cancellation payloads/);
});
