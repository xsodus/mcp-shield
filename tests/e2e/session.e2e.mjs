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
    assert.equal(tools[0].description, 'Mali Example [REDACTED]');
    const result = await client.callTool({ name: tools[0].name, arguments: {} });
    assert.deepEqual(result.structuredContent, { record: { note: '🐘 Mali [REDACTED]' } });
    assert.deepEqual(result.content, [{ type: 'text', text: 'Mali Example ส่ง [REDACTED] แล้ว' }]);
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

test('unsupported protocol fields, sensitive identifiers and an unavailable detector block the complete frame', async () => {
  const state = await mkdtemp(join(tmpdir(), 'shield-matrix-'));
  const raw = 'SYNTHETIC_SECRET';
  const tool = { name: 'fixture', inputSchema: { type: 'object' } };
  try {
    for (const [method, result, withDetector] of [
      ['tools/list', { tools: [{ ...tool, name: raw }] }, true],
      ['tools/list', { tools: [{ ...tool, description: 'password = fixture-only' }] }, true],
      ['tools/list', { tools: [{ ...tool, outputSchema: { type: 'object' } }] }, true],
      ['tools/list', { tools: [] }, false],
      ['initialize', { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: raw, version: '1' } }, true],
      ['tools/call', { content: [{ type: 'text', text: raw }], structuredContent: { record: raw } }, true],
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
      assert.deepEqual(JSON.parse(run.stdout), { jsonrpc: '2.0', id: 7, error: { code: -32603, message: 'Response blocked by MCP Shield.' } });
    }
  } finally { await rm(state, { recursive: true, force: true }); }
});
