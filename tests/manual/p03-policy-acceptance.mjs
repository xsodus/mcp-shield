import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSettings } from '../../dist/storage/state.js';

const profile = mkdtempSync(join(tmpdir(), 'mcp-shield-p03-'));
const cli = 'dist/cli/index.js';
const envFor = state => ({ ...process.env, MCP_SHIELD_STATE_DIR: state });
const run = (args, env, input = '') => spawnSync(process.execPath, [cli, ...args], {
  env, input, encoding: 'utf8', timeout: 5000,
});

try {
  const noninteractiveState = join(profile, 'noninteractive');
  const transition = run(['policy', 'use', 'original'], envFor(noninteractiveState));
  assert.equal(transition.status, 1);
  assert.equal(transition.stdout, '');
  assert.match(transition.stderr, /Original requires interactive confirmation/);
  assert.equal(existsSync(join(noninteractiveState, 'settings.json')), false);

  const invalidState = join(profile, 'invalid');
  mkdirSync(invalidState);
  writeFileSync(join(invalidState, 'settings.json'), '{synthetic-canary');
  const invalid = run(['wrap', process.execPath, '-e', "require('fs').writeFileSync(process.argv[1], 'started')", join(profile, 'upstream-started')], envFor(invalidState), '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /Invalid settings.json/);
  assert.doesNotMatch(invalid.stderr, /synthetic-canary/);
  assert.equal(existsSync(join(profile, 'upstream-started')), false);

  const unconfirmedState = join(profile, 'unconfirmed');
  mkdirSync(unconfirmedState);
  writeFileSync(join(unconfirmedState, 'settings.json'), JSON.stringify({ ...defaultSettings, mode: 'original' }));
  const unconfirmed = run(['wrap', process.execPath, 'tests/fixtures/server.mjs'], envFor(unconfirmedState), '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
  assert.equal(unconfirmed.status, 1);
  assert.equal(unconfirmed.stdout, '');
  assert.match(unconfirmed.stderr, /Invalid settings.json/);
  assert.doesNotMatch(unconfirmed.stderr, /synthetic response|SYNTHETIC_SECRET/);

  process.stdout.write('PASS: built CLI rejected non-interactive Original, corrupt settings, and unconfirmed Original without starting or releasing the synthetic server response.\n');
} finally {
  rmSync(profile, { recursive: true, force: true });
}
