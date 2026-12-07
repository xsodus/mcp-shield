#!/usr/bin/env node
// Benchmark-only comparison harness. It is not part of the shipped CLI.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { inspect, inspectWithOllama } from '../../dist/policy/response.js';
import { defaultSettings } from '../../dist/storage/state.js';
import { expectedFixtureSha256 } from './heldout-v1/validate.mjs';
import { checkOllamaReadiness } from '../../dist/inference/ollama-readiness.js';
import { requestBoundFindings } from '../../dist/inference/ollama.js';

const MODEL = 'qwen2.5:1.5b';
const DIGEST = '65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b';
const SEED = 0x5eed120;
const maxCandidates = 64;
const candidatePattern = /(?<![\p{L}\p{N}_])[\p{L}\p{N}][\p{L}\p{N}_~./+=:-]{7,}(?![\p{L}\p{N}_])/gu;
const sourceRaw = await readFile(new URL('./heldout-v1/fixtures.json', import.meta.url));
const corpus = JSON.parse(sourceRaw);
const corpusSha256 = createHash('sha256').update(sourceRaw).digest('hex');
if (corpusSha256 !== expectedFixtureSha256) throw new Error('held-out corpus bytes changed');
const rulesSettings = { ...structuredClone(defaultSettings), mode: 'rules-only', ollama: null };
const ollamaSettings = { ...structuredClone(defaultSettings), mode: 'rules+ollama', ollama: { model: MODEL, digest: DIGEST, localOnlyAssurance: true } };
const textResponse = text => ({ content: [{ type: 'text', text }] });
const equalJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function random(seed) {
  let value = seed >>> 0;
  return () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 0x100000000; };
}
function shuffled(cases, seed) {
  const output = [...cases]; const next = random(seed);
  for (let i = output.length - 1; i > 0; i -= 1) { const j = Math.floor(next() * (i + 1)); [output[i], output[j]] = [output[j], output[i]]; }
  return output;
}
function percentile(values, p) { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? null; }
export function candidatesFor(text) {
  const candidates = [];
  for (const match of text.matchAll(candidatePattern)) {
    if (match.index === undefined) continue;
    let start = match.index; let candidateText = match[0];
    const assignment = candidateText.lastIndexOf('=');
    if (assignment >= 0) { start += assignment + 1; candidateText = candidateText.slice(assignment + 1); }
    candidates.push({ id: `candidate-${candidates.length + 1}`, start, end: start + candidateText.length, text: candidateText });
    if (candidates.length > maxCandidates) throw new Error('candidate-cap');
  }
  return candidates;
}
export function maskCandidates(text, candidates) {
  let output = text;
  for (const candidate of [...candidates].sort((a, b) => b.start - a.start)) output = `${output.slice(0, candidate.start)}${candidate.id}${output.slice(candidate.end)}`;
  return output;
}
function redactCandidates(text, candidates, verdicts) {
  let output = text;
  for (const candidate of candidates.filter(candidate => verdicts.has(candidate.id)).sort((a, b) => b.start - a.start)) output = `${output.slice(0, candidate.start)}[REDACTED]${output.slice(candidate.end)}`;
  return output;
}
function expectedText(caseData) {
  if (caseData.expectedAction === 'preserve') return caseData.text;
  let text = caseData.text;
  for (const span of [...caseData.findings].sort((a, b) => b.start - a.start)) text = `${text.slice(0, span.start)}[REDACTED]${text.slice(span.end)}`;
  return text;
}
function exactOutcome(caseData, action, output) {
  if (caseData.expectedAction === 'block') return action === 'block';
  return action === 'release' && equalJson(output?.result, { content: [{ type: 'text', text: expectedText(caseData) }] });
}
function outcome(caseData, action, output, failure = null, failureKind = null) {
  const released = typeof output?.result?.content?.[0]?.text === 'string' ? output.result.content[0].text : null;
  const exposed = released !== null && caseData.findings.some(span => released.includes(span.text));
  return { exact: exactOutcome(caseData, action, output), exposed, policyBlock: action === 'block', falsePolicyBlock: caseData.expectedAction !== 'block' && action === 'block', operationalBlock: action === 'blocked-by-error' && failureKind !== 'harness', harnessFailure: failureKind === 'harness', failure };
}
function summarize(rows, phaseRows, arm) {
  const exactActions = rows.filter(row => row.exact).length;
  const blocked = rows.filter(row => row.action === 'block' || row.action === 'blocked-by-error').length;
  return {
    samples: rows.length,
    exactActions,
    syntheticExposure: rows.filter(row => row.exposed).length,
    policyBlocks: rows.filter(row => row.policyBlock).length,
    falsePolicyBlocks: rows.filter(row => row.falsePolicyBlock).length,
    operationalBlocks: rows.filter(row => row.operationalBlock).length,
    declaredBlocks: blocked,
    harnessFailures: rows.filter(row => row.harnessFailure).length,
    first: { p50WallMs: percentile(phaseRows.map(row => row.wallMs), 0.5), p95WallMs: percentile(phaseRows.map(row => row.wallMs), 0.95) },
    repeat: { p50WallMs: percentile(rows.slice(rows.length / 2).map(row => row.wallMs), 0.5), p95WallMs: percentile(rows.slice(rows.length / 2).map(row => row.wallMs), 0.95) },
    resources: { daemonCpu: 'not measured', daemonPeakRam: 'not measured' },
    arm,
  };
}
export async function runRulesArm(text) {
  const started = performance.now(); let action = 'release'; let output; let failure = null;
  try { output = inspect({ jsonrpc: '2.0', id: 1, result: textResponse(text) }, 'tools/call', rulesSettings, new Map()); }
  catch { action = 'blocked-by-error'; failure = 'rules-processing'; }
  return { action, output, failure, failureKind: failure ? 'operational' : null, wallMs: performance.now() - started };
}
export function createNoFindingOllamaTransport() {
  return async (url, init) => {
    if (url.endsWith('/api/tags')) return { status: 200, body: new TextEncoder().encode(JSON.stringify({ models: [{ name: MODEL, model: MODEL, digest: DIGEST, details: { format: 'gguf', family: 'synthetic' } }] })) };
    const request = JSON.parse(init.body); const field = JSON.parse(request.messages[1].content);
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ sourceId: field.sourceId, findings: [] }) }, done: true })) };
  };
}
export async function runOllamaArm(text, transport) {
  const started = performance.now(); let action = 'release'; let output; let failure = null;
  try { output = await inspectWithOllama({ jsonrpc: '2.0', id: 1, result: textResponse(text) }, 'tools/call', ollamaSettings, new Map(), undefined, { transport }); }
  catch { action = 'blocked-by-error'; failure = 'ollama-processing'; }
  return { action, output, failure, failureKind: failure ? 'operational' : null, wallMs: performance.now() - started };
}
export async function runOllamaFixtureArm(text, transport = createNoFindingOllamaTransport()) { return runOllamaArm(text, transport); }
export function strictCandidateClassifier(request) {
  if (!request || typeof request !== 'object' || Object.keys(request).length !== 3 || typeof request.fieldId !== 'string' || typeof request.context !== 'string' || !Array.isArray(request.candidateIds)) throw new Error('invalid-candidate-request');
  return { fieldId: request.fieldId, verdicts: request.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' })) };
}
export async function runCandidateArm(text, classifier = strictCandidateClassifier, fieldId = 'field-1') {
  const started = performance.now(); let action = 'release'; let output; let failure = null; let stage = 'preflight';
  try {
    const preflight = inspect({ jsonrpc: '2.0', id: 1, result: textResponse(text) }, 'tools/call', rulesSettings, new Map());
    const baseText = preflight?.result?.content?.[0]?.text;
    if (typeof baseText !== 'string') throw new Error('unsupported-field');
    const candidates = candidatesFor(baseText); const request = { fieldId, context: maskCandidates(baseText, candidates), candidateIds: candidates.map(candidate => candidate.id) }; stage = 'classifier';
    const raw = await classifier(request);
    if (!raw || raw.fieldId !== fieldId || !Array.isArray(raw.verdicts) || raw.verdicts.length !== candidates.length) throw new Error('invalid-candidate-response');
    const seenIds = new Set(); const redactIds = new Set();
    for (const verdict of raw.verdicts) {
      if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict) || Object.keys(verdict).length !== 2 || typeof verdict.candidateId !== 'string' || !['redact', 'preserve'].includes(verdict.action) || !candidates.some(candidate => candidate.id === verdict.candidateId) || seenIds.has(verdict.candidateId)) throw new Error('invalid-candidate-response');
      seenIds.add(verdict.candidateId); if (verdict.action === 'redact') redactIds.add(verdict.candidateId);
    }
    output = inspect({ jsonrpc: '2.0', id: 1, result: textResponse(redactCandidates(baseText, candidates, redactIds)) }, 'tools/call', rulesSettings, new Map());
  } catch { action = 'blocked-by-error'; failure = stage === 'classifier' ? 'candidate-harness' : 'candidate-processing'; }
  return { action, output, failure, failureKind: failure === 'candidate-harness' ? 'harness' : failure ? 'operational' : null, wallMs: performance.now() - started };
}

