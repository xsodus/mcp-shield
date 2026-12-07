import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { publishTargetedReport, runTargetedPreflight } from '../../benchmarks/synthetic-v1/targeted-executor.mjs';

test('targeted STDIO corpus selects exactly the two gold IDs', async (t) => {
  const child = spawn(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--upstream', '--targeted'], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const next = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture upstream timeout')), 2000);
    lines.once('line', (line) => { clearTimeout(timer); resolve(JSON.parse(line)); });
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
  assert.ok((await next()).result);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
  assert.ok((await next()).result.tools.length > 0);
  for (const [id, requestId, name] of [['en-jwt-4', 3, 'fixture-text'], ['en-api-key-4', 4, 'fixture-structured']]) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { arguments: { id }, name } })}\n`);
    const response = await next();
    assert.equal(response.id, requestId);
    assert.ok(response.result);
  }
});

test('targeted runner rejects malformed argv and refuses overwrite before loopback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-targeted-'));
  const output = join(dir, 'existing.json');
  const unavailable = join(dir, 'unavailable.json');
  await writeFile(output, 'historical');
  const duplicate = spawnSync(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--local-only', '--targeted', '--targeted', output], { encoding: 'utf8', timeout: 3000 });
  const reordered = spawnSync(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--local-only', output, '--targeted'], { encoding: 'utf8', timeout: 3000 });
  const diagnosticsWithoutTarget = spawnSync(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--local-only', '--diagnostics', output], { encoding: 'utf8', timeout: 3000 });
  const duplicateDiagnostics = spawnSync(process.execPath, ['benchmarks/synthetic-v1/ollama-english-stdio.mjs', '--local-only', '--targeted', '--diagnostics', '--diagnostics', output], { encoding: 'utf8', timeout: 3000 });
  assert.equal(duplicate.status, 2);
  assert.equal(reordered.status, 2);
  assert.equal(diagnosticsWithoutTarget.status, 2);
  assert.equal(duplicateDiagnostics.status, 2);
  assert.equal(await readFile(output, 'utf8'), 'historical');
  const preflight = await runTargetedPreflight({ readiness: async () => ({ ok: false, reason: 'synthetic-unavailable' }) });
  assert.deepEqual(preflight, { ok: false, error: 'Local readiness failed: synthetic-unavailable' });
  await assert.rejects(() => readFile(unavailable, 'utf8'));
  await assert.rejects(() => publishTargetedReport(output, { version: 2 }, { exclusive: true }), error => error.code === 'EEXIST');
  assert.equal(await readFile(output, 'utf8'), 'historical');
  await publishTargetedReport(unavailable, { version: 2, status: 'completed' }, { exclusive: true });
  assert.deepEqual(JSON.parse(await readFile(unavailable, 'utf8')), { version: 2, status: 'completed' });
  await rm(dir, { recursive: true, force: true });
});
