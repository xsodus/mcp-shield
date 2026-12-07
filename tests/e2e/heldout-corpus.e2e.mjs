import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import corpus from '../../benchmarks/synthetic-v1/heldout-v1/fixtures.json' with { type: 'json' };
import { generatedBytes, expectedContextByAction, expectedFixtureSha256, sha256, validateCorpus } from '../../benchmarks/synthetic-v1/heldout-v1/validate.mjs';

test('held-out synthetic corpus is balanced and byte-reproducible', async () => {
  const result = validateCorpus(corpus);
  assert.equal(result.ok, true, result.errors.join(', '));
  assert.deepEqual(result.byLanguage, { en: 40, th: 40, mixed: 40 });
  assert.deepEqual(result.byAction, { redact: 45, block: 30, preserve: 45 });
  assert.deepEqual(result.byContext, { redact: [9, 9, 9, 9, 9], block: [6, 6, 6, 6, 6], preserve: [9, 9, 9, 9, 9] });
  for (const language of ['en', 'th', 'mixed']) assert.deepEqual(result.byContextLanguage[language], { redact: [3, 3, 3, 3, 3], block: [2, 2, 2, 2, 2], preserve: [3, 3, 3, 3, 3] });
  assert.deepEqual(Object.fromEntries(Object.entries(expectedContextByAction)), { redact: 3, block: 2, preserve: 3 });
  const raw = await readFile(new URL('../../benchmarks/synthetic-v1/heldout-v1/fixtures.json', import.meta.url));
  assert.equal(sha256(raw), expectedFixtureSha256);
  assert.equal(raw.equals(generatedBytes()), true);
  assert.equal(corpus.cases.some(item => /AKIA|sk-ant|sk-proj|npm_SYNTHETIC/.test(item.text)), true);
  assert.equal(corpus.cases.every(item => !item.text.includes(item.id) && !item.text.includes(item.family) && !new RegExp(`(?:^|[^A-Za-z])${item.expectedAction}(?:$|[^A-Za-z])`, 'i').test(item.text)), true);
  assert.equal(corpus.cases.every(item => item.findings.every(span => item.text.slice(span.start, span.end) === span.text)), true);
  assert.equal(corpus.cases.every(item => !/\b(?:fixture|case|expected|gold|redact|block|preserve)\b/i.test(item.text)), true);
  assert.equal(corpus.cases.filter(item => item.expectedAction !== 'preserve').every(item => item.findings.every(span => !span.text.includes('=') && item.text.slice(span.start, span.end) === span.text)), true);

  const temp = await mkdtemp(join(tmpdir(), 'heldout-corpus-'));
  try {
    const altered = Buffer.from(raw.toString('utf8').replace('{\n  "version"', '{\n  \n  "version"'));
    const alteredPath = join(temp, 'fixtures.json');
    await writeFile(alteredPath, altered, { flag: 'wx' });
    const validation = spawnSync(process.execPath, ['benchmarks/synthetic-v1/heldout-v1/validate.mjs', alteredPath], { encoding: 'utf8' });
    assert.equal(validation.status, 1);
    assert.match(validation.stderr, /raw SHA-256 changed|not reproducible/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
