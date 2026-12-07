import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildCorpus, corpusVersion, languages } from './generate.mjs';

export const expectedCount = 120;
export const expectedByLanguage = 40;
export const expectedByAction = { redact: 45, block: 30, preserve: 45 };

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
    let previousEnd = -1;
    for (const span of item?.findings ?? []) {
      if (!Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0 || span.end <= span.start || span.end > item.text.length || span.start < previousEnd) errors.push(`span:${item.id}`);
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2] ?? new URL('./fixtures.json', import.meta.url);
  const corpus = JSON.parse(await readFile(file, 'utf8'));
  const result = validateCorpus(corpus);
  if (!result.ok) { console.error(JSON.stringify(result)); process.exit(1); }
  const generated = generatedBytes();
  const actual = Buffer.from(JSON.stringify(corpus, null, 2) + '\n');
  if (!generated.equals(actual)) { console.error('fixtures.json is not reproducible from generate.mjs'); process.exit(1); }
  console.log(JSON.stringify({ ...result, sha256: sha256(actual) }));
}
