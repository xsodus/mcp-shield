import { fork, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyTrustedReasons, projectTargetedMode } from '../../benchmarks/synthetic-v1/targeted-report.mjs';
import { createTrustedReasonCollector } from '../../benchmarks/synthetic-v1/trusted-reason-collector.mjs';

const digest = 'a'.repeat(64);

export async function runMockReplay({ diagnostics = true, eventMode = 'valid', transportError = false } = {}) {
  const state = await mkdtemp(join(tmpdir(), 'mcp-shield-private-reason-test-'));
  const nonce = randomUUID();
  let child;
  try {
    const env = { ...process.env, MCP_SHIELD_STATE_DIR: state, OLLAMA_NO_CLOUD: '1' };
    const activation = spawnSync(process.execPath, [resolve('dist/cli/index.js'), 'policy', 'use', 'rules+ollama', '--model', 'synthetic-local', '--digest', digest, '--local-only'], { cwd: resolve('.'), env, stdio: 'ignore', timeout: 3000 });
    if (activation.error || activation.status !== 0) return { status: 'INCOMPLETE', modes: {} };
    child = fork(resolve('tests/fixtures/private-reason-wrapper.mjs'), [state, nonce, ...(diagnostics ? ['--diagnostics', `--event=${eventMode}`] : []), ...(transportError ? ['--transport-error'] : [])], { cwd: resolve('.'), env, stdio: ['pipe', 'pipe', 'ignore', 'ipc'], serialization: 'json' });
    const reasonCollector = diagnostics ? createTrustedReasonCollector({ nonce }) : null; let closing = false; let fatal;
    if (diagnostics) child.on('message', message => reasonCollector.observe(message));
    if (diagnostics) child.on('disconnect', () => reasonCollector.disconnect(closing));
    const pending = new Map();
    const fail = error => { fatal ??= error; for (const entry of pending.values()) entry.reject(error); pending.clear(); };
    child.on('error', () => fail(new Error('spawn-error')));
    child.on('close', () => fail(new Error('wrapper-closed')));
    child.stdin.on('error', () => fail(new Error('stdin-error')));
    createInterface({ input: child.stdout }).on('line', line => { try { const value = JSON.parse(line); const waiter = pending.get(value.id); if (waiter) { pending.delete(value.id); waiter.resolve(value); } } catch { fail(new Error('malformed-stdio')); } });
    let next = 0;
    const send = (method, params) => new Promise((resolveResponse, reject) => {
      if (fatal) { reject(fatal); return; }
      const id = ++next;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout')); }, 2500);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolveResponse(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const initialize = await send('initialize', {});
    if (!initialize.result) return { status: 'INCOMPLETE', modes: {} };
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const list = await send('tools/list', {});
    if (!list.result?.tools?.length) return { status: 'INCOMPLETE', modes: {} };
    const rows = [];
    for (const [id, fixtureId, name] of [[3, 'en-jwt-4', 'fixture-text'], [4, 'en-api-key-4', 'fixture-structured']]) {
      if (diagnostics) reasonCollector.beginRequest({ requestId: id, fixtureId, phase: 'first' });
      const response = await send('tools/call', { name, arguments: { id: fixtureId } });
      if (response?.jsonrpc !== '2.0' || response.id !== id || response.error?.code !== -32603 || response.error.message !== 'Response blocked by MCP Shield.') return { status: 'INCOMPLETE', modes: {} };
      if (diagnostics) reasonCollector.completeResponse(response);
      rows.push({ id: fixtureId, phase: 'first', label: 'redact', outcome: 'blocked', leaked: false, changed: false, ms: 0 });
      if (diagnostics) await reasonCollector.drain();
    }
    if (diagnostics) { await reasonCollector.drain(); reasonCollector.close(); }
    closing = true;
    child.stdin.end();
    await new Promise(resolveClose => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveClose(); }, 1000); child.once('close', () => { clearTimeout(timer); resolveClose(); }); });
    const diagnosed = diagnostics ? applyTrustedReasons(rows, reasonCollector.snapshot()) : rows;
    return { status: 'completed', modes: { 'rules+ollama': projectTargetedMode({ rows: diagnosed, first: { latencyMs: { p50: 0, p95: 0 } } }) } };
  } catch {
    return { status: 'INCOMPLETE', modes: {} };
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolveClose => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveClose(); }, 500); child.once('close', () => { clearTimeout(timer); resolveClose(); }); }); }
    await rm(state, { recursive: true, force: true });
  }
}
