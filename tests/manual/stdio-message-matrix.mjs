import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = await mkdtemp(join(tmpdir(), 'shield-stdio-matrix-'));
const generic = id => ({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
const request = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params });
const discovery = request(1, 'tools/list');
const call = request(2, 'tools/call', { name: 'fixture', arguments: {} });

function bounded(promise, milliseconds, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function run(scenario, requests, { disconnect = false } = {}) {
  const child = spawn(process.execPath, [
    '--import', './tests/fixtures/install-detector.mjs',
    'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/stdio-matrix-server.mjs', scenario,
  ], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
  const processState = { spawned: false, exit: undefined, error: undefined, closed: false };
  const spawnPromise = new Promise((resolve, reject) => {
    child.once('spawn', () => { processState.spawned = true; resolve(); });
    child.once('error', error => { processState.error = error; reject(error); });
  });
  const closePromise = new Promise(resolve => child.once('close', (code, signal) => {
    processState.closed = true;
    resolve({ code, signal });
  }));
  child.once('exit', (code, signal) => { processState.exit = { code, signal }; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stdoutLines = 0;
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const nextFrame = async label => {
    const frame = await bounded(lines.next(), 1500, `${scenario} ${label}`);
    assert.equal(frame.done, false, `${scenario}: stdout closed before ${label}; stderr=${stderr}`);
    stdoutLines++;
    return JSON.parse(frame.value);
  };
  let cleanupError;
  let primaryError;
  let result;
  try {
    await bounded(spawnPromise, 1500, `${scenario} spawn`);
    assert.equal(processState.spawned, true);
    const responses = [];
    for (const message of requests) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      if (!disconnect) responses.push(await nextFrame(`response ${message.id}`));
    }
    child.stdin.end();
    const closed = await bounded(closePromise, 2000, `${scenario} child close`);
    assert.equal(processState.closed, true);
    assert.ok(processState.exit || processState.error, `${scenario}: neither exit nor startup error was observed`);
    const extra = await bounded(lines.next(), 200, `${scenario} shutdown stdout check`);
    assert.equal(extra.done, true, `${scenario}: extra stdout during shutdown: ${extra.value}`);
    if (!disconnect) {
      assert.equal(closed.code, 0, `${scenario}: stderr=${stderr}`);
      assert.equal(stderr, '', scenario);
    }
    result = { responses, stdoutLines, stderr, closed, processState };
  } catch (error) {
    primaryError = error;
  } finally {
    if (!processState.closed) {
      child.stdin.destroy();
      child.kill('SIGTERM');
      try {
        await bounded(closePromise, 400, `${scenario} SIGTERM close`);
      } catch {
        child.kill('SIGKILL');
        try { await bounded(closePromise, 1000, `${scenario} SIGKILL close`); }
        catch (error) { cleanupError = error; }
      }
    }
    if (cleanupError && !primaryError) primaryError = cleanupError;
  }
  if (primaryError) throw primaryError;
  return result;
}

function genericResponse(runResult, id, scenario) {
  assert.equal(runResult.closed.code, 0, `${scenario}: stderr=${runResult.stderr}`);
  assert.equal(runResult.stderr, '', scenario);
  assert.deepEqual(runResult.responses.at(-1), generic(id), scenario);
}

try {
  const initialized = await run('safe', [request(1, 'initialize')]);
  assert.deepEqual(initialized.responses[0], {
    jsonrpc: '2.0', id: 1, result: {
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1' },
    },
  });

  for (const scenario of ['handshake-capability', 'handshake-serverinfo']) {
    const result = await run(scenario, [request(7, 'initialize')]);
    genericResponse(result, 7, scenario);
  }
  const unsafeHandshake = await run('handshake-unsafe-serverinfo', [request(7, 'initialize')]);
  assert.deepEqual(unsafeHandshake.responses[0].result.serverInfo.name, 'SYNTHETIC_SECRET');

  const listed = await run('safe', [discovery]);
  assert.equal(listed.responses[0].result.tools[0].description, 'Mali Example SYNTHETIC_SECRET');
  assert.deepEqual(listed.responses[0].result.tools[0].outputSchema, {
    type: 'object', additionalProperties: false,
    properties: { record: { type: 'object', additionalProperties: false, properties: { note: { type: 'string' } }, required: ['note'] } },
    required: ['record'],
  });

  for (const scenario of ['duplicate-tools', 'unsafe-schema-key']) {
    const result = await run(scenario, [discovery]);
    genericResponse(result, 1, scenario);
  }
  const unsafeName = await run('unsafe-tool-name', [discovery]);
  assert.equal(unsafeName.responses[0].result.tools[0].name, 'SYNTHETIC_SECRET');

  const textResult = await run('safe', [call]);
  assert.deepEqual(textResult.responses[0], {
    jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'Mali Example SYNTHETIC_SECRET' }] },
  });

  const structured = await run('structured-result', [discovery, call]);
  assert.equal(structured.responses[0].result.tools[0].description, 'Mali Example SYNTHETIC_SECRET');
  assert.deepEqual(structured.responses[1], {
    jsonrpc: '2.0', id: 2, result: {
      content: [{ type: 'text', text: 'synthetic text' }], structuredContent: { record: { note: 'Mali SYNTHETIC_SECRET' } },
    },
  });

  for (const scenario of ['structured-missing', 'structured-wrong', 'structured-extra']) {
    const result = await run(scenario, [discovery, call]);
    genericResponse(result, 2, scenario);
  }

  const toolError = await run('tool-error', [discovery, call]);
  assert.deepEqual(toolError.responses[1], {
    jsonrpc: '2.0', id: 2,
    result: { content: [{ type: 'text', text: 'Mali Example says SYNTHETIC_SECRET failed.' }], isError: true },
  });

  for (const scenario of ['structured-error', 'empty-tool-error', 'jsonrpc-error', 'binary', 'resource', 'metadata', 'unknown-method']) {
    const method = scenario === 'unknown-method' ? 'completion/complete' : 'tools/call';
    const result = await run(scenario, [request(7, method, { name: 'fixture', arguments: {} })]);
    genericResponse(result, 7, scenario);
  }

  for (const scenario of ['notification', 'server-request']) {
    const result = await run(scenario, [call], { disconnect: true });
    assert.equal(result.closed.code, 1, scenario);
    assert.equal(result.stdoutLines, 0, scenario);
    assert.equal(result.stderr, 'MCP Shield could not safely process the connection.\n', scenario);
  }

  process.stdout.write('PASS: built wrapper matched the P02 STDIO behavior matrix with synthetic frames.\n');
} finally {
  await rm(state, { recursive: true, force: true });
}
