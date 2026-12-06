import { readFile, writeFile } from 'node:fs/promises';
import { inspect, inspectWithOllama } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';

const source = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
const digest = 'a'.repeat(64);
const ollamaSettings = { ...structuredClone(defaultSettings), mode: 'rules+ollama', ollama: { model: 'synthetic-fixture', digest, localOnlyAssurance: true } };
const rulesSettings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const languages = ['en', 'th', 'mixed'];
const findingTypes = new Set(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']);
const isContentFixture = (fixture) => fixture?.representation === 'content' && fixture.response?.content?.every((block) => typeof block.text === 'string');
const hasSupportedFindings = (fixture) => (fixture.findings ?? []).every((finding) => findingTypes.has(finding.type));
const fixtures = source.fixtures.filter((fixture) => isContentFixture(fixture) && hasSupportedFindings(fixture));
const expectedAction = (fixture) => fixture.expectedAction === 'block' ? 'block' : 'release';
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? null; };

function validateFixture(fixture) {
  if (!fixture || typeof fixture.id !== 'string' || !languages.includes(fixture.language) || !['content', 'structuredContent'].includes(fixture.representation)) throw new Error('Invalid fixture metadata');
  if (!['preserve', 'redact', 'block'].includes(fixture.expectedAction)) throw new Error('Invalid fixture action');
  if ((fixture.expectedAction === 'block') !== (fixture.expectedResponse === null)) throw new Error('Invalid expected response action');
  if (!fixture.response || (fixture.representation === 'content' && (!Array.isArray(fixture.response.content) || !fixture.response.content.every((block) => block && typeof block.text === 'string')))) throw new Error('Invalid fixture response');
  if (!Array.isArray(fixture.findings)) throw new Error('Invalid fixture findings');
  for (const finding of fixture.findings) {
    if (!finding || typeof finding.path !== 'string' || !Number.isInteger(finding.start) || !Number.isInteger(finding.end) || finding.start < 0 || finding.end <= finding.start || typeof finding.text !== 'string' || typeof finding.type !== 'string' || finding.type.length === 0) throw new Error('Invalid fixture finding');
  }
}
for (const fixture of source.fixtures) validateFixture(fixture);

// This is block classification, not credential-span precision/recall and not model accuracy.
const blockClassification = (rows) => {
  const tp = rows.filter((row) => row.expected === 'block' && row.actual === 'block').length;
  const fp = rows.filter((row) => row.expected !== 'block' && row.actual === 'block').length;
  const fn = rows.filter((row) => row.expected === 'block' && row.actual !== 'block').length;
  const precision = tp + fp ? tp / (tp + fp) : null;
  const recall = tp + fn ? tp / (tp + fn) : null;
  return { tp, fp, fn, precision, recall, f1: precision === null || recall === null || precision + recall === 0 ? null : (2 * precision * recall) / (precision + recall) };
};

function fixtureFindings(fixture, field) {
  return (fixture.findings ?? []).map((finding) => {
    if (finding.path !== '/content/0/text' || field.field.slice(finding.start, finding.end) !== finding.text) throw new Error('Fixture finding is not bound to source');
    // Project only strict wire fields; fixture paths never cross the model boundary.
    if (!findingTypes.has(finding.type)) return null;
    return { start: finding.start, end: finding.end, type: finding.type, text: finding.text };
  }).filter((finding) => finding !== null);
}

