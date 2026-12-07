#!/usr/bin/env node
// Hermetic research harness for deterministic candidate enumeration. This file
// is intentionally outside dist/ and is not part of the shipped CLI.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { inspect } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';
import { scanKnown } from '../../dist/scanner/known.js';

const fixtureRaw = await readFile(new URL('./fixtures.json', import.meta.url));
const fixtureSha256 = createHash('sha256').update(fixtureRaw).digest('hex');
const source = JSON.parse(fixtureRaw);
const sourceById = new Map(source.fixtures.map(fixture => [fixture.id, fixture]));
const frozenPlan = Object.freeze([
  ['en-api-key-1', 'en', 'redact'], ['th-api-key-1', 'th', 'redact'], ['mixed-api-key-1', 'mixed', 'redact'],
  ['en-jwt-2', 'en', 'redact'], ['th-token-1', 'th', 'redact'], ['mixed-token-1', 'mixed', 'redact'],
  ['clean-05', 'th', 'preserve'], ['clean-09', 'mixed', 'preserve'], ['en-password-2', 'en', 'block'], ['en-custom-credential-2', 'en', 'block'],
].map(([id, language, expectedAction]) => Object.freeze({ id, language, expectedAction })));
const maxCandidates = 64;
const maxCandidateTextBytes = 256;
const maxFieldBytes = 65536;
const candidatePattern = /(?<![\p{L}\p{N}_])[\p{L}\p{N}][\p{L}\p{N}_~./+=:-]{7,}(?![\p{L}\p{N}_])/gu;
const rulesSettings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const textResponse = text => ({ content: [{ type: 'text', text }] });

function selectedCases() {
  return frozenPlan.map(plan => {
    const fixture = sourceById.get(plan.id);
    if (!fixture || fixture.language !== plan.language || fixture.expectedAction !== plan.expectedAction || fixture.representation !== 'content') throw new Error(`Frozen case changed: ${plan.id}`);
    const text = fixture.response.content?.[0]?.text;
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxFieldBytes) throw new Error(`Unsupported frozen case: ${plan.id}`);
    const findings = (fixture.findings ?? []).filter(finding => finding.path === '/content/0/text').map(({ start, end, type, text: findingText }) => ({ start, end, type, text: findingText }));
    return { ...plan, fixture, text, findings, expectedResponse: fixture.expectedResponse };
  });
}

export function enumerateCandidates(text) {
  if (Buffer.byteLength(text, 'utf8') > maxFieldBytes) throw new Error('field-cap');
  const candidates = [];
  for (const match of text.matchAll(candidatePattern)) {
    if (match.index === undefined) continue;
    const candidateText = match[0];
    if (Buffer.byteLength(candidateText, 'utf8') > maxCandidateTextBytes) continue;
    candidates.push({ id: `candidate-${candidates.length + 1}`, start: match.index, end: match.index + candidateText.length });
    if (candidates.length >= maxCandidates) throw new Error('candidate-cap');
  }
  return candidates;
}

function deterministicScan(text) {
  try { return { findings: scanKnown(text), blocked: false, operationalError: false }; }
  catch { return { findings: [], blocked: false, operationalError: true }; }
}

export function residualGoldSpans(gold, deterministic) {
  return gold.filter(finding => !deterministic.some(known => known.start <= finding.start && known.end >= finding.end));
}

function replaceWithIds(text, candidates) {
  let safe = text;
  for (const candidate of [...candidates].sort((a, b) => b.start - a.start)) safe = `${safe.slice(0, candidate.start)}${candidate.id}${safe.slice(candidate.end)}`;
  return safe;
}

function mapOffset(offset, deterministic) {
  let mapped = offset;
  for (const finding of deterministic) {
    if (finding.end <= offset) mapped += '[REDACTED]'.length - (finding.end - finding.start);
  }
  return mapped;
}

export function countExactReachable(candidates, spans) {
  return spans.filter(span => candidates.some(candidate => candidate.start === span.start && candidate.end === span.end)).length;
}

export function applyAdditionalRedactions(outputText, originalText, deterministic, spans) {
  for (const span of spans) {
    const overlap = deterministic.find(finding => span.start < finding.end && span.end > finding.start);
    if (overlap && (span.start !== overlap.start || span.end !== overlap.end)) throw new Error('span-overlap');
  }
  const additions = spans.filter(span => !deterministic.some(finding => span.start === finding.start && span.end === finding.end));
  let safe = outputText;
  for (const span of [...additions].sort((a, b) => b.start - a.start)) {
    const start = mapOffset(span.start, deterministic); const end = mapOffset(span.end, deterministic);
    if (originalText.slice(span.start, span.end) !== span.text || safe.slice(start, end) !== span.text) throw new Error('candidate span is not source-bound');
    safe = `${safe.slice(0, start)}[REDACTED]${safe.slice(end)}`;
  }
  return safe;
}

