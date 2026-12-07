import test from 'node:test';
import assert from 'node:assert/strict';
import corpus from '../../benchmarks/synthetic-v1/heldout-v1/fixtures.json' with { type: 'json' };
import { generatedBytes, sha256, validateCorpus } from '../../benchmarks/synthetic-v1/heldout-v1/validate.mjs';

test('held-out synthetic corpus is balanced and byte-reproducible', () => {
  const result = validateCorpus(corpus);
  assert.equal(result.ok, true, result.errors.join(', '));
  assert.deepEqual(result.byLanguage, { en: 40, th: 40, mixed: 40 });
  assert.deepEqual(result.byAction, { redact: 45, block: 30, preserve: 45 });
  assert.equal(sha256(Buffer.from(JSON.stringify(corpus, null, 2) + '\n')), sha256(generatedBytes()));
  assert.equal(corpus.cases.some(item => /AKIA|sk-ant|sk-proj|npm_SYNTHETIC/.test(item.text)), true);
  assert.equal(corpus.cases.every(item => item.text.includes(item.id)), true);
});
