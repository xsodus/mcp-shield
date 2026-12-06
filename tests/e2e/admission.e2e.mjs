import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('multi-client fixture shares bounded FIFO admission over private IPC', () => {
  const output = execFileSync(process.execPath, ['tests/manual/admission-fixture.mjs'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.match(output, /three client processes share exactly eight waiting slots/);
  assert.match(output, /dropping the active caller leaves its physical work in the active slot/);
  assert.match(output, /barriers establish FIFO start order across clients/);
});