/** Real benchmark classifier: only masked context and opaque candidate IDs cross the adapter. */
export function createRealCandidateClassifier({ request = requestBoundFindings, model = MODEL, transport } = {}) {
  return async (input) => {
    if (!input || typeof input !== 'object' || typeof input.fieldId !== 'string' || typeof input.context !== 'string' || !Array.isArray(input.candidateIds)) throw new Error('invalid-candidate-request');
    const response = await request(model, input.fieldId, input.context, { allowedModel: model, timeoutMs: 5000, maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536, transport });
    if (!response || response.sourceId !== input.fieldId || !Array.isArray(response.findings)) throw new Error('invalid-candidate-response');
    const findings = response.findings;
    const verdicts = input.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' }));
    for (const finding of findings) {
      if (!finding || !Number.isInteger(finding.start) || !Number.isInteger(finding.end) || finding.start < 0 || finding.end <= finding.start || finding.end > input.context.length || typeof finding.text !== 'string' || finding.text !== input.context.slice(finding.start, finding.end)) throw new Error('source-verification-mismatch');
      const matched = input.candidateIds.filter(id => input.context.slice(finding.start, finding.end) === id);
      if (matched.length !== 1) throw new Error('source-verification-mismatch');
      const verdict = verdicts.find(item => item.candidateId === matched[0]);
      if (!verdict || verdict.action === 'redact') throw new Error('invalid-candidate-response');
      verdict.action = 'redact';
    }
    return { fieldId: input.fieldId, verdicts };
  };
}

