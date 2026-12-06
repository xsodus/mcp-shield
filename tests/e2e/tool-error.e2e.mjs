import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function runScenario(scenario) {
  const state = await mkdtemp(join(tmpdir(), 'shield-tool-error-'));
  const child = spawn(process.execPath, [
    '--import', './tests/fixtures/install-detector.mjs',
    'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs', '--structured',
  ], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const next = async (label) => {
    const result = await Promise.race([
      lines.next(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 1500)),
    ]);
    assert.equal(result.done, false, `stdout closed before ${label}; stderr=${stderr}`);
    return JSON.parse(result.value);
  };
  const request = (id, method, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  try {
    request(1, 'tools/list');
    const listed = await next('tools/list response');
    assert.equal(listed.id, 1);
    request(2, 'tools/call', { name: 'fixture', arguments: { scenario } });
    return await next('tools/call response');
  } finally {
    child.stdin.end();
    await Promise.race([
      new Promise(resolve => child.once('close', resolve)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Child failed to exit')), 1500)),
    ]).catch(() => child.kill('SIGKILL'));
    await rm(state, { recursive: true, force: true });
  }
}

const ok = await runScenario('tool-error');
assert.deepEqual(ok, { jsonrpc: '2.0', id: 2, result: {
  content: [{ type: 'text', text: 'Mali Example reports SYNTHETIC_SECRET was rejected.' }], isError: true,
} });
const blocked = await runScenario('structured-error');
assert.deepEqual(blocked, { jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
