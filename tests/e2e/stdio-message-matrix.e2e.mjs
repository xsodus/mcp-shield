import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('built wrapper matches the synthetic P02 STDIO message matrix', () => {
  const result = spawnSync(process.execPath, ['tests/manual/stdio-message-matrix.mjs'], {
    encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /PASS: built wrapper matched the P02 STDIO behavior matrix/);
});
