import test from 'node:test';
import assert from 'node:assert/strict';
import corpus from '../../benchmarks/synthetic-v1/heldout-v1/fixtures.json' with { type: 'json' };
import { readFile } from 'node:fs/promises';
import { generatedBytes, expectedFixtureSha256, sha256, validateCorpus } from '../../benchmarks/synthetic-v1/heldout-v1/validate.mjs';

test('held-out synthetic corpus is balanced and byte-reproducible', async () => {
  const result = validateCorpus(corpus);
  assert.equal(result.ok, true, result.errors.join(', '));
  assert.deepEqual(result.byLanguage, { en: 40, th: 40, mixed: 40 });
  assert.deepEqual(result.byAction, { redact: 45, block: 30, preserve: 45 });
  const raw = await readFile(new URL('../../benchmarks/synthetic-v1/heldout-v1/fixtures.json', import.meta.url));
  assert.equal(sha256(raw), expectedFixtureSha256);
  assert.equal(raw.equals(generatedBytes()), true);
  assert.equal(corpus.cases.some(item => /AKIA|sk-ant|sk-proj|npm_SYNTHETIC/.test(item.text)), true);
  assert.equal(corpus.cases.every(item => !item.text.includes(item.id) && !item.text.includes(item.family) && !new RegExp(`(?:^|[^A-Za-z])${item.expectedAction}(?:$|[^A-Za-z])`, 'i').test(item.text)), true);
  assert.equal(corpus.cases.every(item => item.findings.every(span => item.text.slice(span.start, span.end) === span.text)), true);
  assert.equal(corpus.cases.every(item => !/\b(?:fixture|case|expected|gold|redact|block|preserve)\b/i.test(item.text)), true);
});
