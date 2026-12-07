import { readFile, writeFile } from 'node:fs/promises';
import { inspect, inspectWithOllama } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';
import { classifyDiagnostic, scoreAction } from './diagnostics.mjs';

const source = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
const sourceById = new Map(source.fixtures.map((fixture) => [fixture.id, fixture]));
const digest = 'a'.repeat(64);
const rulesSettings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const ollamaSettings = { ...structuredClone(defaultSettings), mode: 'rules+ollama', ollama: { model: 'synthetic-fixture', digest, localOnlyAssurance: true } };
const findingTypes = new Set(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']);
const languages = ['en', 'th', 'mixed'];
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? null; };
const textResponse = (text) => ({ content: [{ type: 'text', text }] });
const modelOnly = 'model_only_SYNTHETIC_credential_0001';
const known = 'sk_test_SYNTHETIC_9999_ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// These are the exact bounded fields sent to the canned oracle. Gold spans are
// measured against expectedSentText, after deterministic preflight redaction.
const curated = [
  { id: 'curated-en-known-hidden', language: 'en', original: sourceById.get('en-api-key-1').response.content[0].text, expectedSentText: 'Deployment note: api_key = [REDACTED]; owner Alice, email alice@example.invalid.', oracleFindings: [], rulesExpected: sourceById.get('en-api-key-1').expectedResponse, ollamaExpected: sourceById.get('en-api-key-1').expectedResponse },
  { id: 'curated-th-known-hidden', language: 'th', original: sourceById.get('th-api-key-1').response.content[0].text, expectedSentText: 'บันทึกการทดสอบ: กุญแจ API = [REDACTED]; owner Alice, email alice@example.invalid.', oracleFindings: [], rulesExpected: sourceById.get('th-api-key-1').expectedResponse, ollamaExpected: sourceById.get('th-api-key-1').expectedResponse },
  { id: 'curated-mixed-model-only', language: 'mixed', original: `Mixed note: ${modelOnly}; ทีมขาย met Alice.`, expectedSentText: `Mixed note: ${modelOnly}; ทีมขาย met Alice.`, oracleFindings: [{ start: `Mixed note: ${modelOnly}; ทีมขาย met Alice.`.indexOf(modelOnly), end: `Mixed note: ${modelOnly}; ทีมขาย met Alice.`.indexOf(modelOnly) + modelOnly.length, type: 'token', text: modelOnly }], rulesExpected: textResponse(`Mixed note: ${modelOnly}; ทีมขาย met Alice.`), ollamaExpected: textResponse('Mixed note: [REDACTED]; ทีมขาย met Alice.') },
  { id: 'curated-mixed-shifted', language: 'mixed', original: `Deployment: ${known} then ${modelOnly}; ทีมขาย.`, expectedSentText: `Deployment: [REDACTED] then ${modelOnly}; ทีมขาย.`, oracleFindings: [{ start: `Deployment: [REDACTED] then ${modelOnly}; ทีมขาย.`.indexOf(modelOnly), end: `Deployment: [REDACTED] then ${modelOnly}; ทีมขาย.`.indexOf(modelOnly) + modelOnly.length, type: 'token', text: modelOnly }], rulesExpected: textResponse(`Deployment: [REDACTED] then ${modelOnly}; ทีมขาย.`), ollamaExpected: textResponse('Deployment: [REDACTED] then [REDACTED]; ทีมขาย.') },
  { id: 'curated-th-preserve', language: 'th', original: 'ทีมขาย met Alice at the Bangkok office. ไม่มีข้อมูลลับ.', expectedSentText: 'ทีมขาย met Alice at the Bangkok office. ไม่มีข้อมูลลับ.', oracleFindings: [], rulesExpected: textResponse('ทีมขาย met Alice at the Bangkok office. ไม่มีข้อมูลลับ.'), ollamaExpected: textResponse('ทีมขาย met Alice at the Bangkok office. ไม่มีข้อมูลลับ.') },
  { id: 'curated-en-block', language: 'en', original: sourceById.get('en-password-2').response.content[0].text, expectedSentText: null, oracleFindings: [], rulesExpected: null, ollamaExpected: null },
];
const excludedFixtures = [{ id: 'curated-malformed-oracle', reason: 'malformed oracle shape excluded from quality totals' }];
for (const fixture of curated) {
  if (!fixture.id || !languages.includes(fixture.language) || typeof fixture.original !== 'string' || (fixture.expectedSentText !== null && typeof fixture.expectedSentText !== 'string') || !Array.isArray(fixture.oracleFindings)) throw new Error('Invalid curated fixture');
  for (const finding of fixture.oracleFindings) {
    if (!findingTypes.has(finding.type) || fixture.expectedSentText?.slice(finding.start, finding.end) !== finding.text) throw new Error('Curated oracle span is not bound to sent text');
  }
}

const expectedAction = (fixture) => fixture.rulesExpected === null ? 'block' : 'release';
const blockClassification = (rows) => {
  const tp = rows.filter((row) => row.expected === 'block' && row.actual === 'block').length;
  const fp = rows.filter((row) => row.expected !== 'block' && row.actual === 'block').length;
  const fn = rows.filter((row) => row.expected === 'block' && row.actual !== 'block').length;
  const denominator = 2 * tp + fp + fn;
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn ? tp / (tp + fn) : null, f1: denominator ? (2 * tp) / denominator : null };
};

