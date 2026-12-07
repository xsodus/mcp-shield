import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCorpus, corpusVersion, languages } from './generate.mjs';

export const expectedCount = 120;
export const expectedByLanguage = 40;
export const expectedByAction = { redact: 45, block: 30, preserve: 45 };
export const expectedContextByAction = { redact: 3, block: 2, preserve: 3 };
export const expectedFixtureSha256 = 'e8f1603279da9c1e745167a87eaa0665f76504a47b402a681b152589bf76e729';

export function validateCorpus(corpus) {
  const errors = [];
  if (corpus?.version !== corpusVersion || corpus?.fixtureOnly !== true || corpus?.frozen !== true) errors.push('metadata');
  if (!Array.isArray(corpus?.cases) || corpus.cases.length !== expectedCount) errors.push('count');
  const ids = new Set();
  const byLanguage = Object.fromEntries(languages.map(language => [language, 0]));
  const byAction = { redact: 0, block: 0, preserve: 0 };
  const byContext = { redact: [0, 0, 0, 0, 0], block: [0, 0, 0, 0, 0], preserve: [0, 0, 0, 0, 0] };
  const byContextLanguage = Object.fromEntries(languages.map(language => [language, { redact: [0, 0, 0, 0, 0], block: [0, 0, 0, 0, 0], preserve: [0, 0, 0, 0, 0] }]));
  for (const item of corpus?.cases ?? []) {
    if (!item || typeof item.id !== 'string' || ids.has(item.id)) errors.push(`id:${item?.id ?? 'missing'}`);
    ids.add(item?.id);
    if (!languages.includes(item?.language)) errors.push(`language:${item?.id ?? 'missing'}`); else byLanguage[item.language] += 1;
    if (!Object.hasOwn(byAction, item?.expectedAction)) errors.push(`action:${item?.id ?? 'missing'}`); else byAction[item.expectedAction] += 1;
    if (!Number.isInteger(item?.contextSlot) || item.contextSlot < 0 || item.contextSlot > 4) errors.push(`context:${item?.id ?? 'missing'}`);
    else if (Object.hasOwn(byContext, item.expectedAction)) {
      byContext[item.expectedAction][item.contextSlot] += 1;
      byContextLanguage[item.language][item.expectedAction][item.contextSlot] += 1;
    }
    if (typeof item?.text !== 'string' || item.text.length === 0 || !Array.isArray(item.findings)) errors.push(`shape:${item?.id ?? 'missing'}`);
    const actionLeak = typeof item?.expectedAction === 'string' && new RegExp(`(?:^|[^A-Za-z])${item.expectedAction}(?:$|[^A-Za-z])`, 'i').test(item.text ?? '');
    if (item?.text?.includes(item.id) || item?.text?.includes(item.family) || actionLeak) errors.push(`label-leak:${item?.id ?? 'missing'}`);
    if (/\b(?:fixture|case|expected|gold|redact|block|preserve)\b/i.test(item?.text ?? '')) errors.push(`annotation-leak:${item?.id ?? 'missing'}`);
    let previousEnd = -1;
    for (const span of item?.findings ?? []) {
      const splitsSurrogate = (offset) => offset > 0 && offset < item.text.length && /[\uDC00-\uDFFF]/u.test(item.text[offset]) && /[\uD800-\uDBFF]/u.test(item.text[offset - 1]);
      if (!Number.isInteger(span.start) || !Number.isInteger(span.end) || span.start < 0 || span.end <= span.start || span.end > item.text.length || span.start < previousEnd || splitsSurrogate(span.start) || splitsSurrogate(span.end) || item.text.slice(span.start, span.end) !== span.text || span.text.includes('=')) errors.push(`span:${item.id}`);
      previousEnd = span.end;
    }
    if (item.expectedAction === 'preserve' && item.findings?.length !== 0) errors.push(`preserve-findings:${item.id}`);
    if (item.expectedAction !== 'preserve' && item.findings?.length === 0) errors.push(`missing-findings:${item.id}`);
  }
  for (const language of languages) if (byLanguage[language] !== expectedByLanguage) errors.push(`language-count:${language}`);
  for (const [action, count] of Object.entries(expectedByAction)) if (byAction[action] !== count) errors.push(`action-count:${action}`);
  for (const language of languages) for (const [action, count] of Object.entries(expectedContextByAction)) if (byContextLanguage[language][action].some(slot => slot !== count)) errors.push(`context-distribution:${language}:${action}`);
  for (const item of corpus?.cases ?? []) {
    if (item.family === 'aws-access-key-id' && !item.text.includes('AKIASYNTHETIC0000000')) errors.push(`aws-control:${item.id}`);
    if (item.family === 'lookalike-hash' && !item.text.includes('0123456789abcdef0123456789abcdef')) errors.push(`hash-control:${item.id}`);
    if (item.family === 'placeholder' && !item.text.includes('<REDACTED>')) errors.push(`placeholder-control:${item.id}`);
  }
  return { ok: errors.length === 0, errors, count: corpus?.cases?.length ?? 0, byLanguage, byAction, byContext, byContextLanguage };
}

export function generatedBytes() {
  return Buffer.from(`${JSON.stringify(buildCorpus(), null, 2)}\n`);
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? fileURLToPath(new URL('./fixtures.json', import.meta.url));
  const raw = await readFile(file);
  const corpus = JSON.parse(raw);
  const result = validateCorpus(corpus);
  if (!result.ok) { console.error(JSON.stringify(result)); process.exit(1); }
  const generated = generatedBytes();
  if (!generated.equals(raw)) { console.error('fixtures.json is not reproducible from generate.mjs'); process.exit(1); }
  if (sha256(raw) !== expectedFixtureSha256) { console.error('fixtures.json raw SHA-256 changed'); process.exit(1); }
  console.log(JSON.stringify({ ...result, sha256: sha256(raw) }));
}
