import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../fixtures/detector.mjs';

let profile;
before(() => { profile = mkdtempSync(join(tmpdir(), 'mcp-shield-e2e-')); });
after(() => { rmSync(profile, { recursive: true, force: true }); });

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
  assert.deepEqual(detect('SYNTHETIC_SECRET'), [{ type: 'token', text: 'SYNTHETIC_SECRET' }]);
  assert.deepEqual(detect('safe'), []);
});