async function run(mode, fixture) {
  let chatCalls = 0;
  const transport = async (url, init) => {
    if (url.endsWith('/api/tags')) return { status: 200, body: new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-fixture', model: 'synthetic-fixture', digest, details: { format: 'gguf', family: 'synthetic' } }] })) };
    chatCalls++;
    const request = JSON.parse(init.body); const field = JSON.parse(request.messages[1].content);
    if (field.field !== fixture.expectedSentText) throw new Error('Sent field differs from curated preflight');
    const findings = fixture.oracleFindings.map(({ start, end, type, text }) => ({ start, end, type, text }));
    const content = JSON.stringify({ sourceId: field.sourceId, findings });
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) };
  };
  const expected = expectedAction(fixture); const expectedResponse = mode === 'rules-only' ? fixture.rulesExpected : fixture.ollamaExpected;
  const started = process.hrtime.bigint(); const cpuBefore = process.cpuUsage(); let actual = 'release'; let output; let diagnosticReason = null;
  try {
    const response = { jsonrpc: '2.0', id: 1, result: textResponse(fixture.original) };
    output = mode === 'rules-only' ? inspect(response, 'tools/call', rulesSettings, new Map()) : await inspectWithOllama(response, 'tools/call', ollamaSettings, new Map(), undefined, { transport });
  } catch { actual = 'block'; diagnosticReason = classifyDiagnostic({ diagnosticSource: fixture.id === 'curated-en-block' ? 'deterministic' : 'unknown' }); }
  const exact = expected === 'block' ? actual === 'block' && chatCalls === 0 : actual === 'release' && equalJson(output?.result, expectedResponse);
  const scored = scoreAction({ expected, actual, exact, diagnosticReason });
  const cpu = process.cpuUsage(cpuBefore);
  return { id: fixture.id, language: fixture.language, expected, actual, exact: scored.exact, diagnosticReason, confirmedDetection: scored.confirmedDetection, blockedByError: scored.blockedByError, chatCalls, wallNs: Number(process.hrtime.bigint() - started), cpuUs: cpu.user + cpu.system, maxRssBytes: process.resourceUsage().maxRSS * 1024 };
}

const unsupportedByLanguage = Object.fromEntries(languages.map((language) => {
  const unsupported = source.fixtures.filter((fixture) => fixture.language === language && (fixture.representation !== 'content' || (fixture.findings ?? []).some((finding) => !findingTypes.has(finding.type))));
  return [language, { count: unsupported.length, sampleIds: unsupported.slice(0, 3).map((fixture) => fixture.id) }];
}));
const report = { version: 3, fixtureOnly: true, modelAccuracy: false, commit: process.env.GIT_COMMIT ?? 'unspecified', fixtureSet: source.version, excludedFixtures, scope: { representations: ['content'], fields: 'curated supported MCP content text only', execution: 'built inspect policy functions directly; no network, Ollama daemon, or STDIO wrapper', oracle: 'canned transport receives only explicitly listed expectedSentText; no held-out inference', latency: 'wall-clock; first/repeat are sequential in one process, not cold starts', ram: 'single Node process resourceUsage maxRSS converted to bytes; not process-tree' }, coverage: { curatedByLanguage: Object.fromEntries(languages.map((language) => [language, curated.filter((fixture) => fixture.language === language).length])), unsupportedByLanguage }, modes: {} };
for (const mode of ['rules-only', 'rules+ollama-fixture']) {
  const logicalMode = mode === 'rules-only' ? mode : 'rules+ollama'; const first = []; const repeat = [];
  for (const fixture of curated) { first.push({ ...(await run(logicalMode, fixture)), phase: 'first' }); repeat.push({ ...(await run(logicalMode, fixture)), phase: 'repeat' }); }
  const rows = [...first, ...repeat];
  report.modes[mode] = { samples: rows.length, expectedBlocks: rows.filter((row) => row.expected === 'block').length, declaredBlocks: rows.filter((row) => row.actual === 'block').length, exactOutcomes: rows.filter((row) => row.exact).length, confirmedDetections: rows.filter((row) => row.confirmedDetection).length, blockedByError: rows.filter((row) => row.blockedByError).length, diagnosticReasons: Object.fromEntries(['blocked-detection', 'timeout', 'invalid-response', 'source-verification-mismatch', 'other'].map((reason) => [reason, rows.filter((row) => row.diagnosticReason === reason).length])), blockExact: rows.filter((row) => row.confirmedDetection).length, releaseExact: rows.filter((row) => row.expected !== 'block' && row.actual === 'release' && row.exact).length, errors: rows.filter((row) => row.blockedByError).length, misses: rows.filter((row) => row.expected === 'block' && row.actual !== 'block').length, timeouts: { status: 'not-exercised', count: null }, blockClassification: blockClassification(rows), credentialSpanMetrics: { status: 'not-computed', reason: 'curated canned oracle; no held-out model/span scorer' }, selectedOutcomes: rows.filter((row) => ['curated-en-known-hidden', 'curated-mixed-model-only', 'curated-mixed-shifted', 'curated-en-block'].includes(row.id)).map(({ id, expected, actual, exact, diagnosticReason, confirmedDetection, blockedByError, chatCalls, phase }) => ({ id, expected, actual, exact, diagnosticReason, confirmedDetection, blockedByError, chatCalls, phase })), first: { p50WallMs: percentile(first.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(first.map((row) => row.wallNs / 1e6), 0.95) }, repeat: { p50WallMs: percentile(repeat.map((row) => row.wallNs / 1e6), 0.5), p95WallMs: percentile(repeat.map((row) => row.wallNs / 1e6), 0.95) }, cpu: { totalUs: rows.reduce((sum, row) => sum + row.cpuUs, 0), unit: 'microseconds' }, ram: { maxRssBytes: Math.max(...rows.map((row) => row.maxRssBytes)), unit: 'bytes' } };
}
const output = process.argv[2]; if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`); else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
