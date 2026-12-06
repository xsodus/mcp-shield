import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = await mkdtemp(join(tmpdir(), 'shield-cancel-state-'));
const marker = join(state, 'cancel-forwarded');
const child = spawn(process.execPath, [
  '--import', './tests/fixtures/install-detector.mjs', 'dist/cli/index.js', 'wrap', process.execPath,
  'tests/fixtures/cancellation-server.mjs', marker,
], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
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
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(await readFile(marker, 'utf8'), '101', 'matching cancellation was not forwarded upstream');
  child.stdin.end();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Wrapper did not shut down')), 1500);
    child.once('close', () => { clearTimeout(timer); resolve(); });
  });
  assert.equal((await lines.next()).done, true, 'unexpected output after the unrelated response');
  assert.equal(stderr, '');
  process.stdout.write('PASS: built wrapper forwarded matching cancellation, discarded its late protected payload, and completed an unrelated request.\n');
} finally {
  if (child.exitCode === null) child.kill('SIGKILL');
  await rm(state, { recursive: true, force: true });
}
