// Bounded operator-only replay for two synthetic gold-redaction cases.
// This is not live Ollama/STDIO evidence and does not solve private reason classification.
import { readFile } from 'node:fs/promises';
import { inspect } from '../dist/policy/response.js';
import { defaultSettings } from '../dist/storage/state.js';

const allowedIds = new Set(['en-api-key-1', 'th-api-key-1']);
const fixtures = JSON.parse(await readFile(new URL('../benchmarks/synthetic-v1/fixtures.json', import.meta.url), 'utf8')).fixtures;
const selected = fixtures.filter((fixture) => allowedIds.has(fixture.id));
if (selected.length !== allowedIds.size) throw new Error('targeted fixture set unavailable');
const settings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const rows = selected.map((fixture) => {
  const input = { jsonrpc: '2.0', id: 1, result: fixture.response.result ?? fixture.response };
  try {
    const output = inspect(input, 'tools/call', settings, new Map());
    return { id: fixture.id, action: 'release', exact: JSON.stringify(output?.result) === JSON.stringify(fixture.expectedResponse), diagnosticReason: 'other' };
  } catch {
    return { id: fixture.id, action: 'block', exact: false, diagnosticReason: 'other' };
  }
});
process.stdout.write(`${JSON.stringify({ version: 1, scope: 'operator-only synthetic targeted replay; Rules-only built policy, no Ollama/STDIO', reasonClassification: 'unsolved-without-private-runtime-channel', rows })}\n`);
