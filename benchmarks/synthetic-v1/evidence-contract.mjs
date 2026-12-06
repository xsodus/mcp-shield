import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LANGUAGES = ['en', 'th', 'mixed'];
const TARGETS = [1_000, 12_000, 50_000];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const positive = value => Number.isFinite(value) && value > 0;
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

function reject(reason) { return { status: 'NOT_QUALIFIED', reasons: [reason] }; }

// This checks evidence completeness only. A complete record is still not a qualification decision.
export function assessEvidence(evidence) {
  if (!isObject(evidence) || evidence.schemaVersion !== 1 || evidence.label !== 'synthetic') return reject('document must be labeled synthetic and use schemaVersion 1');
  if (!/^[a-f0-9]{40}$/i.test(evidence.commit ?? '') || !sha256(evidence.fixtureSha256)) return reject('exact commit and fixture SHA-256 are required');
  const host = evidence.host;
  if (!isObject(host) || !['Linux'].includes(host.os) || !['x64', 'arm64'].includes(host.arch) ||
      !nonempty(host.cpuModel) || !positive(host.logicalCpuCount) || !positive(host.ramBytes)) return reject('Linux host OS, architecture, CPU model/count, and RAM are required');
  const model = evidence.model;
  if (!isObject(model) || !nonempty(model.name) || !nonempty(model.revision) || !sha256(model.artifactSha256) ||
      !nonempty(model.quantization) || !nonempty(model.runtime) || !nonempty(model.runtimeVersion) ||
      !nonempty(model.tokenizer) || !nonempty(model.template) || !isObject(model.inferenceSettings)) return reject('pinned model artifact, runtime, tokenizer/template, and settings are required');
  if (evidence.boundaryAcceptance?.stdio !== 'passed' || evidence.boundaryAcceptance?.http !== 'unsupported-unprotected') return reject('record genuine Slack STDIO boundary result and HTTP as unsupported/unprotected');
  if (evidence.confinement?.status !== 'verified' || !nonempty(evidence.confinement.evidenceRef)) return reject('worker confinement must be verified before model evidence is qualified');

  const modes = evidence.accuracy;
  if (!isObject(modes) || !modes.deterministicOnly || !modes.combined) return reject('deterministic-only and combined accuracy modes are both required');
  for (const modeName of ['deterministicOnly', 'combined']) {
    const mode = modes[modeName];
    if (!isObject(mode) || !Array.isArray(mode.observations) || mode.observations.length === 0) return reject(`${modeName} requires scored observations`);
    const scoreGroups = [{ name: modeName, scores: mode }];
    if (modeName === 'combined') {
      if (!nonempty(mode.contextualDetector)) return reject('combined mode requires contextual detector identity');
      scoreGroups.push({ name: 'contextualOnly', scores: mode.contextualOnly });
    }
    for (const { name, scores } of scoreGroups) {
      if (!isObject(scores)) return reject(`${modeName} is missing ${name} score counts`);
      for (const lang of LANGUAGES) {
        const row = scores.byLanguage?.[lang];
        if (!isObject(row) || ![row.tp, row.fp, row.fn].every(n => Number.isSafeInteger(n) && n >= 0) || !positive(row.samples)) return reject(`${name} is missing TP/FP/FN and sample count for ${lang}`);
      }
      const cross = scores.crossBoundary;
      if (!isObject(cross) || ![cross.tp, cross.fp, cross.fn].every(n => Number.isSafeInteger(n) && n >= 0) || !positive(cross.samples)) return reject(`${name} is missing cross-boundary TP/FP/FN and sample count`);
    }
    if (!positive(mode.cleanSamples) || !Number.isFinite(mode.cleanFalsePositives) || mode.cleanFalsePositives < 0 ||
        !positive(mode.schemaSamples) || !Number.isFinite(mode.schemaCompliant) || mode.schemaCompliant < 0 || mode.schemaCompliant > mode.schemaSamples) return reject(`${modeName} is missing clean and schema-compliance counts`);
  }
  if (!Array.isArray(evidence.performance)) return reject('performance summaries are required');
  for (const tokens of TARGETS) {
    const group = evidence.performance.find(row => row?.targetTokens === tokens);
    if (!isObject(group) || !Number.isSafeInteger(group.successfulRequests) || group.successfulRequests < 20) return reject(`${tokens}-token target requires at least 20 successful measured requests`);
    if (!Number.isSafeInteger(group.coldStartSamples) || group.coldStartSamples < 1 || !positive(group.coldStartMs)) return reject(`${tokens}-token target requires a measured cold-start sample and count`);
    if (![group.latencyP50Ms, group.latencyP95Ms, group.cpuTimeP50Ms, group.cpuTimeP95Ms,
      group.peakRssBytes, group.cpuAveragePercent, group.cpuPeakPercent,
      group.cpuDenominatorLogicalCpus, group.cpuSampleIntervalMs].every(positive)) return reject(`${tokens}-token target has incomplete P50/P95 latency, CPU, or peak RAM measurements`);
    if (tokens === 50_000 && (!positive(evidence.deadlines?.perChunkMs) || !positive(evidence.deadlines?.wholeResponseMs) || !positive(evidence.memoryBudgetBytes) || group.peakRssBytes > evidence.memoryBudgetBytes)) return reject('50,000-token deadlines or documented memory budget are missing or exceeded');
  }
  if (evidence.performance.length !== TARGETS.length || !TARGETS.every(tokens => evidence.performance.some(row => row?.targetTokens === tokens))) return reject('performance targets must be exactly 1k, 12k, and 50k tokens');
  return { status: 'EVIDENCE_COMPLETE_REQUIRES_REVIEW', reasons: ['completeness is not qualification; review Q02 floors and all boundary, safety, and held-out results'] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('usage: node benchmarks/synthetic-v1/evidence-contract.mjs <evidence.json>');
    const result = assessEvidence(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === 'NOT_QUALIFIED') process.exitCode = 1;
  } catch {
    process.stderr.write('benchmark evidence rejected the input or invocation\n');
    process.exitCode = 1;
  }
}
