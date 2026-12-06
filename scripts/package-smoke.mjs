import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { name, version } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
assert.equal(process.platform, 'linux', 'package smoke is currently scoped to Linux');
assert.equal(process.arch, 'x64', 'package smoke is currently scoped to x64');
const temp = mkdtempSync(join(tmpdir(), 'mcp-shield-pack-smoke-'));
const tarballs = join(temp, 'tarballs');
const install = join(temp, 'install');
const profile = join(temp, 'profile');
const state = join(temp, 'state');
const npm = 'npm';

const env = {
  PATH: process.env.PATH ?? '',
  HOME: profile,
  XDG_CONFIG_HOME: profile,
  MCP_SHIELD_STATE_DIR: state,
  npm_config_userconfig: join(temp, '.npmrc'),
  npm_config_cache: process.env.MCP_SHIELD_NPM_CACHE ?? join(profile, '.npm'),
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? '' } : {}),
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repo,
    env,
    encoding: 'utf8',
    input: options.input,
    timeout: 120_000,
  });
  if (result.error) throw new Error(`${command} failed: ${result.error.message}`);
  assert.equal(result.status, options.status ?? 0, `${command} ${args.join(' ')} failed\n${result.stderr}`);
  return result;
}

try {
  for (const dir of [tarballs, install, profile, state]) mkdirSync(dir);
  writeFileSync(join(temp, '.npmrc'), '');

  run(npm, ['pack', '--pack-destination', tarballs]);
  const tarball = join(tarballs, `${name}-${version}.tgz`);
  // Seed runtime dependencies from the lockfile-installed workspace so install stays offline.
  cpSync(join(repo, 'node_modules'), join(install, 'node_modules'), { recursive: true });
  cpSync(join(repo, 'package-lock.json'), join(install, 'package-lock.json'));
  run(npm, ['install', '--offline', '--cache', env.npm_config_cache, '--prefix', install, '--ignore-scripts', '--no-audit', '--no-fund', tarball]);

  const cli = join(install, 'node_modules', '.bin', 'mcp-shield');
  const installedEntry = join(install, 'node_modules', 'mcp-shield', 'dist', 'cli', 'index.js');
  assert.equal(realpathSync(cli), realpathSync(installedEntry), 'installed launcher must resolve to the installed package');
  const help = run(cli, ['--help'], { cwd: temp });
  assert.match(help.stdout, /Usage: mcp-shield/);
  assert.equal(help.stderr, '');

  const fixture = join(repo, 'tests', 'fixtures', 'server.mjs');
  const stdio = run(cli, ['wrap', process.execPath, fixture], {
    cwd: temp,
    input: '{"jsonrpc":"2.0","id":71,"method":"tools/call","params":{"name":"fixture"}}\n',
  });
  assert.deepEqual(JSON.parse(stdio.stdout), {
    jsonrpc: '2.0', id: 71,
    result: { content: [{ type: 'text', text: 'Mali Example ส่ง SYNTHETIC_SECRET แล้ว' }] },
  });
  assert.equal(stdio.stderr, '');
  console.log('PASS: packed install CLI help and deterministic Rules-only STDIO smoke');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
