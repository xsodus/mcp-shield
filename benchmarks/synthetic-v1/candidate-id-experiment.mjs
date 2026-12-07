#!/usr/bin/env node
// Hermetic research harness for deterministic candidate enumeration. This file
// is intentionally outside dist/ and is not part of the shipped CLI.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { inspect } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';
import { scanKnown } from '../../dist/scanner/known.js';

const source = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
const sourceById = new Map(source.fixtures.map(fixture => [fixture.id, fixture]));
const frozenPlan = Object.freeze([
  ['en-api-key-1', 'en', 'redact'], ['th-api-key-1', 'th', 'redact'], ['mixed-api-key-1', 'mixed', 'redact'],
  ['en-jwt-2', 'en', 'redact'], ['th-token-1', 'th', 'redact'], ['mixed-token-1', 'mixed', 'redact'],
  ['clean-05', 'th', 'preserve'], ['clean-09', 'mixed', 'preserve'], ['en-password-2', 'en', 'block'],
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

function enumerateCandidates(text) {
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

function deterministicFindings(text) {
  try { return scanKnown(text); } catch { return []; }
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

function applyAdditionalRedactions(outputText, originalText, deterministic, spans) {
  const additions = spans.filter(span => !deterministic.some(finding => span.start < finding.end && span.end > finding.start));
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

function cannedCandidateClassifier({ fieldId, text, candidates }, findings, fault = 'none') {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxFieldBytes || findings.some(finding => text.includes(finding.text))) throw new Error('unsafe-classifier-context');
  const gold = new Set(findings.map(finding => `${finding.start}:${finding.end}`));
  const verdicts = candidates.map(candidate => ({ candidateId: candidate.id, action: gold.has(`${candidate.start}:${candidate.end}`) ? 'redact' : 'preserve' }));
  if (fault === 'duplicate' && verdicts.length) verdicts.push(verdicts[0]);
  if (fault === 'missing') verdicts.pop();
  if (fault === 'unknown') verdicts[0] = { candidateId: 'candidate-unknown', action: 'redact' };
  if (fault === 'malformed') return { fieldId, verdicts: [{ candidateId: 1, action: 'redact', extra: 'x' }] };
  return { fieldId, verdicts };
}

function runRules(fixture) {
  const response = { jsonrpc: '2.0', id: 1, result: textResponse(fixture.text) };
  try {
    const output = inspect(response, 'tools/call', rulesSettings, new Map());
    return { action: 'release', output, deterministic: deterministicFindings(fixture.text) };
  } catch {
    return { action: 'block', output: null, deterministic: [] };
  }
}

function evaluateCase(fixture, fault = 'none') {
  const expected = fixture.expectedAction;
  const rules = runRules(fixture);
  const deterministic = rules.deterministic;
  const candidates = enumerateCandidates(fixture.text);
  const context = replaceWithIds(fixture.text, candidates);
  if (context.includes(fixture.findings[0]?.text ?? '\u0000')) throw new Error('candidate context contains source value');
  const gold = fixture.findings;
  const baseText = rules.output?.result?.content?.[0]?.text;
  const spanAction = rules.action === 'block' ? 'block' : 'release';
  const spanText = spanAction === 'release' ? applyAdditionalRedactions(baseText, fixture.text, deterministic, gold) : null;
  const candidateStart = process.hrtime.bigint();
  let candidateAction = rules.action; let candidateText = baseText; let failure = null; let verdicts = [];
  if (rules.action === 'release') {
    try {
      const raw = cannedCandidateClassifier({ fieldId: `${fixture.id}:content-0`, text: context, candidates }, gold, fault);
      verdicts = strictVerdicts(raw, `${fixture.id}:content-0`, candidates);
      candidateText = applyAdditionalRedactions(baseText, fixture.text, deterministic, verdicts.filter(v => v.action === 'redact').map(v => ({ ...v.candidate, text: fixture.text.slice(v.candidate.start, v.candidate.end) })));
    } catch (error) { candidateAction = 'blocked-by-error'; failure = error.message; candidateText = null; }
  }
  const candidateMs = Number(process.hrtime.bigint() - candidateStart) / 1e6;
  const expectedText = fixture.expectedResponse?.content?.[0]?.text;
  const exact = value => expected === 'block' ? value.action === 'block' : value.action === 'release' && equalJson(value.text, expectedText);
  const covered = candidates.filter(candidate => gold.some(finding => finding.start === candidate.start && finding.end === candidate.end)).length;
  return {
    id: fixture.id, language: fixture.language, expected, rules: { action: rules.action, exact: expected === 'block' ? rules.action === 'block' : rules.action === 'release' && equalJson(rules.output?.result, fixture.expectedResponse) },
    modelSpan: { action: spanAction, exact: expected === 'block' ? spanAction === 'block' : equalJson(spanText, expectedText) },
    candidateId: { action: candidateAction, exact: exact({ action: candidateAction, text: candidateText }), failure, candidateCount: candidates.length, candidateGoldCoverage: covered, classifierContextBytes: Buffer.byteLength(context, 'utf8'), classifierVerdictCount: verdicts.length },
    expectedGoldSpans: gold.length, wallMs: +candidateMs.toFixed(3),
  };
}

function summarize(rows) {
  const releaseRows = rows.filter(row => row.expected === 'redact' || row.expected === 'preserve');
  const blockRows = rows.filter(row => row.expected === 'block');
  const falseNegatives = rows.filter(row => row.expected === 'redact' && row.candidateId.action === 'release' && !row.candidateId.exact).length;
  const falsePositives = rows.filter(row => row.expected === 'preserve' && row.candidateId.action === 'release' && !row.candidateId.exact).length;
  const operationalBlocks = rows.filter(row => row.candidateId.action === 'block' || row.candidateId.action === 'blocked-by-error').length;
  return { samples: rows.length, releaseSamples: releaseRows.length, blockSamples: blockRows.length, exactActions: rows.filter(row => row.candidateId.exact).length, falseNegatives, falsePositives, operationalBlocks, noResultBlocks: rows.filter(row => row.candidateId.action === 'blocked-by-error').length, candidateFailures: rows.filter(row => row.candidateId.failure !== null).length };
}

export async function runExperiment({ fault = 'none' } = {}) {
  const cases = selectedCases();
  const rows = cases.map(fixture => evaluateCase(fixture, fault));
  const goldByStratum = new Map();
  for (const fixture of cases) for (const finding of fixture.findings) {
    const key = `${fixture.language}:${fixture.expectedAction}`; const entry = goldByStratum.get(key) ?? { reachable: 0, total: 0 }; entry.total += 1; goldByStratum.set(key, entry);
    if (enumerateCandidates(fixture.text).some(candidate => candidate.start === finding.start && candidate.end === finding.end)) entry.reachable += 1;
  }
  const allGold = [...goldByStratum.values()].reduce((sum, value) => sum + value.total, 0);
  const reachable = [...goldByStratum.values()].reduce((sum, value) => sum + value.reachable, 0);
  const wall = rows.map(row => row.wallMs).sort((a, b) => a - b);
  const percentile = p => wall[Math.min(wall.length - 1, Math.ceil(wall.length * p) - 1)] ?? null;
  return { version: 1, experiment: 'candidate-id-hermetic', fixtureOnly: true, modelAccuracy: false, trial: { fixtureSet: source.version, frozen: true, caseIds: cases.map(fixture => fixture.id), languages: ['en', 'th', 'mixed'], heldOut: 'No tuning or discovery changes are made from this fixed evaluation subset.' }, candidateEnumeration: { boundaryPolicy: 'bounded exact UTF-16 spans from deterministic token-shaped candidates; candidate IDs are per-field opaque IDs and never coordinates', maxCandidates, maxCandidateTextBytes, context: 'candidate values are replaced by IDs before the canned classifier sees the field; source values are never sent or reported' }, candidateRecallCeiling: { reachable, goldSpans: allGold, ratio: allGold ? reachable / allGold : null, byStratum: Object.fromEntries([...goldByStratum.entries()].map(([key, value]) => [key, { ...value, ratio: value.total ? value.reachable / value.total : null }])) }, modes: { rulesOnly: { ...summarize(rows), exactActions: rows.filter(row => row.rules.exact).length }, modelSpanCanned: { ...summarize(rows), exactActions: rows.filter(row => row.modelSpan.exact).length, note: 'Existing fixture gold spans applied after deterministic preflight; canned comparison only.' }, candidateIdCanned: summarize(rows) }, operational: { firstP50Ms: percentile(.5), firstP95Ms: percentile(.95), unit: 'milliseconds; harness process only', timeouts: 'not exercised', externalCalls: false }, rows };
}

const main = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (main) {
  const output = process.argv[2];
  if (process.argv.length > 3 || output?.startsWith('-')) { console.error('Usage: node benchmarks/synthetic-v1/candidate-id-experiment.mjs [OUTPUT.json]'); process.exit(2); }
  const report = await runExperiment();
  if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
