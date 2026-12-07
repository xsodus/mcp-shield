import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

assert.equal(process.platform, 'win32', 'Windows package smoke is scoped to windows-latest');

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { name, version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'mcp shield windows smoke-'));
const tarballs = join(temp, 'tarballs');
const install = join(temp, 'isolated install');
const profile = join(temp, 'profile with spaces');
const state = join(temp, 'state with spaces');
for (const dir of [tarballs, install, profile, state, join(profile, 'AppData', 'Roaming'), join(profile, 'AppData', 'Local')]) mkdirSync(dir, { recursive: true });

const env = {
  ...process.env,
  PATH: process.env.PATH ?? '',
  USERPROFILE: profile,
  APPDATA: join(profile, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(profile, 'AppData', 'Local'),
  MCP_SHIELD_STATE_DIR: state,
  npm_config_userconfig: join(temp, 'npmrc'),
  npm_config_cache: join(profile, 'npm-cache'),
};
writeFileSync(env.npm_config_userconfig, '');
const npm = 'npm.cmd';
const launcher = join(install, 'node_modules', '.bin', 'mcp-shield.cmd');
const diagnosticPath = join(repo, 'windows-smoke-diagnostic.txt');
const mark = (stage) => { writeFileSync(diagnosticPath, stage); console.log(`::notice title=Windows smoke stage::${stage}`); };
mark('started');
let failed = false;

function run(command, args, options = {}) {
  const shell = command.endsWith('.cmd');
  const shellArgs = shell ? args.map(arg => /\s/.test(arg) ? `"${arg.replaceAll('"', '\\"')}"` : arg) : args;
  const result = spawnSync(command, shellArgs, { cwd: options.cwd ?? repo, env, encoding: 'utf8', timeout: options.timeout ?? 120_000, windowsHide: true, shell });
  if (result.error) throw result.error;
  assert.equal(result.status, options.status ?? 0, `${command} ${args.join(' ')} failed: ${(result.stderr ?? '').slice(-2000)}`);
  return result;
}

function runLauncher(args, options = {}) {
  const result = spawnSync(`"${launcher}"`, args, { cwd: options.cwd ?? temp, env, encoding: 'utf8', timeout: options.timeout ?? 30_000, windowsHide: true, shell: true });
  if (result.error) throw result.error;
  assert.equal(result.status, options.status ?? 0, `installed launcher failed: ${args.join(' ')}`);
  return result;
}

function request(child, method, params, id) {
  return new Promise((resolveRequest, reject) => {
    let settled = false;
    let buffer = '';
    const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('stdio request timeout')); } }, 15_000);
    const onError = (error) => { if (settled) return; settled = true; clearTimeout(timer); child.stdout.off('data', onData); reject(error); };
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines.filter(Boolean)) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id !== id || settled) continue;
        settled = true;
        clearTimeout(timer);
        child.stdout.off('data', onData);
        child.off('error', onError);
        resolveRequest(message);
      }
    };
    child.stdout.on('data', onData);
    child.once('error', onError);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

const server = join(temp, 'upstream fixture with spaces.mjs');
writeFileSync(server, `import { createInterface } from 'node:readline';
const mode = process.env.MCP_FIXTURE_MODE;
const text = mode === 'credential' ? 'Deployment note: api_key = sk_test_SYNTHETIC_0001_ABCDEFGHIJKLMNOPQRSTUVWXYZ.' : 'Benign synthetic content preserved.';
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method === 'notifications/initialized') continue;
  const result = request.method === 'initialize'
    ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'windows-smoke', version: '1' } }
    : request.method === 'tools/list'
      ? { tools: [{ name: 'fixture', inputSchema: { type: 'object', properties: {} } }] }
      : { content: [{ type: 'text', text }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
}`);

try {
  run(npm, ['pack', '--pack-destination', tarballs]);
  mark('packed');
  const tarball = join(tarballs, `${name}-${version}.tgz`);
  run(npm, ['install', '--prefix', install, '--ignore-scripts', '--no-audit', '--no-fund', tarball]);
  mark('installed');
  const installedEntry = join(install, 'node_modules', 'mcp-shield', 'dist', 'cli', 'index.js');
  assert.ok(existsSync(launcher));
  assert.ok(existsSync(installedEntry));
  assert.ok(!realpathSync(installedEntry).startsWith(repo));
  assert.match(readFileSync(launcher, 'utf8'), /mcp-shield[\\/]dist[\\/]cli[\\/]index\.js/);
  assert.match(runLauncher(['--help']).stdout, /Usage: mcp-shield/);
  mark('help');
  run(process.execPath, [installedEntry, 'policy', 'use', 'rules-only']);
  mark('policy');

  for (const [mode, expected] of [['benign', 'Benign synthetic content preserved.'], ['credential', 'Deployment note: api_key = [REDACTED].']]) {
    const child = spawn(process.execPath, [installedEntry, 'wrap', process.execPath, server], { cwd: temp, env: { ...env, MCP_FIXTURE_MODE: mode }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    try {
      const init = await request(child, 'initialize', {}, 1);
      assert.ok(init.result);
      child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      const list = await request(child, 'tools/list', {}, 2);
      assert.equal(list.result.tools[0].name, 'fixture');
      const call = await request(child, 'tools/call', { name: 'fixture', arguments: {} }, 3);
      assert.deepEqual(call.result, { content: [{ type: 'text', text: expected }] });
      assert.equal(stderr, '');
      mark(`case-${mode}`);
    } finally {
      if (child.exitCode === null) {
        child.kill();
        await new Promise(resolveChild => { const timer = setTimeout(resolveChild, 2000); child.once('close', () => { clearTimeout(timer); resolveChild(); }); });
      }
    }
  }
  console.log('PASS: Windows packed install launcher and Rules-only STDIO protocol smoke');
} catch (error) {
  failed = true;
  const detail = String(error?.message ?? error).replace(/[\r\n]+/g, ' ').slice(0, 2000);
  writeFileSync(join(repo, 'windows-smoke-diagnostic.txt'), detail);
  console.error(`::error title=Windows package smoke::${detail}`);
  throw error;
} finally {
  if (!failed) rmSync(diagnosticPath, { force: true });
  rmSync(temp, { recursive: true, force: true });
}
