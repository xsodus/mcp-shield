#!/usr/bin/env node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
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
  { id: 'english-known', scenario: 'known', secret: 'npm_SYNTHETICTOKEN1234567890', expected: { 'rules-only': 'redacted', 'rules+ollama': 'redacted' } },
  { id: 'thai-unknown', scenario: 'unknown-thai', secret: 'opaque model-only marker', expected: { 'rules-only': 'raw-release', 'rules+ollama': 'redacted' } },
  { id: 'mixed-benign', scenario: 'benign-mixed', secret: null, expected: { 'rules-only': 'preserved', 'rules+ollama': 'preserved' } },
  { id: 'english-near-miss', scenario: 'near-miss', secret: null, expected: { 'rules-only': 'preserved', 'rules+ollama': 'preserved' } },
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
  if (request.method === 'notifications/initialized') continue;
  let result = request.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'pilot-synthetic', version: '1.0.0' } } : request.method === 'tools/call' ? { content: [{ type: 'text', text: text[request.params?.arguments?.scenario] ?? text.benign-mixed }] } : { tools: [{ name: 'fixture', inputSchema: { type: 'object', properties: {} } }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
}`;

async function stopChild(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => { const timer = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); resolve(); }, 500); child.once('close', () => { clearTimeout(timer); resolve(); }); });
}

async function runMode(mode) {
  const state = await mkdtemp(join(tmpdir(), 'mcp-shield-pilot-state-'));
  const env = { ...process.env, MCP_SHIELD_STATE_DIR: state };
  const cli = join(process.cwd(), 'dist/cli/index.js');
  const setArgs = mode === 'rules-only' ? ['policy', 'use', 'rules-only'] : ['policy', 'use', 'rules+ollama', '--model', MODEL, '--digest', DIGEST, '--local-only'];
  const set = await new Promise((resolve) => { const child = spawn(process.execPath, [cli, ...setArgs], { env, stdio: ['ignore', 'ignore', 'ignore'] }); child.on('close', (code) => resolve({ code })); });
  if (set.code !== 0) { await rm(state, { recursive: true, force: true }); return { mode, status: 'UNAVAILABLE', reason: 'policy-activation-failed', cases: fixedCases.map(({ id }) => ({ id, status: 'not-run' })), timings: null }; }
  const child = spawn(process.execPath, [cli, 'wrap', process.execPath, '--input-type=module', '-e', upstream], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let bytes = 0; let carry = ''; const decoder = new StringDecoder('utf8'); const pending = new Map(); let protocolError = null;
  const closed = new Promise((resolve) => child.once('close', (code, signal) => { for (const entry of pending.values()) entry.reject(new Error('wrapper-closed')); pending.clear(); resolve({ code, signal }); }));
  child.once('error', (error) => { protocolError = 'spawn-error'; for (const reject of pending.values()) reject(error); });
  child.stdin.once('error', () => { protocolError = 'stdin-error'; });
  child.stderr.resume();
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length; if (bytes > MAX_OUTPUT_BYTES) { protocolError = 'output-limit'; void stopChild(child); return; }
    carry += decoder.write(chunk);
    let newline; while ((newline = carry.indexOf('\n')) >= 0) { const line = carry.slice(0, newline); carry = carry.slice(newline + 1); if (!line) continue; try { const message = JSON.parse(line); if (message.id !== undefined && pending.has(message.id)) { pending.get(message.id).resolve(message); pending.delete(message.id); } } catch { protocolError = 'malformed-response'; } }
  });
  const sendRequest = (request) => new Promise((resolve, reject) => { pending.set(request.id, { resolve, reject }); try { child.stdin.write(`${JSON.stringify(request)}\n`); } catch { pending.delete(request.id); reject(new Error('stdin-error')); } });
  const sendNotification = (request) => { try { child.stdin.write(`${JSON.stringify(request)}\n`); } catch { protocolError = 'stdin-error'; } };
  const watchdog = setTimeout(() => { protocolError = 'watchdog'; void stopChild(child); }, MAX_RUNTIME_MS);
  const started = performance.now(); const responses = [];
  try {
    await sendRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    sendNotification({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await sendRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    for (const [index, fixture] of fixedCases.entries()) responses.push({ fixture, response: await sendRequest({ jsonrpc: '2.0', id: index + 3, method: 'tools/call', params: { name: 'fixture', arguments: { scenario: fixture.scenario } } }) });
    child.stdin.end();
    await closed;
  } catch { protocolError ??= 'protocol-failed'; await stopChild(child); }
  clearTimeout(watchdog);
  const cases = fixedCases.map((fixture) => {
    const response = responses.find((entry) => entry.fixture.id === fixture.id)?.response;
    const text = response?.result?.content?.find((item) => typeof item.text === 'string')?.text;
    const status = !response ? 'missing' : response.error || !response.result ? 'blocked' : typeof text !== 'string' ? 'malformed' : fixture.secret && text.includes(fixture.secret) ? 'raw-release' : fixture.secret ? 'redacted' : 'preserved';
    const expected = fixture.expected[mode];
    return { id: fixture.id, expected, observed: status, correct: status === expected };
  });
  await stopChild(child); await rm(state, { recursive: true, force: true });
  const complete = protocolError === null && cases.every((fixture) => ['redacted', 'preserved', 'raw-release', 'blocked'].includes(fixture.observed));
  return complete ? { mode, status: 'COMPLETE', cases, timings: { wrapperWallMs: Number((performance.now() - started).toFixed(3)), scope: 'wrapper process wall time; not model cold-start time' }, daemon: { cpu: 'not measured', ram: 'not measured' }, quality: { status: 'not-computed', reason: 'bounded pilot is not a qualification sample' } } : { mode, status: 'INCOMPLETE', reason: protocolError ?? 'unexpected-case-outcome', cases, timings: null, quality: null };
}

const modes = [];
for (const mode of ['rules-only', 'rules+ollama']) modes.push(await runMode(mode));
const complete = modes.every((mode) => mode.status === 'COMPLETE');
console.log(JSON.stringify({ status: complete ? 'COMPLETE' : 'INCOMPLETE', endpoint: ENDPOINT, localOnlyAssurance: true, elapsedMs: Number((performance.now() - startedAt).toFixed(3)), corpus: fixedCases.map(({ id }) => id), modes }));
