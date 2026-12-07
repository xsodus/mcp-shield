import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCorpus, corpusVersion, languages } from './generate.mjs';

export const expectedCount = 120;
export const expectedByLanguage = 40;
export const expectedByAction = { redact: 45, block: 30, preserve: 45 };
export const expectedFixtureSha256 = 'c9dac90351d9dd09bd9e74c650a5398c11a3b28a72852d70db4af9719c480122';

export function validateCorpus(corpus) {
  const errors = [];
  if (corpus?.version !== corpusVersion || corpus?.fixtureOnly !== true || corpus?.frozen !== true) errors.push('metadata');
  if (!Array.isArray(corpus?.cases) || corpus.cases.length !== expectedCount) errors.push('count');
  const ids = new Set();
  const byLanguage = Object.fromEntries(languages.map(language => [language, 0]));
  const byAction = { redact: 0, block: 0, preserve: 0 };
  for (const item of corpus?.cases ?? []) {
    if (!item || typeof item.id !== 'string' || ids.has(item.id)) errors.push(`id:${item?.id ?? 'missing'}`);
    ids.add(item?.id);
    if (!languages.includes(item?.language)) errors.push(`language:${item?.id ?? 'missing'}`); else byLanguage[item.language] += 1;
    if (!Object.hasOwn(byAction, item?.expectedAction)) errors.push(`action:${item?.id ?? 'missing'}`); else byAction[item.expectedAction] += 1;
    if (typeof item?.text !== 'string' || item.text.length === 0 || !Array.isArray(item.findings)) errors.push(`shape:${item?.id ?? 'missing'}`);
    const actionLeak = typeof item?.expectedAction === 'string' && new RegExp(`(?:^|[^A-Za-z])${item.expectedAction}(?:$|[^A-Za-z])`, 'i').test(item.text ?? '');
    if (item?.text?.includes(item.id) || item?.text?.includes(item.family) || actionLeak) errors.push(`label-leak:${item?.id ?? 'missing'}`);
    if (/\b(?:fixture|case|expected|gold|redact|block|preserve)\b/i.test(item?.text ?? '')) errors.push(`annotation-leak:${item?.id ?? 'missing'}`);
    let previousEnd = -1;
    for (const span of item?.findings ?? []) {
      const splitsSurrogate = (offset) => offset > 0 && offset < item.text.length && /[\uDC00-\uDFFF]/u.test(item.text[offset]) && /[\uD800-\uDBFF]/u.test(item.text[offset - 1]);
      if (!Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0 || span.end <= span.start || span.end > item.text.length || span.start < previousEnd || splitsSurrogate(span.start) || splitsSurrogate(span.end) || item.text.slice(span.start, span.end) !== span.text) errors.push(`span:${item.id}`);
      previousEnd = span.end;
    }
    if (item.expectedAction === 'preserve' && item.findings?.length !== 0) errors.push(`preserve-findings:${item.id}`);
    if (item.expectedAction !== 'preserve' && item.findings?.length === 0) errors.push(`missing-findings:${item.id}`);
  }
  for (const language of languages) if (byLanguage[language] !== expectedByLanguage) errors.push(`language-count:${language}`);
  for (const [action, count] of Object.entries(expectedByAction)) if (byAction[action] !== count) errors.push(`action-count:${action}`);
  return { ok: errors.length === 0, errors, count: corpus?.cases?.length ?? 0, byLanguage, byAction };
}

export function generatedBytes() {
  return Buffer.from(`${JSON.stringify(buildCorpus(), null, 2)}\n`);
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? fileURLToPath(new URL('./fixtures.json', import.meta.url));
  const corpus = JSON.parse(await readFile(file, 'utf8'));
  const result = validateCorpus(corpus);
  if (!result.ok) { console.error(JSON.stringify(result)); process.exit(1); }
  const generated = generatedBytes();
  const actual = Buffer.from(JSON.stringify(corpus, null, 2) + '\n');
  if (!generated.equals(actual)) { console.error('fixtures.json is not reproducible from generate.mjs'); process.exit(1); }
  if (sha256(actual) !== expectedFixtureSha256) { console.error('fixtures.json raw SHA-256 changed'); process.exit(1); }
  console.log(JSON.stringify({ ...result, sha256: sha256(actual) }));
}