function strictVerdicts(raw, fieldId, candidates) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 2 || raw.fieldId !== fieldId || !Array.isArray(raw.verdicts) || raw.verdicts.length !== candidates.length) throw new Error('invalid-verdict');
  const allowed = new Map(candidates.map(candidate => [candidate.id, candidate]));
  const seen = new Set(); const verdicts = [];
  for (const verdict of raw.verdicts) {
    if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict) || Object.keys(verdict).length !== 2 || typeof verdict.candidateId !== 'string' || !['redact', 'preserve'].includes(verdict.action) || !allowed.has(verdict.candidateId) || seen.has(verdict.candidateId)) throw new Error('invalid-verdict');
    seen.add(verdict.candidateId); verdicts.push({ candidate: allowed.get(verdict.candidateId), action: verdict.action });
  }
  if (seen.size !== candidates.length) throw new Error('invalid-verdict');
  return verdicts;
}

function makeCannedCandidateClassifier(oracle, fault = 'none') {
  return request => {
    if (!request || typeof request !== 'object' || Array.isArray(request) || Object.keys(request).length !== 3 ||
        typeof request.fieldId !== 'string' || typeof request.context !== 'string' || Buffer.byteLength(request.context, 'utf8') > maxFieldBytes ||
        !Array.isArray(request.candidateIds) || request.candidateIds.length > maxCandidates || request.candidateIds.some(id => typeof id !== 'string')) throw new Error('unsafe-classifier-context');
    const verdicts = request.candidateIds.map(candidateId => ({ candidateId, action: oracle.get(candidateId) ?? 'preserve' }));
  if (fault === 'duplicate' && verdicts.length) verdicts.push(verdicts[0]);
  if (fault === 'conflict' && verdicts.length) verdicts.push({ ...verdicts[0], action: verdicts[0].action === 'redact' ? 'preserve' : 'redact' });
  if (fault === 'missing') verdicts.pop();
  if (fault === 'unknown') verdicts[0] = { candidateId: 'candidate-unknown', action: 'redact' };
    if (fault === 'malformed') return { fieldId: request.fieldId, verdicts: [{ candidateId: 1, action: 'redact', extra: 'x' }] };
    return { fieldId: request.fieldId, verdicts };
  };
}

function runRules(fixture) {
  const response = { jsonrpc: '2.0', id: 1, result: textResponse(fixture.text) };
  const scan = deterministicScan(fixture.text);
  try {
    const output = inspect(response, 'tools/call', rulesSettings, new Map());
    return { action: 'release', output, deterministic: scan.findings };
  } catch {
    return { action: scan.blocked ? 'block' : 'blocked-by-error', output: null, deterministic: scan.findings, operationalError: scan.operationalError };
  }
}