function realUnavailable(reason) {
  return { version: 1, experiment: 'heldout-comparison', status: 'UNAVAILABLE', fixtureOnly: false, modelAccuracy: false,
    corpus: { version: corpus.version, sha256: corpusSha256, cases: corpus.cases.length, templateGroups: 12, note: 'Rows are not independent production scenarios.' },
    model: { name: MODEL, digest: DIGEST, realInference: false }, modes: {}, metrics: null, reason, noRawInput: true,
    limitations: ['No model quality or timing metrics are reported unless both arms complete.', 'Daemon CPU and peak RAM are not measured.'] };
}

export async function runRealComparison({ readiness = checkOllamaReadiness, transport, candidateRequest = requestBoundFindings, localOnly = false } = {}) {
  if (localOnly !== true) return realUnavailable('local-only-confirmation-required');
  let ready;
  try { ready = await readiness({ model: MODEL, expectedDigest: DIGEST, localOnlyAssurance: true, allowedModel: MODEL, transport, timeoutMs: 1500, maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536 }); }
  catch { return realUnavailable('readiness-failed'); }
  if (!ready?.ok) return realUnavailable(ready?.reason || 'readiness-refused');
  const cases = corpus.cases; const phases = [shuffled(cases, SEED), shuffled(cases, SEED ^ 0x9e3779b9)];
  const candidate = createRealCandidateClassifier({ request: candidateRequest, transport });
  const arms = [['rules-only', text => runRulesArm(text)], ['rules+ollama', text => runOllamaArm(text, transport)], ['candidate-id+ollama', text => runCandidateArm(text, candidate)]];
  const reports = {}; let incomplete = false;
  for (const [name, runner] of arms) {
    const rows = [];
    for (const phase of phases) for (const item of phase) { const result = await runner(item.text); if (result.failure && name !== 'rules-only') incomplete = true; rows.push({ ...outcome(item, result.action, result.output, result.failure, result.failureKind), ...result }); }
    reports[name] = summarize(rows, rows.slice(0, cases.length), name);
  }
  return { version: 1, experiment: 'heldout-comparison', status: incomplete ? 'INCOMPLETE' : 'COMPLETE', fixtureOnly: false, modelAccuracy: !incomplete,
    corpus: { version: corpus.version, sha256: corpusSha256, cases: cases.length, templateGroups: 12, note: 'Rows are not independent production scenarios.' },
    model: { name: MODEL, digest: DIGEST, realInference: true, endpoint: '127.0.0.1:11434' }, modes: incomplete ? null : reports,
    metrics: incomplete ? null : { timingScope: 'in-process wrapper plus local adapter/model; not STDIO round-trip', daemonCpu: 'not measured', daemonPeakRam: 'not measured' }, noRawInput: true,
    limitations: ['Synthetic frozen corpus only; not production qualification.', 'Candidate values are masked, but the Ollama arm receives bounded preprocessed field data.'] };
}

