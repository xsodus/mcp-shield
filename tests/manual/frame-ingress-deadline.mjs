import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = await mkdtemp(join(tmpdir(), 'shield-manual-frame-'));
const limits = {
  contextTokens: 4096, targetTokens: 2048, overlapTokens: 256, outputReserveTokens: 1024,
  safetyReserveTokens: 512, maxActiveInference: 1, maxWaitingResponses: 8, idleTimeoutMs: 300000,
  chunkDeadlineMs: 10, responseDeadlineMs: 20, maxFrameBytes: 1048576, maxResponseTokens: 50000,
};
try {
  await writeFile(join(state, 'settings.json'), JSON.stringify({
    version: 1, mode: 'secrets-only', activeModel: null, limits,
  }));
  const upstream = "process.stdin.on('data',()=>{const f=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:41,result:{content:[{type:'text',text:'synthetic safe'}]}})+'\\n');process.stdout.write(f.subarray(0,1));setTimeout(()=>process.stdout.write(f.subarray(1)),80)});";
  const run = spawnSync(process.execPath, [
    '--import', './tests/fixtures/install-detector.mjs',
    'dist/cli/index.js', 'wrap', process.execPath, '-e', upstream,
  ], {
    env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
    input: JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n',
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.deepEqual(JSON.parse(run.stdout), {
    jsonrpc: '2.0', id: 41, error: { code: -32603, message: 'Response blocked by MCP Shield.' },
  });
  process.stdout.write('PASS: built wrapper emitted one generic correlated error for the late multipart frame.\n');
} finally {
  await rm(state, { recursive: true, force: true });
}