function evaluateCase(fixture, fault = 'none', injectedClassifier) {
  const expected = fixture.expectedAction;
  const rules = runRules(fixture);
  const gold = fixture.findings;
  const baseText = rules.output?.result?.content?.[0]?.text;
  const spanActionInitial = expected === 'block' ? 'block' : rules.action === 'block' ? 'block' : 'release';
  const deterministic = rules.deterministic;
  let spanAction = spanActionInitial; let spanText = null; let spanFailure = null;
  try { if (spanAction === 'release') spanText = applyAdditionalRedactions(baseText, fixture.text, deterministic, gold); }
  catch { spanAction = 'blocked-by-error'; spanFailure = 'span-verification-failure'; }
  const mode = (action, text, exact) => ({ action, exact, leaked: typeof text === 'string' && gold.some(finding => text.includes(finding.text)), changed: typeof text === 'string' && text !== fixture.text });
  const rulesMode = mode(rules.action, baseText, expected === 'block' ? rules.action === 'block' : rules.action === 'release' && equalJson(rules.output?.result, fixture.expectedResponse));
  const spanMode = mode(spanAction, spanText, expected === 'block' ? spanAction === 'block' : equalJson(spanText, fixture.expectedResponse?.content?.[0]?.text));
  if (rules.action === 'block' || rules.action === 'blocked-by-error') {
    return { id: fixture.id, language: fixture.language, expected, rules: rulesMode, modelSpan: spanMode,
      candidateId: { action: rules.action, exact: expected === rules.action, failure: rules.action === 'blocked-by-error' ? 'rules-failure' : null, candidateCount: 0, candidateGoldCoverage: 0, unresolvedCandidateCoverage: 0, classifierContextBytes: 0, classifierVerdictCount: 0 }, expectedGoldSpans: gold.length, unresolvedGoldSpans: 0, wallMs: 0, spanFailure };
  }
  let candidates = []; let context = ''; let candidateAction = 'release'; let candidateText = null; let failure = null; let verdicts = [];
  const candidateStart = process.hrtime.bigint();
  try {
    candidates = enumerateCandidates(fixture.text);
    context = replaceWithIds(fixture.text, candidates);
    if (gold.some(finding => context.includes(finding.text)) || deterministic.some(finding => context.includes(finding.text))) throw new Error('unsafe-classifier-context');
    const oracle = new Map(candidates.map(candidate => [candidate.id, gold.some(finding => finding.start === candidate.start && finding.end === candidate.end) ? 'redact' : 'preserve']));
    const classify = injectedClassifier ?? makeCannedCandidateClassifier(oracle, fault);
    const request = { fieldId: `${fixture.id}:content-0`, context, candidateIds: candidates.map(candidate => candidate.id) };
    const raw = classify(request);
    verdicts = strictVerdicts(raw, request.fieldId, candidates);
    candidateText = applyAdditionalRedactions(baseText, fixture.text, deterministic, verdicts.filter(v => v.action === 'redact').map(v => ({ ...v.candidate, text: fixture.text.slice(v.candidate.start, v.candidate.end) })));
  } catch {
    candidateAction = 'blocked-by-error'; failure = 'invalid-or-unavailable-verdict';
  }
  const candidateMs = Number(process.hrtime.bigint() - candidateStart) / 1e6;
  const unresolved = residualGoldSpans(gold, deterministic);
  const covered = countExactReachable(candidates, gold); const unresolvedCovered = countExactReachable(candidates, unresolved);
  const candidateMode = mode(candidateAction, candidateText, expected === 'block' ? candidateAction === 'block' : candidateAction === 'release' && equalJson(candidateText, fixture.expectedResponse?.content?.[0]?.text));
  return {
    id: fixture.id, language: fixture.language, expected, rules: rulesMode, modelSpan: { ...spanMode, failure: spanFailure }, candidateId: { ...candidateMode, failure, candidateCount: candidates.length, candidateGoldCoverage: covered, unresolvedCandidateCoverage: unresolvedCovered, classifierContextBytes: Buffer.byteLength(context, 'utf8'), classifierVerdictCount: verdicts.length },
    expectedGoldSpans: gold.length, unresolvedGoldSpans: unresolved.length, wallMs: +candidateMs.toFixed(3),
  };
}

function summarize(rows, modeName) {
  const releaseRows = rows.filter(row => row.expected === 'redact' || row.expected === 'preserve');
  const blockRows = rows.filter(row => row.expected === 'block');
  const modes = rows.map(row => row[modeName]);
  const operationalBlocks = modes.filter(mode => mode.action === 'block' || mode.action === 'blocked-by-error').length;
  return { samples: rows.length, releaseSamples: releaseRows.length, blockSamples: blockRows.length, exactActions: modes.filter(mode => mode.exact).length,
    mismatches: modes.filter(mode => !mode.exact).length, goldExposed: modes.filter(mode => mode.leaked).length,
    falseNegatives: rows.filter((row, index) => row.expected === 'redact' && modes[index].action === 'release' && modes[index].leaked).length,
    falsePositives: rows.filter((row, index) => row.expected === 'preserve' && modes[index].action === 'release' && modes[index].changed).length,
    operationalBlocks, unexpectedBlocks: rows.filter((row, index) => row.expected !== 'block' && (modes[index].action === 'block' || modes[index].action === 'blocked-by-error')).length,
    unexpectedReleases: rows.filter((row, index) => row.expected === 'block' && modes[index].action === 'release').length,
    expectedBlocks: rows.filter(row => row.expected === 'block').length, expectedBlockExact: rows.filter((row, index) => row.expected === 'block' && modes[index].action === 'block' && modes[index].exact).length,
    noResultBlocks: modes.filter(mode => mode.action === 'blocked-by-error').length, harnessFailures: modes.filter(mode => mode.action === 'blocked-by-error').length };
}

