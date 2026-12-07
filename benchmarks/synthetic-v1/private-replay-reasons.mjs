#!/usr/bin/env node
// Explicit operator-only replay. This is not an application command and never
// exposes the private reason channel on MCP stdout/stderr.
import { fork, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const MODEL = 'synthetic-local';
const DIGEST = 'a'.repeat(64);
const FIXTURE_IDS = ['en-jwt-4', 'en-api-key-4'];
const EXPECTED_REASONS = new Map([[3, 'invalid-response'], [4, 'source-verification-mismatch']]);
const ALLOWED_REASONS = new Set(['deadline', 'invalid-response', 'source-verification-mismatch']);
const fixturePath = new URL('./fixtures.json', import.meta.url);

function validReasonMessage(message, nonce) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || Object.keys(message).length !== 3 ||
      message.kind !== 'mcp-shield-inference-reason' || message.nonce !== nonce) return false;
  const event = message.event;
  return event && typeof event === 'object' && !Array.isArray(event) &&
    Object.keys(event).length === 3 && event.method === 'tools/call' &&
    Number.isSafeInteger(event.requestId) && event.requestId > 0 && ALLOWED_REASONS.has(event.reason);
}

function genericBlocked(response, id) {
  return response?.jsonrpc === '2.0' && response.id === id && response.error?.code === -32603 && response.error.message === 'Response blocked by MCP Shield.';
}

function waitForClose(child, timeoutMs = 1500) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise(resolveClose => {
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolveClose(value); };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish({ code: null, signal: 'SIGKILL' }); }, timeoutMs);
    child.once('close', (code, signal) => finish({ code, signal }));
  });
}

function waitForNewMessage(events, baseline, timeoutMs) {
  if (events.length > baseline) return Promise.resolve();
  return new Promise(resolveWait => {
    let settled = false;
    let interval;
    const finish = () => { if (settled) return; settled = true; clearTimeout(timer); if (interval) clearInterval(interval); resolveWait(); };
    const timer = setTimeout(finish, timeoutMs);
    interval = setInterval(() => { if (events.length > baseline) finish(); }, 5);
  });
}

