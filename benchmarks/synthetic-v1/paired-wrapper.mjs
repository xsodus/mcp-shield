import { readFile, writeFile } from 'node:fs/promises';
import { inspect, inspectWithOllama } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';

const source = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
const digest = 'a'.repeat(64);
const ollamaSettings = { ...structuredClone(defaultSettings), mode: 'rules+ollama', ollama: { model: 'synthetic-fixture', digest, localOnlyAssurance: true } };
const rulesSettings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const fixtures = source.fixtures.filter((fixture) => fixture.representation === 'content' && fixture.response?.content?.every((block) => typeof block.text === 'string'));
const expectedAction = (fixture) => fixture.expectedAction === 'block' ? 'block' : 'release';
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? null; };
const metrics = (rows) => {
  const tp = rows.filter((row) => row.expected === 'block' && row.actual === 'block').length;
  const fp = rows.filter((row) => row.expected !== 'block' && row.actual === 'block').length;
  const fn = rows.filter((row) => row.expected === 'block' && row.actual !== 'block').length;
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  return { tp, fp, fn, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
};

async function run(mode, fixture) {
  const settings = mode === 'rules-only' ? rulesSettings : ollamaSettings;
  const transport = async (url, init) => {
    if (url.endsWith('/api/tags')) return { status: 200, body: new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-fixture', model: 'synthetic-fixture', digest, details: { format: 'gguf', family: 'synthetic' } }] })) };
    const request = JSON.parse(init.body); const field = JSON.parse(request.messages[1].content);
    const findings = (fixture.findings ?? []).filter((finding) => field.field.includes(finding.text)).map((finding) => ({ ...finding, start: field.field.indexOf(finding.text), end: field.field.indexOf(finding.text) + finding.text.length }));
    const content = JSON.stringify({ sourceId: field.sourceId, findings });
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) };
  };
  const started = process.hrtime.bigint(); const cpuBefore = process.cpuUsage(); const rssBefore = process.memoryUsage().rss;
  let actual = 'release'; let exact = false; let error = null;
  try {
    const output = mode === 'rules-only'
      ? inspect({ jsonrpc: '2.0', id: 1, result: fixture.response }, 'tools/call', settings, new Map())
      : await inspectWithOllama({ jsonrpc: '2.0', id: 1, result: fixture.response }, 'tools/call', settings, new Map(), undefined, { transport });
    exact = fixture.expectedResponse === null ? false : equalJson(output.result, fixture.expectedResponse);
  } catch (cause) { actual = 'block'; error = cause instanceof Error ? cause.message : 'blocked'; }
  const wallNs = Number(process.hrtime.bigint() - started); const cpu = process.cpuUsage(cpuBefore);
  return { id: fixture.id, language: fixture.language, expected: expectedAction(fixture), actual, exact, error: error ? 'fixed-error' : null, wallNs, cpuUs: cpu.user + cpu.system, rssBytes: Math.max(rssBefore, process.memoryUsage().rss) };
}

const report = { version: 1, fixtureOnly: true, modelAccuracy: false, commit: process.env.GIT_COMMIT ?? 'unspecified', fixtureSet: source.version, scope: { representations: ['content'], fields: 'supported MCP content text only', cpu: 'single Node process user+system microseconds', ram: 'single Node process peak RSS bytes', latency: 'wall-clock nanoseconds per fixture' }, modes: {} };
for (const mode of ['rules-only', 'rules+ollama-fixture']) {
  const logicalMode = mode === 'rules-only' ? mode : 'rules+ollama';
  const cold = []; const warm = [];
  for (const fixture of fixtures) { cold.push({ ...(await run(logicalMode, fixture)), phase: 'cold' }); warm.push({ ...(await run(logicalMode, fixture)), phase: 'warm' }); }
  const rows = [...cold, ...warm];
  report.modes[mode] = { samples: rows.length, exactOutcomes: rows.filter((row) => row.exact).length, blocked: rows.filter((row) => row.actual === 'block').length, errors: rows.filter((row) => row.error).length, misses: rows.filter((row) => row.expected !== 'block' && row.actual === 'release' && !row.exact).length, timeouts: 0, outcomeMetrics: metrics(rows), cold: { p50WallMs: percentile(cold.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(cold.map((row) => row.wallNs / 1e6), 0.95) }, warm: { p50WallMs: percentile(warm.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(warm.map((row) => row.wallNs / 1e6), 0.95) }, cpu: { totalUs: rows.reduce((sum, row) => sum + row.cpuUs, 0), unit: 'microseconds' }, ram: { peakRssBytes: Math.max(...rows.map((row) => row.rssBytes)), unit: 'bytes' } };
}
const output = process.argv[2]; if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`); else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
