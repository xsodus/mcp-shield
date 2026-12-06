import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('built opt-in Ollama wrapper fixture rendezvous', () => {
  const result = spawnSync(process.execPath, ['tests/manual/ollama-wrapper.mjs'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /built wrapper hid deterministic tokens/);
});
