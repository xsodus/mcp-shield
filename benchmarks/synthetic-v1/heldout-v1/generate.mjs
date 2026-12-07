import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const corpusVersion = 'heldout-v1';
export const languages = ['en', 'th', 'mixed'];

const contexts = {
  en: [
    'The release note mentions', 'A local config review records', 'The test summary contains',
    'A support handoff quotes', 'The migration checklist includes', 'A build note preserves',
    'The operator example shows', 'A typed settings sample has', 'The review comment says',
    'A deployment note includes',
  ],
  th: [
    'บันทึกการทดสอบระบุ', 'สรุปการตรวจสอบมี', 'ตัวอย่างการตั้งค่าระบุ',
    'บันทึกการส่งมอบอ้างถึง', 'รายการย้ายระบบมี', 'โน้ตการสร้างระบุ',
    'ตัวอย่างสำหรับผู้ปฏิบัติงานมี', 'ข้อมูลการตั้งค่าที่ตรวจสอบแล้วมี', 'ความคิดเห็นในการทบทวนระบุ',
    'บันทึกการปรับใช้มี',
  ],
  mixed: [
    'The release note / บันทึกระบุ', 'A local config review / การตรวจสอบมี',
    'The test summary / สรุปการทดสอบมี', 'A support handoff / การส่งมอบอ้างถึง',
    'The migration checklist / รายการย้ายระบบมี', 'A build note / โน้ตการสร้างระบุ',
    'The operator example / ตัวอย่างมี', 'A typed settings sample / ตัวอย่างการตั้งค่ามี',
    'The review comment / ความคิดเห็นระบุ', 'A deployment note / บันทึกการปรับใช้มี',
  ],
};

const variants = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO'];

const redactFamilies = [
  ['npm-token', 'npm_SYNTHETIC_TOKEN_'],
  ['aws-secret', 'SYNTH_AWS_SECRET_'],
  ['azure-secret', 'SYNTH_AZURE_SECRET_'],
  ['anthropic-key', 'sk-ant-SYNTHETIC_'],
  ['openai-key', 'sk-proj-SYNTHETIC_'],
];
const blockFamilies = [
  ['credential-password', 'synthetic-value-'],
  ['private-key-material', '-----BEGIN PRIVATE KEY----- SYNTHETIC_VALUE_'],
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
  return [{ start, end: start + token.length, text: token, type }];
}

function makeCase(language, action, family, ordinal, value, type = 'credential') {
  const id = `${language}-${action}-${family}-${String(ordinal).padStart(2, '0')}`;
  const context = contexts[language][(ordinal - 1) % contexts[language].length];
  const assignment = action === 'preserve' && family === 'aws-access-key-id' ? 'access_key_id' :
    family === 'npm-token' ? 'token' : family === 'aws-secret' ? 'secret_value' :
      family === 'azure-secret' ? 'client_secret' : family === 'anthropic-key' ? 'api_key' :
        family === 'openai-key' ? 'api_key' : family === 'credential-password' ? 'password' : '';
  const text = `${context}${assignment ? ` ${assignment}=` : ' '}${value}${language === 'mixed' ? ' — données de contrôle' : ''}`;
  const span = action === 'preserve' ? [] : finding(text, value, type);
  return {
    id,
    language,
    family,
    expectedAction: action,
    text,
    findings: span,
  };
}

export function buildCorpus() {
  const cases = [];
  for (const language of languages) {
    for (const [family, prefix] of redactFamilies) {
      for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
        const value = `${prefix}${variants[(ordinal - 1) % variants.length]}_${language.toUpperCase()}`;
        cases.push(makeCase(language, 'redact', family, ordinal, value));
      }
    }
    for (const [family, prefix] of blockFamilies) {
      for (let ordinal = 1; ordinal <= 5; ordinal += 1) {
        const value = `${prefix}${variants[(ordinal - 1) % variants.length]}_${language.toUpperCase()}`;
        cases.push(makeCase(language, 'block', family, ordinal, value, family === 'private-key-material' ? 'private-key' : 'password'));
      }
    }
    for (const [family, token] of preserveFamilies) {
      for (let ordinal = 1; ordinal <= 3; ordinal += 1) {
        const value = `${token}${variants[(ordinal - 1) % variants.length]}_${language.toUpperCase()}`;
        cases.push(makeCase(language, 'preserve', family, ordinal, value, 'near-miss'));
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.argv[2] ?? fileURLToPath(new URL('./fixtures.json', import.meta.url));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(buildCorpus(), null, 2)}\n`, { flag: 'wx' });
  console.log(`wrote ${output}`);
}