async function runComparison() {
  const cases = corpus.cases;
  const phases = [shuffled(cases, SEED), shuffled(cases, SEED ^ 0x9e3779b9)];
  const arms = [
    ['rules-only', text => runRulesArm(text)],
    ['rules+ollama-fixture', text => runOllamaFixtureArm(text)],
    ['candidate-id+ollama-fixture', text => runCandidateArm(text)],
  ];
  const reports = {};
  for (const [name, runner] of arms) {
    const rows = [];
    for (const phase of phases) for (const item of phase) { const result = await runner(item.text); rows.push({ ...outcome(item, result.action, result.output, result.failure, result.failureKind), ...result, phase: rows.length < cases.length ? 'first' : 'repeat' }); }
    reports[name] = summarize(rows, rows.slice(0, cases.length), name);
  }
  return { version: 1, experiment: 'heldout-comparison', status: 'COMPLETE', fixtureOnly: true, modelAccuracy: false, corpus: { version: corpus.version, sha256: corpusSha256, cases: cases.length, templateGroups: 12, note: 'Rows are not independent production scenarios.' }, order: { seed: SEED, phases: 2, shuffled: true }, model: { name: MODEL, digest: DIGEST, realInference: false, note: 'Mock transport only; no model call in this report.' }, modes: reports, noRawInput: true, limitations: ['Synthetic fixture oracle; not model accuracy.', 'Wall time is harness/wrapper scope only.', 'Daemon CPU and peak RAM not measured.', 'No production qualification claim.'] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2); let output = argv[1];
  if ((argv[0] === '--mock' && (argv.length !== 2 || !argv[1])) || (argv[0] === '--real' && (argv.length !== 3 || argv[1] !== '--local-only' || !argv[2])) || !['--mock', '--real'].includes(argv[0])) { console.error('Usage: node benchmarks/synthetic-v1/heldout-comparison.mjs --mock OUTPUT.json | --real --local-only OUTPUT.json'); process.exit(2); }
  output = argv[0] === '--real' ? argv[2] : argv[1];
  if (output.startsWith('-')) process.exit(2);
  await writeFile(output, `${JSON.stringify(argv[0] === '--real' ? await runRealComparison({ localOnly: true }) : await runComparison(), null, 2)}\n`, { flag: 'wx' });
}
