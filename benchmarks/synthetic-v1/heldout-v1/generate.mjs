import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const corpusVersion = 'heldout-v1';
export const languages = ['en', 'th', 'mixed'];

const prefixes = {
  en: 'Synthetic English fixture',
  th: 'ฟิกซ์เจอร์สังเคราะห์ภาษาไทย',
  mixed: 'Synthetic mixed / ไทย fixture',
};

const redactFamilies = [
  ['npm-token', 'npm_SYNTHETIC_TOKEN_'],
  ['aws-secret', 'awsSecret=SYNTH_AWS_SECRET_'],
  ['azure-secret', 'client_secret=SYNTH_AZURE_SECRET_'],
  ['anthropic-key', 'ANTHROPIC_API_KEY=sk-ant-SYNTHETIC_'],
  ['openai-key', 'OPENAI_API_KEY=sk-proj-SYNTHETIC_'],
];
const blockFamilies = [
  ['password', 'password=synthetic-block-'],
  ['private-key', '-----BEGIN PRIVATE KEY----- SYNTHETIC_BLOCK_'],
];
const preserveFamilies = [
  ['aws-access-key-id', 'AKIA_SYNTHETIC_IDENTIFIER_'],
  ['lookalike-hash', '0123456789abcdef0123456789abcdef'],
  ['placeholder', '<REDACTED_SYNTHETIC_PLACEHOLDER>'],
  ['clean-text', 'no credential here; synthetic clean control'],
  ['near-miss', 'token-like prose without an assignment'],
];

function finding(text, token, type = 'credential') {
  const start = text.indexOf(token);
  if (start < 0) throw new Error(`token missing: ${token}`);
  return [{ start, end: start + token.length, type }];
}

function makeCase(language, action, family, ordinal, token, type = 'credential') {
  const id = `${language}-${action}-${family}-${String(ordinal).padStart(2, '0')}`;
  const text = `${prefixes[language]} ${id}: ${token}${language === 'mixed' ? ' — ตรวจสอบด้วยข้อมูลสังเคราะห์' : ''}`;
  return {
    id,
    language,
    family,
    expectedAction: action,
    text,
    findings: action === 'preserve' ? [] : finding(text, token, type),
  };
}

export function buildCorpus() {
  const cases = [];
  for (const language of languages) {
    for (const [family, prefix] of redactFamilies) {
      for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
        const token = `${prefix}${language.toUpperCase()}_${String(ordinal).padStart(2, '0')}`;
        cases.push(makeCase(language, 'redact', family, ordinal, token));
      }
    }
    for (const [family, prefix] of blockFamilies) {
      for (let ordinal = 1; ordinal <= 5; ordinal += 1) {
        const token = `${prefix}${language.toUpperCase()}_${String(ordinal).padStart(2, '0')}`;
        cases.push(makeCase(language, 'block', family, ordinal, token, family === 'private-key' ? 'private-key' : 'password'));
      }
    }
    for (const [family, token] of preserveFamilies) {
      for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
        cases.push(makeCase(language, 'preserve', family, ordinal, `${token}_${language.toUpperCase()}_${String(ordinal).padStart(2, '0')}`, 'near-miss'));
      }
    }
  }
  return {
    version: corpusVersion,
    fixtureOnly: true,
    frozen: true,
    notes: 'Synthetic held-out labels are fixed before any comparison run; no live credentials or external data.',
    cases,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const output = process.argv[2] ?? join(dirname(new URL(import.meta.url).pathname), 'fixtures.json');
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(buildCorpus(), null, 2)}\n`, { flag: 'w' });
  console.log(`wrote ${output}`);
}
