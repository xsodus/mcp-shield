import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSettings } from '../../dist/storage/state.js';

const profile = mkdtempSync(join(tmpdir(), 'mcp-shield-ollama-wrapper-'));
try {
  const state = join(profile, 'state');
  const digest = 'a'.repeat(64);
  const settings = { ...defaultSettings, mode: 'rules+ollama', ollama: { model: 'synthetic-local', digest, localOnlyAssurance: true } };
  const { mkdirSync } = await import('node:fs'); mkdirSync(state, { recursive: true }); writeFileSync(join(state, 'settings.json'), JSON.stringify(settings));
  const invalidState = join(profile, 'invalid'); mkdirSync(invalidState);
  const before = JSON.stringify({ ...defaultSettings, mode: 'rules-only', ollama: null }); writeFileSync(join(invalidState, 'settings.json'), before);
  const rejected = spawnSync(process.execPath, ['dist/cli/index.js', 'policy', 'use', 'rules+ollama', '--model', 'https://remote.invalid/model', '--digest', digest, '--local-only'], { env: { ...process.env, MCP_SHIELD_STATE_DIR: invalidState }, encoding: 'utf8' });
  assert.notEqual(rejected.status, 0); const { readFileSync } = await import('node:fs'); assert.equal(readFileSync(join(invalidState, 'settings.json'), 'utf8'), before);
  const child = spawn(process.execPath, ['tests/fixtures/ollama-wrapper-runner.mjs', state], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', (chunk) => { stdout += chunk; });
  const next = async () => { while (!stdout.includes('\n')) await new Promise((resolve) => setTimeout(resolve, 5)); const line = stdout.slice(0, stdout.indexOf('\n')); stdout = stdout.slice(stdout.indexOf('\n') + 1); return JSON.parse(line); };
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n'); await next();
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n'); await next();
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n');
  const output = await next(); child.stdin.end(); await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(output.error, undefined);
  assert.match(JSON.stringify(output), /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(output), /npm_SYNTHETICTOKEN1234567890/);
  process.stdout.write('PASS: built wrapper used injected readiness/chat transport and released only the source-verified redaction.\n');
} finally { rmSync(profile, { recursive: true, force: true }); }
