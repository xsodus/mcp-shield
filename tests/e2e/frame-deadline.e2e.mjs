import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('wrapper blocks a multipart protected response whose deadline starts at its first byte', async () => {
  const state = await mkdtemp(join(tmpdir(), 'shield-frame-deadline-'));
  const limits = {
    contextTokens: 4096, targetTokens: 2048, overlapTokens: 256, outputReserveTokens: 1024,
    safetyReserveTokens: 512, maxActiveInference: 1, maxWaitingResponses: 8, idleTimeoutMs: 300000,
    chunkDeadlineMs: 10, responseDeadlineMs: 20, maxFrameBytes: 1048576, maxResponseTokens: 50000,
  };
  try {
    await mkdir(state, { recursive: true });
    await writeFile(join(state, 'settings.json'), JSON.stringify({
      version: 1, mode: 'secrets-only', activeModel: null, limits,
    }));
    const upstream = String.raw`
      process.stdin.on('data', () => {
        const frame = Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,result:{content:[{type:'text',text:'synthetic safe'}]}}) + '\n');
        process.stdout.write(frame.subarray(0, 1));
        setTimeout(() => process.stdout.write(frame.subarray(1)), 80);
      });
    `;
    const run = spawnSync(process.execPath, [
      '--import', './tests/fixtures/install-detector.mjs',
      'dist/cli/index.js', 'wrap', process.execPath, '-e', upstream,
    ], {
      env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n',
      encoding: 'utf8', timeout: 5000,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split('\n').map(line => JSON.parse(line)), [{
      jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Response blocked by MCP Shield.' },
    }]);
    assert.equal(run.stderr, '');
  } finally {
    await rm(state, { recursive: true, force: true });
  }
});
