import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = await mkdtemp(join(tmpdir(), 'shield-cancel-state-'));
const marker = join(state, 'cancel-forwarded');
async function waitForFile(path, label) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try { await access(path); return; }
    catch {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
}

function observeClose(child) {
  const closed = new Promise(resolve => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return async () => Promise.race([closed, new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Wrapper did not shut down')), 2000);
    closed.finally(() => clearTimeout(timer));
  })]);
}

const child = spawn(process.execPath, [
  '--import', './tests/fixtures/install-detector.mjs', 'dist/cli/index.js', 'wrap', process.execPath,
  'tests/fixtures/cancellation-server.mjs', marker, 'cancel-first',
], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
const waitForChildClose = observeClose(child);
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let stderr = '';
child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
const next = async label => {
  const result = await Promise.race([
    lines.next(), new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 1500)),
  ]);
  assert.equal(result.done, false, `stdout closed before ${label}; stderr=${stderr}`);
  return JSON.parse(result.value);
};
try {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'delayed' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'unrelated' } })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 101, reason: 'synthetic test' } })}\n`);
  const unrelated = await next('unrelated response');
  assert.deepEqual(unrelated, { jsonrpc: '2.0', id: 202, result: { content: [{ type: 'text', text: 'Mali Example unrelated success' }] } });
  await waitForFile(`${marker}.response-written`, 'upstream late response write');
  assert.equal(await readFile(marker, 'utf8'), '101', 'matching cancellation was not forwarded upstream');
  child.stdin.end();
  assert.deepEqual(await waitForChildClose(), { code: 0, signal: null });
  assert.equal((await lines.next()).done, true, 'unexpected output after the unrelated response');
  assert.equal(stderr, '');
} finally {
  if (child.exitCode === null) child.kill('SIGKILL');
  await rm(state, { recursive: true, force: true });
}

const raceState = await mkdtemp(join(tmpdir(), 'shield-cancel-race-'));
const raceCancel = join(raceState, 'cancel-forwarded');
const releaseEntered = join(raceState, 'release-entered');
const releaseGate = join(raceState, 'release-gate');
const race = spawn(process.execPath, [
  '--import', './tests/fixtures/install-detector.mjs', 'tests/fixtures/gated-cancellation-wrapper.mjs',
  raceState, raceCancel, releaseEntered, releaseGate, 'race',
], { stdio: ['pipe', 'pipe', 'pipe'] });
const waitForRaceClose = observeClose(race);
const raceLines = createInterface({ input: race.stdout })[Symbol.asyncIterator]();
let raceStderr = '';
race.stderr.setEncoding('utf8').on('data', chunk => { raceStderr += chunk; });
try {
  race.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'delayed' } })}\n`);
  race.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'unrelated' } })}\n`);
  await waitForFile(releaseEntered, 'response release barrier');
  race.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 101 } })}\n`);
  await waitForFile(raceCancel, 'barrier-race cancellation forwarding');
  await writeFile(releaseGate, 'release');
  const result = await Promise.race([
    raceLines.next(), new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for unrelated race response')), 1500)),
  ]);
  assert.equal(result.done, false);
  assert.deepEqual(JSON.parse(result.value), { jsonrpc: '2.0', id: 202, result: { content: [{ type: 'text', text: 'Mali Example unrelated success' }] } });
  await waitForFile(`${raceCancel}.response-written`, 'barrier-race late response write');
  race.stdin.end();
  assert.deepEqual(await waitForRaceClose(), { code: 0, signal: null });
  assert.equal((await raceLines.next()).done, true, 'cancelled response escaped during release race');
  assert.equal(raceStderr, '');
} finally {
  if (race.exitCode === null) race.kill('SIGKILL');
  await rm(raceState, { recursive: true, force: true });
}

const malformedState = await mkdtemp(join(tmpdir(), 'shield-cancel-malformed-'));
const malformedMarker = join(malformedState, 'cancel-forwarded');
const malformed = spawn(process.execPath, [
  'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/cancellation-server.mjs', malformedMarker, 'server-request',
], { env: { ...process.env, MCP_SHIELD_STATE_DIR: malformedState }, stdio: ['pipe', 'pipe', 'pipe'] });
const waitForMalformedClose = observeClose(malformed);
let malformedStdout = '';
let malformedStderr = '';
malformed.stdout.setEncoding('utf8').on('data', chunk => { malformedStdout += chunk; });
malformed.stderr.setEncoding('utf8').on('data', chunk => { malformedStderr += chunk; });
try {
  malformed.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'delayed' } })}\n`);
  malformed.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'unrelated' } })}\n`);
  malformed.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 101 } })}\n`);
  await waitForFile(malformedMarker, 'malformed-frame cancellation forwarding');
  const exit = await waitForMalformedClose();
  assert.notEqual(exit.code, 0, 'server-initiated request on cancelled ID was silently accepted');
  assert.equal(malformedStdout, '', 'server-initiated request on cancelled ID reached the client');
  assert.equal(malformedStderr.includes('sampling'), false, 'upstream request details leaked to stderr');
} finally {
  if (malformed.exitCode === null) malformed.kill('SIGKILL');
  await rm(malformedState, { recursive: true, force: true });
}

process.stdout.write('PASS: built CLI suppressed the late cancelled payload; deterministic release-race and malformed correlated upstream-frame checks passed.\n');
