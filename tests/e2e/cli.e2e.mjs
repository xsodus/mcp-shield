import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../fixtures/detector.mjs';

let profile;
before(() => { profile = mkdtempSync(join(tmpdir(), 'mcp-shield-e2e-')); });
after(() => { rmSync(profile, { recursive: true, force: true }); });

function linuxProcessStartTime(pid) {
  if (process.platform !== 'linux') return undefined;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
    const startTime = fields[19];
    return /^\d+$/.test(startTime ?? '') ? startTime : undefined;
  } catch { return undefined; }
}

test('built CLI prints help in an isolated profile', () => {
  const result = spawnSync(process.execPath, ['dist/cli/index.js', '--help'], {
    encoding: 'utf8', env: { ...process.env, HOME: profile, XDG_CONFIG_HOME: profile },
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: mcp-shield/);
  assert.equal(result.stderr, '');
});

test('unknown CLI option fails', () => {
  const result = spawnSync(process.execPath, ['dist/cli/index.js', '--not-an-option'], {
    encoding: 'utf8', env: { ...process.env, HOME: profile, XDG_CONFIG_HOME: profile },
  });
  assert.notEqual(result.status, 0);
});

test('synthetic server accepts and returns a fixture response', () => {
  const response = execFileSync(process.execPath, ['tests/fixtures/server.mjs'], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n', encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(response), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'synthetic response' }] } });
});

test('fixture detector is deterministic', () => {
  assert.deepEqual(detect('SYNTHETIC_SECRET'), [{ type: 'token', text: 'SYNTHETIC_SECRET', start: 0, end: 16 }]);
  assert.deepEqual(detect('safe'), []);
});

test('wrapper refuses corrupt settings before starting the upstream server', () => {
  const state = join(profile, 'corrupt-state');
  const marker = join(profile, 'server-started');
  mkdirSync(state);
  writeFileSync(join(state, 'settings.json'), '{synthetic-canary');
  const result = spawnSync(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'started')`], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n', encoding: 'utf8',
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Invalid settings.json/);
  assert.doesNotMatch(result.stderr, /synthetic-canary/);
  assert.equal(existsSync(marker), false);
});

test('Rules-only preserves benign upstream content without a detector', () => {
  const result = spawnSync(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs'], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n', encoding: 'utf8',
    env: { ...process.env, MCP_SHIELD_STATE_DIR: join(profile, 'fresh-state') }, timeout: 5000,
  });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'synthetic response' }] } });
  assert.match(result.stdout, /synthetic response/);
  assert.equal(result.stderr, '');
});

test('Rules-only blocks a deterministic credential and never releases raw content', () => {
  const state = join(profile, 'rules-block');
  const upstream = "process.stdin.once('data', () => console.log(JSON.stringify({jsonrpc:'2.0',id:1,result:{content:[{type:'text',text:'password = fixture-only'}]}})))";
  const result = spawnSync(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, '-e', upstream], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n', encoding: 'utf8',
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000,
  });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
  assert.doesNotMatch(result.stdout, /fixture-only/);
});

test('Rules-only redacts a known signature across UTF-16 text and schema-bound fields', async () => {
  const state = join(profile, 'rules-signature');
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fixture', arguments: {} } },
  ].map((frame) => JSON.stringify(frame)).join('\n') + '\n';
  const child = spawn(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/rules-signature-server.mjs'], {
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const lines = [];
  const next = () => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => { done = true; reject(new Error('timed out waiting for synthetic redaction frame')); }, 5000);
    const check = () => {
      if (done) return;
      const newline = stdout.indexOf('\n');
      if (newline < 0) return setTimeout(check, 5);
      const line = stdout.slice(0, newline); stdout = stdout.slice(newline + 1); done = true; clearTimeout(timer); resolve(JSON.parse(line));
    };
    check();
  });
  child.stdin.write(input.split('\n')[0] + '\n'); lines.push(await next());
  child.stdin.write(input.split('\n')[1] + '\n'); lines.push(await next());
  child.stdin.write(input.split('\n')[2] + '\n'); lines.push(await next());
  child.stdin.end();
  const exit = await new Promise((resolve) => child.once('close', resolve));
  assert.equal(exit, 0);
  assert.equal(stderr, '');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines[2], {
    jsonrpc: '2.0', id: 3,
    result: { content: [{ type: 'text', text: '🐘 [REDACTED]' }], structuredContent: { note: 'prefix [REDACTED]' } },
  });
  assert.doesNotMatch(JSON.stringify(lines), /npm_SYNTHETICTOKEN1234567890/);
});

test('legacy Secrets Only state fails closed until explicit Rules-only migration', () => {
  const state = join(profile, 'legacy-secrets-only');
  mkdirSync(state);
  const legacy = { version: 1, mode: 'secrets-only', activeModel: 'retired-synthetic-model', limits: {
    contextTokens: 4096, targetTokens: 2048, overlapTokens: 256, outputReserveTokens: 1024,
    safetyReserveTokens: 512, maxActiveInference: 1, maxWaitingResponses: 8, idleTimeoutMs: 300000,
    chunkDeadlineMs: 10000, responseDeadlineMs: 60000, maxFrameBytes: 1048576, maxResponseTokens: 50000,
  } };
  writeFileSync(join(state, 'settings.json'), JSON.stringify(legacy));
  const result = spawnSync(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs'], {
    input: '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n', encoding: 'utf8',
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Invalid settings\.json/);
  const migrate = spawnSync(process.execPath, ['dist/cli/index.js', 'policy', 'use', 'rules-only'], {
    input: '', encoding: 'utf8', env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000,
  });
  assert.equal(migrate.status, 0);
  assert.equal(migrate.stderr, '');
  const migrated = JSON.parse(readFileSync(join(state, 'settings.json'), 'utf8'));
  assert.equal(migrated.mode, 'rules-only');
  assert.equal(migrated.activeModel, null);
  assert.equal(Object.hasOwn(migrated, 'originalConfirmed'), false);
});

test('wrapper stops if settings become corrupt before a response', async () => {
  const state = join(profile, 'changed-state');
  const ready = join(profile, 'response-ready');
  const release = join(profile, 'response-release');
  mkdirSync(state);
  const child = spawn(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/delayed-server.mjs', ready, release], {
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const exit = new Promise((resolve) => child.once('close', resolve));
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  try {
    const deadline = Date.now() + 5000;
    while (!existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(existsSync(ready), 'upstream did not receive the request');
    writeFileSync(join(state, 'settings.json'), '{synthetic-canary');
    writeFileSync(release, 'release');
    assert.equal(await exit, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /Invalid settings.json/);
    assert.doesNotMatch(stderr, /synthetic-canary/);
  } finally { child.kill(); }
});

test('wrapper terminates an upstream that ignores shutdown after a malformed frame', { skip: process.platform === 'win32', timeout: 7000 }, async () => {
  const testStartedAt = performance.now();
  const marker = join(profile, 'stubborn-pid');
  const child = spawn(process.execPath, ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/stubborn-server.mjs', marker], {
    env: { ...process.env, MCP_SHIELD_STATE_DIR: join(profile, 'stubborn-state') },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const exit = new Promise((resolve) => child.once('close', resolve));
  let serverPid;
  let fixtureStartTime;
  try {
    const deadline = Date.now() + 5000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(existsSync(marker), 'upstream did not start');
    const [pidText, observedStartTime] = readFileSync(marker, 'utf8').split('\n');
    serverPid = Number(pidText);
    fixtureStartTime = observedStartTime;
    child.stdin.write('{invalid synthetic-canary}\n');
    assert.equal(await exit, 1);
    assert.equal(stdout, '');
    assert.doesNotMatch(stderr, /synthetic-canary/);
    try {
      assert.throws(() => process.kill(serverPid, 0), { code: 'ESRCH' });
    } catch (error) {
      const currentStartTime = linuxProcessStartTime(serverPid);
      const identity = fixtureStartTime && fixtureStartTime !== 'unavailable' && currentStartTime
        ? currentStartTime === fixtureStartTime ? 'same fixture' : 'different PID identity'
        : 'unknown';
      if (error instanceof Error) error.message += ` (fixture cleanup identity: ${identity})`;
      throw error;
    }
    assert.ok(performance.now() - testStartedAt < 6_000, 'wrapper did not finish cleanup before the synthetic fixture watchdog');
  } finally {
    child.kill('SIGKILL');
  }
});

test('compiled wrapper routes the same tool result under both policies', async () => {
  const { defaultSettings } = await import('../../dist/storage/state.js');
  const state = join(profile, 'mode-routing');
  mkdirSync(state);
  const options = {
    input: '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"fixture"}}\n',
    encoding: 'utf8', env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000,
  };
  const wrap = ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs'];
  const call = (args) => {
    const run = spawnSync(process.execPath, args, options);
    assert.equal(run.status, 0);
    assert.equal(run.stderr, '');
    return JSON.parse(run.stdout);
  };
  const expected = (text) => ({ jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text }] } });
  assert.deepEqual(call(['--import', './tests/fixtures/install-detector.mjs', ...wrap]), expected('Mali Example ส่ง SYNTHETIC_SECRET แล้ว'));
  assert.deepEqual(call(wrap), expected('Mali Example ส่ง SYNTHETIC_SECRET แล้ว'));
  const transition = spawnSync(process.execPath, ['dist/cli/index.js', 'policy', 'use', 'original'], options);
  assert.equal(transition.status, 1);
  assert.equal(existsSync(join(state, 'settings.json')), false);
  writeFileSync(join(state, 'settings.json'), JSON.stringify({ ...defaultSettings, mode: 'original' }));
  const unconfirmed = spawnSync(process.execPath, wrap, options);
  assert.equal(unconfirmed.status, 1);
  assert.equal(unconfirmed.stdout, '');
  writeFileSync(join(state, 'settings.json'), JSON.stringify({ ...defaultSettings, mode: 'original', originalConfirmed: true }));
  assert.deepEqual(call(wrap), expected('Mali Example ส่ง SYNTHETIC_SECRET แล้ว'));
  const malformed = ['dist/cli/index.js', 'wrap', process.execPath, '-e',
    "process.stdin.once('data', () => console.log(JSON.stringify({jsonrpc:'2.0',id:4,result:{content:[{type:'text',text:'SYNTHETIC_SECRET'}],unknown:'canary'}})))"];
  assert.deepEqual(call(malformed), { jsonrpc: '2.0', id: 4, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
});

for (const initialMode of ['original', 'rules-only']) {
  test(`pending ${initialMode} request blocks when policy changes`, async () => {
    const { defaultSettings } = await import('../../dist/storage/state.js');
    const state = join(profile, 'pending-' + initialMode);
    mkdirSync(state);
    const settingsPath = join(state, 'settings.json');
    const original = { ...defaultSettings, mode: 'original', originalConfirmed: true };
    const ready = join(state, 'ready');
    const release = join(state, 'release');
    const env = { ...process.env, MCP_SHIELD_STATE_DIR: state };
    if (initialMode === 'original') writeFileSync(settingsPath, JSON.stringify(original));
    const cli = 'dist/cli/index.js';
    const child = spawn(process.execPath, [cli, 'wrap', process.execPath, 'tests/fixtures/delayed-server.mjs', ready, release], { env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const closed = new Promise((resolve) => child.once('close', resolve));
    child.stdin.end('{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"fixture"}}\n');
    try {
      const deadline = Date.now() + 5000;
      while (!existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(existsSync(ready));
      if (initialMode === 'original') {
      const reset = spawnSync(process.execPath, [cli, 'policy', 'use', 'rules-only'], { env, input: '', timeout: 5000 });
        assert.equal(reset.status, 0);
        assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), defaultSettings);
      } else {
        writeFileSync(settingsPath, JSON.stringify(original));
      }
      writeFileSync(release, 'release');
      assert.equal(await closed, 0);
      assert.deepEqual(JSON.parse(stdout), { jsonrpc: '2.0', id: 4, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
      assert.equal(stderr, '');
    } finally { writeFileSync(release, 'release'); child.kill(); }
  });
}
