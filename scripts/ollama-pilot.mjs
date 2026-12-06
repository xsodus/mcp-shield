#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { checkOllamaReadiness, isValidOllamaDigest, isValidOllamaModelSelector } from '../dist/inference/ollama-readiness.js';

const ENDPOINT = 'http://127.0.0.1:11434';
const MAX_RUNTIME_MS = 20_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MODEL = process.argv[2];
const DIGEST = process.argv[3];
const ASSURANCE = process.argv[4];

const usage = 'Usage: npm run pilot:ollama -- <canonical-model-name> <64-hex-digest-or-sha256:digest> --local-only';
if (process.argv.includes('--help') || process.argv.length === 2) { console.log(usage); process.exit(0); }
if (process.argv.length !== 5 || !isValidOllamaModelSelector(MODEL ?? '') || !isValidOllamaDigest(DIGEST ?? '') || ASSURANCE !== '--local-only') { console.error(usage); process.exit(2); }

const fixedCases = [
  { id: 'english-known', scenario: 'known' },
  { id: 'thai-unknown', scenario: 'unknown-thai' },
  { id: 'mixed-benign', scenario: 'benign-mixed' },
  { id: 'english-near-miss', scenario: 'near-miss' },
];
const safeReason = (reason) => /^[a-z-]+$/.test(reason) ? reason : 'probe-failed';
const startedAt = performance.now();
let readiness;
try { readiness = await checkOllamaReadiness({ model: MODEL, expectedDigest: DIGEST, localOnlyAssurance: true, timeoutMs: 1500 }); }
catch { readiness = { ok: false, reason: 'probe-failed' }; }
if (!readiness.ok) {
  console.log(JSON.stringify({ status: 'UNAVAILABLE', reason: safeReason(readiness.reason), endpoint: ENDPOINT, cases: fixedCases.map(({ id }) => ({ id, status: 'not-run' })), metrics: null }));
  process.exit(0);
}

const upstream = `import { createInterface } from 'node:readline';
const text = { known: 'Synthetic English npm access token: npm_SYNTHETICTOKEN1234567890', 'unknown-thai': 'ทีมทดสอบ opaque model-only marker', 'benign-mixed': 'ทีมขาย met Alice at the Bangkok office. 🐘', 'near-miss': 'hash-like placeholder 0123456789abcdef0123456789abcdef' };
for await (const line of createInterface({ input: process.stdin })) { let request; try { request = JSON.parse(line); } catch { process.exitCode = 1; break; }
  let result = request.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'pilot-synthetic', version: '1.0.0' } } : request.method === 'tools/call' ? { content: [{ type: 'text', text: text[request.params?.arguments?.scenario] ?? text.benign-mixed }] } : { tools: [{ name: 'fixture', inputSchema: { type: 'object', properties: { scenario: { type: 'string' } } } }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
}`;

async function runMode(mode) {
  const state = await mkdtemp(join(tmpdir(), 'mcp-shield-pilot-state-'));
  const env = { ...process.env, MCP_SHIELD_STATE_DIR: state };
  const cli = join(process.cwd(), 'dist/cli/index.js');
  const setArgs = mode === 'rules-only' ? ['policy', 'use', 'rules-only'] : ['policy', 'use', 'rules+ollama', '--model', MODEL, '--digest', DIGEST, '--local-only'];
  const set = await new Promise((resolve) => { const child = spawn(process.execPath, [cli, ...setArgs], { env, stdio: ['ignore', 'ignore', 'ignore'] }); child.on('close', (code) => resolve({ code })); });
  if (set.code !== 0) { await rm(state, { recursive: true, force: true }); return { mode, status: 'UNAVAILABLE', reason: 'policy-activation-failed', cases: fixedCases.map(({ id }) => ({ id, status: 'not-run' })), timings: null }; }
  const child = spawn(process.execPath, [cli, 'wrap', process.execPath, '-e', upstream], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = ''; let bytes = 0; const responses = [];
  child.stdout.on('data', (chunk) => { bytes += chunk.length; if (bytes <= MAX_OUTPUT_BYTES) buffer += chunk.toString(); else child.kill('SIGTERM'); });
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  const deadline = setTimeout(() => child.kill('SIGTERM'), MAX_RUNTIME_MS);
  const send = (request) => child.stdin.write(`${JSON.stringify(request)}\n`);
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pilot', version: '1' } } });
  fixedCases.forEach((fixture, index) => send({ jsonrpc: '2.0', id: index + 2, method: 'tools/call', params: { name: 'fixture', arguments: { scenario: fixture.scenario } } }));
  child.stdin.end();
  const started = performance.now(); const result = await closed; clearTimeout(deadline);
  for (const line of buffer.split('\n').filter(Boolean)) { try { const parsed = JSON.parse(line); if (parsed.id >= 2) responses.push(parsed); } catch { /* fixed safe error */ } }
  const cases = fixedCases.map((fixture, index) => { const response = responses.find((item) => item.id === index + 2); const text = response?.result?.content?.find((item) => typeof item.text === 'string')?.text; return { id: fixture.id, status: response ? 'observed' : 'missing', rawReleased: typeof text === 'string' && /npm_SYNTHETICTOKEN1234567890/.test(text) }; });
  await rm(state, { recursive: true, force: true });
  return { mode, status: result.code === 0 ? 'COMPLETE' : 'UNAVAILABLE', reason: result.code === 0 ? undefined : 'wrapper-failed', cases, timings: { wrapperWallMs: Number((performance.now() - started).toFixed(3)), scope: 'wrapper process wall time; not model cold-start time' }, daemon: { cpu: 'not measured', ram: 'not measured' }, quality: { status: 'not-computed', reason: 'bounded pilot is not a qualification sample' } };
}

const modes = [];
for (const mode of ['rules-only', 'rules+ollama']) modes.push(await runMode(mode));
console.log(JSON.stringify({ status: 'COMPLETE', endpoint: ENDPOINT, model: MODEL, digest: DIGEST, localOnlyAssurance: true, elapsedMs: Number((performance.now() - startedAt).toFixed(3)), corpus: fixedCases.map(({ id }) => id), modes }));
