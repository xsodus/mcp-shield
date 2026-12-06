import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';

test('real-daemon pilot rejects unavailable readiness without metrics', { concurrency: false }, () => {
  const result = spawnSync(process.execPath, ['scripts/ollama-pilot.mjs', 'synthetic-fixture', 'a'.repeat(64), '--local-only'], { encoding: 'utf8', timeout: 5000, maxBuffer: 100_000 });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'UNAVAILABLE');
  assert.equal(report.metrics, null);
  assert.equal(report.cases.every((entry) => entry.status === 'not-run'), true);
});

test('pilot completes built STDIO protocol with a canned local readiness/chat daemon', { concurrency: false }, async () => {
  const digest = 'a'.repeat(64);
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    if (request.url === '/api/tags') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ models: [{ name: 'synthetic-fixture', model: 'synthetic-fixture', digest, details: { format: 'gguf', family: 'synthetic' } }] })); return; }
    if (request.url !== '/api/chat') { response.statusCode = 404; response.end(); return; }
    let body = ''; request.setEncoding('utf8'); request.on('data', (chunk) => { body += chunk; }); request.on('end', () => {
      const requestBody = JSON.parse(body); const field = JSON.parse(requestBody.messages[1].content); const marker = 'opaque model-only marker'; const start = field.field.indexOf(marker);
      const findings = start >= 0 ? [{ start, end: start + marker.length, type: 'token', text: marker }] : [];
      response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ sourceId: field.sourceId, findings }) }, done: true }));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(11434, '127.0.0.1', resolve); });
  try {
    const result = await new Promise((resolve) => { const child = spawn(process.execPath, ['scripts/ollama-pilot.mjs', 'synthetic-fixture', digest, '--local-only'], { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = ''; let stderr = ''; child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; }); const timer = setTimeout(() => child.kill('SIGTERM'), 15000); child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); }); });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'COMPLETE', `${result.stdout}; requests=${requests}`);
    assert.equal(report.modes.every((mode) => mode.status === 'COMPLETE'), true);
    assert.equal(report.modes.every((mode) => mode.cases.every((fixture) => fixture.correct === true)), true, result.stdout);
    assert.equal(report.modes.find((mode) => mode.mode === 'rules+ollama').cases.some((fixture) => fixture.observed === 'raw-release'), false, result.stdout);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

for (const fault of ['malformed', 'missing']) {
  test(`pilot reports ${fault} daemon replies as incomplete`, { concurrency: false }, async () => {
    const digest = 'a'.repeat(64);
    const server = createServer((request, response) => {
      if (request.url === '/api/tags') { response.end(JSON.stringify({ models: [{ name: 'synthetic-fixture', model: 'synthetic-fixture', digest, details: { format: 'gguf', family: 'synthetic' } }] })); return; }
      if (request.url !== '/api/chat') { response.statusCode = 404; response.end(); return; }
      if (fault === 'missing') { response.destroy(); return; }
      response.end(JSON.stringify({ message: { role: 'assistant', content: '{malformed}' }, done: true }));
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(11434, '127.0.0.1', resolve); });
    try {
      const result = await new Promise((resolve) => { const child = spawn(process.execPath, ['scripts/ollama-pilot.mjs', 'synthetic-fixture', digest, '--local-only'], { stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = ''; let stderr = ''; child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; }); const timer = setTimeout(() => child.kill('SIGTERM'), 15000); child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); }); });
      assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
      const report = JSON.parse(result.stdout);
      assert.equal(report.status, 'INCOMPLETE', result.stdout);
      assert.equal(result.stderr, '');
      assert.equal(Object.hasOwn(report, 'elapsedMs'), false);
      assert.equal(report.modes.every((mode) => mode.timings === null && mode.quality === null), true);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });
}
