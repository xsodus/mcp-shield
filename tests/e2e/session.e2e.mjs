import { spawnSync } from "node:child_process";
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('SDK negotiates, discovers and calls a text tool through the built CLI', async () => {
  const state = await mkdtemp(join(tmpdir(), 'shield-sdk-'));
  const client = new Client({ name: 'fixture-client', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--import', './tests/fixtures/install-detector.mjs', 'dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs', '--structured'],
      env: { MCP_SHIELD_STATE_DIR: state },
    }));
    assert.equal(client.getServerVersion().name, 'synthetic');
    const { tools } = await client.listTools();
    assert.equal(tools[0].name, 'fixture');
    assert.equal(tools[0].description, 'Mali Example SYNTHETIC_SECRET');
    const result = await client.callTool({ name: tools[0].name, arguments: {} });
    assert.deepEqual(result.structuredContent, { record: { note: '🐘 Mali SYNTHETIC_SECRET' } });
    assert.deepEqual(result.content, [{ type: 'text', text: 'Mali Example ส่ง SYNTHETIC_SECRET แล้ว' }]);
    for (const scenario of ['unknown', 'invalid', 'metadata']) {
      await assert.rejects(client.callTool({ name: 'fixture', arguments: { scenario } }), /Response blocked by MCP Shield/);
    }
    const held = assert.rejects(client.callTool({ name: 'fixture', arguments: { scenario: 'wait' } }), /Response blocked by MCP Shield/);
    await Promise.all([held, client.listTools()]);
  } finally {
    await client.close();
    await rm(state, { recursive: true, force: true });
  }
});

test('SDK receives deterministic redaction for a known synthetic signature', async () => {
  const state = await mkdtemp(join(tmpdir(), 'shield-sdk-rules-'));
  const client = new Client({ name: 'rules-fixture-client', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['dist/cli/index.js', 'wrap', process.execPath, 'tests/fixtures/server.mjs', '--structured', '--rules-token'],
      env: { MCP_SHIELD_STATE_DIR: state },
    }));
    await client.listTools();
    const result = await client.callTool({ name: 'fixture', arguments: {} });
    assert.deepEqual(result.content, [{ type: 'text', text: 'Mali Example ส่ง [REDACTED] แล้ว' }]);
    assert.deepEqual(result.structuredContent, { record: { note: '🐘 Mali [REDACTED]' } });
    assert.doesNotMatch(JSON.stringify(result), /npm_SYNTHETICTOKEN1234567890/);
  } finally {
    await client.close();
    await rm(state, { recursive: true, force: true });
  }
});

test('unsupported protocol fields, sensitive identifiers and an unavailable detector block the complete frame', async () => {
  const state = await mkdtemp(join(tmpdir(), 'shield-matrix-'));
  const raw = 'SYNTHETIC_SECRET';
  const tool = { name: 'fixture', inputSchema: { type: 'object' } };
  try {
    for (const [method, result, withDetector, blocked] of [
      ['tools/list', { tools: [{ ...tool, name: raw }] }, true, false],
      ['tools/list', { tools: [{ ...tool, description: 'password = fixture-only' }] }, true, true],
      ['tools/list', { tools: [{ ...tool, outputSchema: {
        type: 'object', additionalProperties: false,
        properties: { storage_account_key: { type: 'string' } }, required: ['storage_account_key'],
      } }] }, true, true],
      ...['storage_key', 'storage_account_key', 'storage_access_key', 'storage_account_access_key'].map((key) => [
        'tools/list', { tools: [{ ...tool, outputSchema: {
          type: 'object', additionalProperties: false, properties: { [key]: { type: 'string' } }, required: [key],
        } }] }, true, true,
      ]),
      ['tools/list', { tools: [{ ...tool, outputSchema: {
        type: 'object', additionalProperties: false,
        properties: { storage_account_key_label: { type: 'string' } }, required: ['storage_account_key_label'],
      } }] }, true, false],
      ['tools/list', { tools: [] }, false, false],
      ['initialize', { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: raw, version: '1' } }, true, false],
      ['tools/call', { content: [{ type: 'text', text: 'password = fixture-only' }], structuredContent: { record: raw } }, true, true],
    ]) {
      const upstream = { jsonrpc: '2.0', id: 7, result };
      const run = spawnSync(process.execPath, [
        ...(withDetector ? ['--import', './tests/fixtures/install-detector.mjs'] : []),
        'dist/cli/index.js', 'wrap', process.execPath, '-e',
        "process.stdin.once('data', () => console.log(process.argv[1]));", JSON.stringify(upstream),
      ], { env: { ...process.env, MCP_SHIELD_STATE_DIR: state }, timeout: 5000, encoding: 'utf8',
        input: JSON.stringify({ jsonrpc: '2.0', id: 7, method }) + '\n' });
      assert.equal(run.status, 0);
      assert.equal(run.stderr, '');
      if (blocked) assert.deepEqual(JSON.parse(run.stdout), { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
      else assert.deepEqual(JSON.parse(run.stdout), upstream);
    }
  } finally { await rm(state, { recursive: true, force: true }); }
});