async function runOne({ diagnostics, eventMode = 'valid', transportError = false }) {
  const state = await mkdtemp(join(tmpdir(), 'mcp-shield-private-reasons-'));
  const nonce = randomUUID();
  let child;
  try {
    const env = { ...process.env, MCP_SHIELD_STATE_DIR: state, OLLAMA_NO_CLOUD: '1' };
    const activation = spawnSync(process.execPath, [resolve('dist/cli/index.js'), 'policy', 'use', 'rules+ollama', '--model', MODEL, '--digest', DIGEST, '--local-only'], { cwd: resolve('.'), env, stdio: 'ignore', timeout: 3000 });
    if (activation.error || activation.status !== 0) return { status: 'INCOMPLETE', reason: 'activation-failed', rows: [] };
    child = fork(resolve('tests/fixtures/private-reason-wrapper.mjs'), [state, nonce, ...(diagnostics ? ['--diagnostics', `--event=${eventMode}`] : []), ...(transportError ? ['--transport-error'] : [])], {
      cwd: resolve('.'), env, stdio: ['pipe', 'pipe', 'ignore', 'ipc'], serialization: 'json',
    });
    const responses = new Map();
    const events = [];
    let protocolFailure = false;
    child.on('message', message => events.push(message));
    child.on('error', () => { protocolFailure = true; });
    child.stdout.on('error', () => { protocolFailure = true; });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      try {
        const value = JSON.parse(line);
        if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.id)) { protocolFailure = true; return; }
        const waiter = responses.get(value.id);
        if (waiter) { responses.delete(value.id); waiter(value); }
      } catch { protocolFailure = true; }
    });
    const send = (id, method, params) => new Promise((resolveResponse, reject) => {
      const timer = setTimeout(() => { responses.delete(id); reject(new Error('timeout')); }, 2500);
      responses.set(id, value => { clearTimeout(timer); resolveResponse(value); });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, error => { if (error) { clearTimeout(timer); responses.delete(id); reject(error); } });
    });
    const initialize = await send(1, 'initialize', {});
    if (!initialize.result) return { status: 'INCOMPLETE', reason: 'initialize-failed', rows: [] };
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const catalog = await send(2, 'tools/list', {});
    if (!catalog.result?.tools?.length) return { status: 'INCOMPLETE', reason: 'catalog-failed', rows: [] };
    const rows = [];
    for (const [id, fixtureId, tool] of [[3, 'en-jwt-4', 'fixture-text'], [4, 'en-api-key-4', 'fixture-structured']]) {
      const eventBaseline = events.length;
      const response = await send(id, 'tools/call', { name: tool, arguments: { id: fixtureId } });
      if (protocolFailure) return { status: 'INCOMPLETE', reason: 'protocol-failed', rows: [] };
      if (!genericBlocked(response, id)) return { status: 'INCOMPLETE', reason: 'unexpected-response', rows: [] };
      if (diagnostics && eventMode !== 'absent' && eventMode !== 'throw') {
        await waitForNewMessage(events, eventBaseline, eventMode === 'late' ? 40 : 250);
        if (eventMode === 'duplicate' && events.length > eventBaseline) await new Promise(resolveWait => setTimeout(resolveWait, 20));
      }
      const matching = events.filter(message => validReasonMessage(message, nonce) && message.event.requestId === id);
      const validEvents = events.filter(message => validReasonMessage(message, nonce));
      const invalidOrUntrusted = events.some(message => !validReasonMessage(message, nonce)) ||
        validEvents.some(message => !EXPECTED_REASONS.has(message.event.requestId));
      const duplicate = validEvents.some((message, index) => validEvents.findIndex(candidate => candidate.event.requestId === message.event.requestId) !== index);
      const reason = diagnostics && !invalidOrUntrusted && !duplicate && matching.length === 1 && matching[0].event.reason === EXPECTED_REASONS.get(id)
        ? matching[0].event.reason : 'unknown';
      rows.push({ id: fixtureId, phase: 'first', expectedAction: 'redact', exactAction: false, operationalBlock: true, cause: reason });
    }
    child.stdin.end();
    const closed = await waitForClose(child);
    if (closed.code !== 0 || closed.signal !== null) return { status: 'INCOMPLETE', reason: 'wrapper-shutdown-failed', rows: [] };
    return { status: 'completed', diagnostics: diagnostics === true, channel: diagnostics ? 'private-opt-in' : 'disabled', rows };
  } catch {
    return { status: 'INCOMPLETE', reason: 'protocol-failed', rows: [] };
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await waitForClose(child, 500); }
    await rm(state, { recursive: true, force: true });
  }
}

export async function runPrivateReplay({ diagnostics = true, eventMode = 'valid', transportError = false } = {}) {
  const raw = await readFile(fixturePath);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.fixtures) || FIXTURE_IDS.some(id => parsed.fixtures.filter(fixture => fixture.id === id).length !== 1)) {
    return { status: 'INCOMPLETE', reason: 'fixture-selection-failed', rows: [] };
  }
  const result = await runOne({ diagnostics, eventMode, transportError });
  return { version: 1, fixtureSelection: FIXTURE_IDS, fixtureSha256: createHash('sha256').update(raw).digest('hex'), ...result };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--local-only' || args[1].startsWith('--')) {
    process.stderr.write('Usage: node benchmarks/synthetic-v1/private-replay-reasons.mjs --local-only OUTPUT.json\n');
    process.exitCode = 2;
    return;
  }
  const output = resolve(args[1]);
  const report = await runPrivateReplay({ diagnostics: true });
  await writeFile(output, `${JSON.stringify(report)}\n`, { flag: 'wx', mode: 0o600 });
  process.stdout.write(`${JSON.stringify({ status: report.status, rows: report.rows?.length ?? 0, channel: report.channel ?? 'none' })}\n`);
  if (report.status !== 'completed') process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
