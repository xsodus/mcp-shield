import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = await mkdtemp(join(tmpdir(), 'shield-stdio-matrix-'));
const generic = id => ({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });

function run(scenario, requests) {
  return spawnSync(process.execPath, [
    '--import', './tests/fixtures/install-detector.mjs',
    'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/stdio-matrix-server.mjs', scenario,
  ], {
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
    input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
    encoding: 'utf8', timeout: 5000,
  });
}

async function converse(scenario, requests) {
  const child = spawn(process.execPath, [
    '--import', './tests/fixtures/install-detector.mjs',
    'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/stdio-matrix-server.mjs', scenario,
  ], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const next = async () => {
    const result = await Promise.race([
      lines.next(), new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out: ${stderr}`)), 1500)),
    ]);
    assert.equal(result.done, false, `stdout closed early: ${stderr}`);
    return JSON.parse(result.value);
  };
  try {
    const responses = [];
    for (const message of requests) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      responses.push(await next());
    }
    child.stdin.end();
    await Promise.race([
      new Promise(resolve => child.once('close', resolve)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Wrapper did not close')), 1500)),
    ]);
    return { status: child.exitCode, stderr, responses };
  } finally {
    child.kill('SIGKILL');
  }
}

const request = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const discovery = request(1, 'tools/list');
const call = request(2, 'tools/call', { name: 'fixture', arguments: {} });
try {
  const initialized = run('safe', [request(1, 'initialize')]);
  assert.equal(initialized.status, 0, initialized.stderr);
  assert.equal(initialized.stderr, '');
  assert.deepEqual(JSON.parse(initialized.stdout), {
    jsonrpc: '2.0', id: 1, result: {
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1' },
    },
  });

  const listed = run('safe', [discovery]);
  assert.equal(listed.status, 0, listed.stderr);
  const listMessage = JSON.parse(listed.stdout);
  assert.equal(listMessage.result.tools[0].description, 'Mali Example [REDACTED]');
  assert.deepEqual(listMessage.result.tools[0].outputSchema, {
    type: 'object', additionalProperties: false,
    properties: { record: { type: 'object', additionalProperties: false, properties: { note: { type: 'string' } }, required: ['note'] } },
    required: ['record'],
  });

  const textResult = run('safe', [call]);
  assert.equal(textResult.status, 0, textResult.stderr);
  assert.deepEqual(JSON.parse(textResult.stdout), {
    jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'Mali Example [REDACTED]' }] },
  });

  const structured = await converse('structured-result', [discovery, call]);
  assert.equal(structured.status, 0, structured.stderr);
  assert.equal(structured.responses[0].result.tools[0].description, 'Mali Example [REDACTED]');
  assert.deepEqual(structured.responses[1], {
    jsonrpc: '2.0', id: 2, result: {
      content: [{ type: 'text', text: 'synthetic text' }], structuredContent: { record: { note: 'Mali [REDACTED]' } },
    },
  });

  const toolError = await converse('tool-error', [discovery, call]);
  assert.equal(toolError.status, 0, toolError.stderr);
  assert.deepEqual(toolError.responses[1], {
    jsonrpc: '2.0', id: 2,
    result: { content: [{ type: 'text', text: 'Mali Example says [REDACTED] failed.' }], isError: true },
  });

  for (const scenario of ['structured-error', 'empty-tool-error', 'jsonrpc-error', 'binary', 'metadata', 'unknown-method']) {
    const method = scenario === 'unknown-method' ? 'completion/complete' : 'tools/call';
    const failed = run(scenario, [request(7, method, { name: 'fixture', arguments: {} })]);
    assert.equal(failed.status, 0, `${scenario}: ${failed.stderr}`);
    assert.equal(failed.stderr, '');
    assert.deepEqual(JSON.parse(failed.stdout), generic(7), scenario);
  }

  for (const scenario of ['notification', 'server-request']) {
    const failed = run(scenario, [call]);
    assert.equal(failed.status, 1, scenario);
    assert.equal(failed.stdout, '', scenario);
    assert.equal(failed.stderr, 'MCP Shield could not safely process the connection.\n', scenario);
  }

  process.stdout.write('PASS: built wrapper matched the P02 STDIO behavior matrix with synthetic frames.\n');
} finally {
  await rm(state, { recursive: true, force: true });
}
