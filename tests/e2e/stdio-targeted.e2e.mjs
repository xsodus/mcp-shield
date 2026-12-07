import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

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
  for (const [id, requestId] of [['en-jwt-4', 3], ['en-api-key-4', 4]]) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { arguments: { id }, name: 'fixture-text' } })}\n`);
    const response = await next();
    assert.equal(response.id, requestId);
    assert.ok(response.result);
  }
});
