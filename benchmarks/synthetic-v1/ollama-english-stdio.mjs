#!/usr/bin/env node
// Paired real-STDIO benchmark. Outputs IDs and aggregate outcomes only, never payloads.
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { fork, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { checkOllamaReadiness } from '../../dist/inference/ollama-readiness.js';
import { buildTargetedReport, buildUpstreamArgs, runBoundedProcess, applyTrustedReasons } from './targeted-report.mjs';
import { createTrustedReasonCollector } from './trusted-reason-collector.mjs';
import { publishTargetedReport, runTargetedPreflight } from './targeted-executor.mjs';

const model = 'qwen2.5:1.5b';
const digest = '65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b';
const raw = await readFile(new URL('./fixtures.json', import.meta.url));
const all = JSON.parse(raw).fixtures;
const targetedIds = ['en-jwt-4', 'en-api-key-4'];
const argv = process.argv.slice(2);
const upstream = argv[0] === '--upstream';
const local = argv[0] === '--local-only';
const targeted = argv[1] === '--targeted';
const diagnostics = argv[2] === '--diagnostics';
const outputPath = local ? argv[diagnostics ? 3 : targeted ? 2 : 1] : undefined;

if (upstream) {
  if (argv.length !== (targeted ? 2 : 1) || (targeted && argv[1] !== '--targeted')) { console.error('Usage: node benchmarks/synthetic-v1/ollama-english-stdio.mjs --upstream [--targeted]'); process.exit(2); }
} else if (!local || !outputPath || outputPath.startsWith('--') || argv.length !== (diagnostics ? 4 : targeted ? 3 : 2) || (!targeted && diagnostics) || new Set(argv).size !== argv.length) {
  console.error('Usage: node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only [--targeted [--diagnostics]] OUTPUT.json'); process.exit(2);
}
const corpus = targeted ? all.filter(f => targetedIds.includes(f.id)) : all.filter(f => f.language === 'en' && !/[\u0e00-\u0e7f]/.test(JSON.stringify(f.response)));
if (targeted && (corpus.length !== targetedIds.length || new Set(corpus.map(f => f.id)).size !== targetedIds.length)) { console.error('Targeted fixture selection is not unique'); process.exit(2); }
if (upstream) {
  for await (const line of createInterface({ input: process.stdin })) {
    const req = JSON.parse(line); if (req.method === 'notifications/initialized') continue;
    const f = corpus.find(x => x.id === req.params?.arguments?.id);
    const schema = { type: 'object', properties: { record: { type: 'object', properties: { note: { type: 'string' } }, required: ['note'], additionalProperties: false } }, required: ['record'], additionalProperties: false };
    const result = req.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'benchmark-synthetic', version: '1' } } : req.method === 'tools/list' ? { tools: [{ name: 'fixture-text', inputSchema: { type: 'object', properties: {} } }, { name: 'fixture-structured', inputSchema: { type: 'object', properties: {} }, outputSchema: schema }] } : f ? (f.representation === 'structuredContent' ? { content: [], ...f.response } : f.response) : undefined;
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, result })}\n`);
  }
  process.exit(0);
}

const preflight = await runTargetedPreflight({ readiness: () => checkOllamaReadiness({ model, expectedDigest: digest, localOnlyAssurance: true, timeoutMs: 1500 }) });
if (!preflight.ok) {
  if (diagnostics) await publishTargetedReport(outputPath, { version: 2, status: 'UNAVAILABLE', model, digest, endpoint: 'http://127.0.0.1:11434', fixtureSha256: createHash('sha256').update(raw).digest('hex'), fixtureSelection: targetedIds, selected: corpus.length, diagnostics: { enabled: true, source: 'trusted-inference-signal', unavailable: true }, modes: {} }, { exclusive: true });
  console.error(preflight.error); process.exit(1);
}

const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3) : null; };
const cli = resolve('dist/cli/index.js');
const script = resolve('benchmarks/synthetic-v1/ollama-english-stdio.mjs');
const modes = {};
for (const mode of ['rules-only', 'rules+ollama']) {
  const state = await mkdtemp(join(tmpdir(), 'mcp-shield-bench-')); let child;
  try {
    const env = { ...process.env, MCP_SHIELD_STATE_DIR: state, OLLAMA_NO_CLOUD: '1' };
    const args = mode === 'rules-only' ? ['policy', 'use', 'rules-only'] : ['policy', 'use', 'rules+ollama', '--model', model, '--digest', digest, '--local-only'];
    const code = await runBoundedProcess(process.execPath, [cli, ...args], { env, stdio: 'ignore', timeoutMs: 5000 });
    if (code !== 0) throw new Error('activation-failed');
    const nonce = diagnostics ? randomUUID() : undefined;
    const wrapperArgs = ['wrap', process.execPath, script, ...buildUpstreamArgs(targeted)];
    child = diagnostics ? fork(resolve('benchmarks/synthetic-v1/private-replay-bootstrap.mjs'), [state, nonce], { cwd: resolve('.'), env, stdio: ['pipe', 'pipe', 'ignore', 'ipc'], serialization: 'json' }) : spawn(process.execPath, [cli, ...wrapperArgs], { cwd: resolve('.'), env, stdio: ['pipe', 'pipe', 'ignore'] });
    const pending = new Map(); const reasonCollector = diagnostics ? createTrustedReasonCollector({ nonce }) : null; let closing = false; let next = 0; let fatal = null;
    if (diagnostics) child.on('message', message => reasonCollector.observe(message));
    if (diagnostics) child.on('disconnect', () => reasonCollector.disconnect(closing));
    const failPending = error => { fatal ??= error; for (const entry of pending.values()) entry.reject(error); pending.clear(); };
    child.on('error', () => failPending(new Error('spawn-error')));
    child.on('close', () => failPending(new Error('wrapper-closed')));
    child.stdin.on('error', () => failPending(new Error('stdin-error')));
    createInterface({ input: child.stdout }).on('line', line => { try { const message = JSON.parse(line); const waiter = pending.get(message.id); if (waiter) { pending.delete(message.id); waiter.resolve(message); } } catch { failPending(new Error('malformed-stdio')); } });
    const send = (method, params) => new Promise((resolveResponse, reject) => {
      if (fatal) { reject(fatal); return; }
      const id = ++next;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('request-timeout')); }, 60000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolveResponse(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, error => { if (error) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
    const init = await send('initialize', {}); if (!init.result) throw new Error('initialize-failed');
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const list = await send('tools/list', {}); if (!list.result?.tools?.length) throw new Error('catalog-failed');
    const rows = [];
    for (const phase of ['first', 'warm']) for (const fixture of corpus) {
      const requestId = next + 1; const start = performance.now(); let response = null; let error = null;
      if (diagnostics) reasonCollector.beginRequest({ requestId, fixtureId: fixture.id, phase });
      try { response = await send('tools/call', { name: fixture.representation === 'structuredContent' ? 'fixture-structured' : 'fixture-text', arguments: { id: fixture.id } }); } catch (caught) { error = caught; if (diagnostics) reasonCollector.failRequest(); }
      if (diagnostics && !error) reasonCollector.completeResponse(response);
      const ms = +(performance.now() - start).toFixed(3); const blocked = response?.jsonrpc === '2.0' && response.id === requestId && response.error?.code === -32603 && response.error.message === 'Response blocked by MCP Shield.'; const responseError = !!response?.error; const result = response?.result;
      const strings = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
      const leaked = !!result && fixture.findings.some(finding => finding.text && strings(result).some(value => value.includes(finding.text)));
      const normalize = value => fixture.representation === 'structuredContent' ? { content: [], ...value } : value;
      const exact = !!result && JSON.stringify(result) === JSON.stringify(normalize(fixture.expectedResponse));
      const changed = !!result && JSON.stringify(result) !== JSON.stringify(normalize(fixture.response));
      rows.push({ id: fixture.id, phase, label: fixture.expectedAction, outcome: error || responseError && !blocked ? 'failure' : blocked ? 'blocked' : !result ? 'malformed' : leaked ? 'leaked' : exact ? 'exact' : changed ? 'changed' : 'unchanged', leaked, changed, ms });
      process.stderr.write(`${mode} ${phase} ${fixture.id} ${rows.at(-1).outcome} ${ms}ms\n`);
      if (diagnostics) await reasonCollector.drain();
    }
    if (diagnostics) { await reasonCollector.drain(); reasonCollector.close(); }
    closing = true;
    child.stdin.end();
    const closed = await new Promise(resolveClose => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveClose({ code: null, signal: 'SIGKILL' }); }, 1500); child.once('close', (code, signal) => { clearTimeout(timer); resolveClose({ code, signal }); }); });
    if (closed.code !== 0 || closed.signal !== null) throw new Error('wrapper-shutdown-failed');
    const diagnosedRows = diagnostics ? applyTrustedReasons(rows, reasonCollector.snapshot()) : rows;
    const summarize = phase => { const selected = diagnosedRows.filter(row => row.phase === phase); const positive = selected.filter(row => row.label !== 'preserve'); const negative = selected.filter(row => row.label === 'preserve'); const tp = positive.filter(row => row.outcome === 'exact' || row.outcome === 'blocked').length; const fn = positive.length - tp; const fp = negative.filter(row => row.outcome === 'blocked' || row.changed).length; const failures = selected.filter(row => ['failure', 'malformed'].includes(row.outcome)).length; return { samples: selected.length, positive: positive.length, clean: negative.length, tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: positive.length ? tp / positive.length : null, leakage: positive.filter(row => row.leaked).length, cleanOverblocking: negative.filter(row => row.outcome === 'blocked').length, cleanChanged: negative.filter(row => row.changed).length, blocked: selected.filter(row => row.outcome === 'blocked').length, failures, latencyMs: { p50: percentile(selected.map(row => row.ms), .5), p95: percentile(selected.map(row => row.ms), .95) } }; };
    modes[mode] = { first: summarize('first'), warm: summarize('warm'), rows: diagnosedRows };
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolveClose => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveClose(); }, 500); child.once('close', () => { clearTimeout(timer); resolveClose(); }); }); }
    await rm(state, { recursive: true, force: true });
  }
}
const fixtureSha256 = createHash('sha256').update(raw).digest('hex');
const targetedReport = buildTargetedReport({ modes, model, digest, fixtureSha256, fixtureSelection: targetedIds, selected: corpus.length, diagnostics });
const report = targeted ? targetedReport : { status: 'completed', model, digest, endpoint: 'http://127.0.0.1:11434', localOnly: 'operator assertion; daemon environment and OS egress not verified', fixtureSha256, fixtureSelection: 'language=en and no Thai Unicode in response', selected: corpus.length, excludedEn: all.filter(f => f.language === 'en').length - corpus.length, phases: 'first pass then same fixtures repeated in same wrapper; first is not verified cold', scoring: 'sample-level: positive correctly protected only if exact expected result or blocked; blocked positives count TP regardless of expected action, negatives changed or blocked count FP; failures count FN for positives; leakage means any complete annotated secret released, not partial span leakage; precision/recall not span metrics', resources: 'N/A; daemon and process-tree CPU/RAM not measured', modes };
await publishTargetedReport(outputPath, report, { exclusive: targeted });