export async function runExperiment({ fault = 'none', classifier } = {}) {
  const cases = selectedCases();
  const rows = cases.map(fixture => evaluateCase(fixture, fault, classifier));
  const goldByStratum = new Map();
  for (const fixture of cases) {
    const key = `${fixture.language}:${fixture.expectedAction}`; const entry = goldByStratum.get(key) ?? { reachable: 0, annotatedTotal: 0, measured: 0, unmeasured: 0 }; goldByStratum.set(key, entry);
    entry.annotatedTotal += fixture.findings.length;
    try { const candidates = enumerateCandidates(fixture.text); entry.measured += fixture.findings.length; entry.reachable += countExactReachable(candidates, fixture.findings); }
    catch { entry.unmeasured += fixture.findings.length; }
  }
  const allGold = [...goldByStratum.values()].reduce((sum, value) => sum + value.annotatedTotal, 0);
  const measuredGold = [...goldByStratum.values()].reduce((sum, value) => sum + value.measured, 0);
  const unmeasuredGold = [...goldByStratum.values()].reduce((sum, value) => sum + value.unmeasured, 0);
  const reachable = [...goldByStratum.values()].reduce((sum, value) => sum + value.reachable, 0);
  const wall = rows.map(row => row.wallMs).sort((a, b) => a - b);
  const percentile = p => wall[Math.min(wall.length - 1, Math.ceil(wall.length * p) - 1)] ?? null;
  const rawCeiling = Object.fromEntries([...goldByStratum.entries()].map(([key, value]) => [key, { ...value, ratio: value.unmeasured ? null : value.annotatedTotal ? value.reachable / value.annotatedTotal : null, ratioMeasuredOnly: value.measured ? value.reachable / value.measured : null }]));
  const postRulesRows = rows.filter(row => row.rules.action === 'release');
  const postRulesGold = postRulesRows.reduce((sum, row) => sum + row.unresolvedGoldSpans, 0);
  const postRulesReachable = postRulesRows.filter(row => row.unresolvedGoldSpans > 0).reduce((sum, row) => sum + row.candidateId.unresolvedCandidateCoverage, 0);
  return { version: 1, experiment: 'candidate-id-hermetic', fixtureOnly: true, modelAccuracy: false,
    trial: { fixtureSet: source.version, fixtureSha256, frozen: true, caseIds: cases.map(fixture => fixture.id), languages: ['en', 'th', 'mixed'], eligibility: { rulesProtectedAllSelected: postRulesGold === 0, postRulesUnresolvedCases: postRulesRows.filter(row => row.unresolvedGoldSpans > 0).map(row => row.id), coverageOnlyCases: rows.filter(row => row.expected === 'block' && row.rules.action === 'release').map(row => row.id) }, heldOut: 'No tuning or discovery changes are made from this fixed evaluation subset.' },
    candidateEnumeration: { boundaryPolicy: 'bounded exact UTF-16 spans from deterministic token-shaped candidates; candidate IDs are per-field opaque IDs and never coordinates', maxCandidates, maxCandidateTextBytes, context: 'classifier receives only fieldId, bounded masked context, and opaque candidateIds; source values, coordinates, and gold structures never cross the seam' },
    candidateRecallCeiling: { rawAll: { reachable, annotatedTotal: allGold, measured: measuredGold, unmeasured: unmeasuredGold, ratio: unmeasuredGold ? null : allGold ? reachable / allGold : null, ratioMeasuredOnly: measuredGold ? reachable / measuredGold : null, byStratum: rawCeiling }, postRulesUnresolved: { reachable: postRulesReachable, annotatedTotal: postRulesGold, ratio: postRulesGold ? postRulesReachable / postRulesGold : null, note: 'Only annotated spans unresolved after deterministic Rules-only preflight are eligible for added-coverage measurement.' } },
    modes: { rulesOnly: summarize(rows, 'rules'), modelSpanGoldUpperBound: { ...summarize(rows, 'modelSpan'), note: 'Existing fixture gold spans applied after deterministic preflight; this is a gold-span upper-bound comparator, not a model run.' }, candidateIdCanned: summarize(rows, 'candidateId') },
    operational: { firstP50Ms: percentile(.5), firstP95Ms: percentile(.95), unit: 'milliseconds; harness process only', timeouts: 'not exercised', externalCalls: false }, rows };
}

const main = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (main) {
  const output = process.argv[2];
  if (process.argv.length > 3 || output?.startsWith('-')) { console.error('Usage: node benchmarks/synthetic-v1/candidate-id-experiment.mjs [OUTPUT.json]'); process.exit(2); }
  const report = await runExperiment();
  if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