async function run(mode, fixture) {
  const settings = mode === 'rules-only' ? rulesSettings : ollamaSettings;
  const transport = async (url, init) => {
    if (url.endsWith('/api/tags')) return { status: 200, body: new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-fixture', model: 'synthetic-fixture', digest, details: { format: 'gguf', family: 'synthetic' } }] })) };
    const request = JSON.parse(init.body); const field = JSON.parse(request.messages[1].content);
    const findings = fixtureFindings(fixture, field);
    const content = JSON.stringify({ sourceId: field.sourceId, findings });
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) };
  };
  const started = process.hrtime.bigint(); const cpuBefore = process.cpuUsage();
  let actual = 'release'; let output; let failureReason = null;
  try {
    output = mode === 'rules-only'
      ? inspect({ jsonrpc: '2.0', id: 1, result: fixture.response }, 'tools/call', settings, new Map())
      : await inspectWithOllama({ jsonrpc: '2.0', id: 1, result: fixture.response }, 'tools/call', settings, new Map(), undefined, { transport });
  } catch { actual = 'block'; failureReason = 'blocked'; }
  const expected = expectedAction(fixture);
  const exact = expected === 'block' ? actual === 'block' : actual === 'release' && equalJson(output?.result, fixture.expectedResponse);
  const wallNs = Number(process.hrtime.bigint() - started); const cpu = process.cpuUsage(cpuBefore);
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  return { id: fixture.id, language: fixture.language, expected, actual, exact, failureReason, wallNs, cpuUs: cpu.user + cpu.system, maxRssBytes };
}

const unsupportedByLanguage = Object.fromEntries(languages.map((language) => {
  const unsupported = source.fixtures.filter((fixture) => fixture.language === language && (!isContentFixture(fixture) || !hasSupportedFindings(fixture)));
  return [language, { count: unsupported.length, sampleIds: unsupported.slice(0, 3).map((fixture) => fixture.id) }];
}));
const report = {
  version: 2, fixtureOnly: true, modelAccuracy: false, commit: process.env.GIT_COMMIT ?? 'unspecified', fixtureSet: source.version,
  scope: { representations: ['content'], fields: 'supported MCP content text only', execution: 'built inspect policy functions directly; no network, Ollama daemon, or STDIO wrapper', cpu: 'single Node process user+system microseconds', ram: 'single Node process resourceUsage maxRSS converted to bytes; process scoped, not process-tree', latency: 'wall-clock nanoseconds per fixture; first/repeat are sequential runs in one process, not cold starts' },
  coverage: { supportedByLanguage: Object.fromEntries(languages.map((language) => [language, fixtures.filter((fixture) => fixture.language === language).length])), unsupportedByLanguage },
  modes: {},
};
for (const mode of ['rules-only', 'rules+ollama-fixture']) {
  const logicalMode = mode === 'rules-only' ? mode : 'rules+ollama';
  const first = []; const repeat = [];
  for (const fixture of fixtures) { first.push({ ...(await run(logicalMode, fixture)), phase: 'first' }); repeat.push({ ...(await run(logicalMode, fixture)), phase: 'repeat' }); }
  const rows = [...first, ...repeat];
  const expectedBlocks = rows.filter((row) => row.expected === 'block').length;
  const declaredBlocks = rows.filter((row) => row.actual === 'block').length;
  report.modes[mode] = {
    samples: rows.length, expectedBlocks, declaredBlocks, exactOutcomes: rows.filter((row) => row.exact).length,
    blockExact: rows.filter((row) => row.expected === 'block' && row.actual === 'block').length,
    releaseExact: rows.filter((row) => row.expected !== 'block' && row.actual === 'release' && row.exact).length,
    errors: rows.filter((row) => row.failureReason !== null).length,
    misses: rows.filter((row) => row.expected === 'block' && row.actual !== 'block').length,
    timeouts: { status: 'not-exercised', count: null, reason: 'no timeout fixture in this harness' },
    blockClassification: blockClassification(rows),
    credentialSpanMetrics: { status: 'not-computed', reason: 'canned fixture oracle; no held-out inference or span scorer' },
    first: { p50WallMs: percentile(first.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(first.map((row) => row.wallNs / 1e6), 0.95) },
    repeat: { p50WallMs: percentile(repeat.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(repeat.map((row) => row.wallNs / 1e6), 0.95) },
    cpu: { totalUs: rows.reduce((sum, row) => sum + row.cpuUs, 0), unit: 'microseconds' },
    ram: { maxRssBytes: Math.max(...rows.map((row) => row.maxRssBytes)), unit: 'bytes' },
  };
}
const output = process.argv[2]; if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`); else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
