import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LANGUAGES = ['en', 'th', 'mixed'];
const TARGETS = [1_000, 12_000, 50_000];
const MAX_DOCUMENT_BYTES = 1_000_000;
const MISSING_Q02_EVIDENCE = [
  'actual tokenizer-measured token sizes, demonstrated cross-boundary windows, and proof the byte cap did not truncate intended cases',
  'per-type recall, including zero misses for passwords and private keys, plus Q02 recall and precision floors',
  'unchanged expected PII and non-secret context, and 100% schema compliance across the full fixture set',
  'fault-fixture unsafe-forward counts, block/fail outcomes, and blanket-block quality outcomes',
  'observed 50k per-chunk and whole-response maximum latency against both configured deadlines and the host memory budget',
  'held-out end-to-end results, actual offline inference, and verified release-worker confinement before activation',
];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);

function reject(reason) {
  return { status: 'NOT_QUALIFIED', reasons: [reason], missingQ02Evidence: MISSING_Q02_EVIDENCE };
}

// This validates a bounded subset of the document schema, never Q02 quality or qualification.
export function assessEvidence(evidence) {
  if (!isObject(evidence) || evidence.schemaVersion !== 1 || evidence.label !== 'synthetic') return reject('document must be labeled synthetic and use schemaVersion 1');
  if (typeof evidence.commit !== 'string' || !/^[a-f0-9]{40}$/i.test(evidence.commit) || !sha256(evidence.fixtureSha256)) return reject('exact commit and fixture SHA-256 strings are required');
  const host = evidence.host;
  if (!isObject(host) || host.os !== 'Linux' || host.arch !== 'x64' || !nonempty(host.cpuModel) || !positiveInt(host.logicalCpuCount) || !positiveInt(host.ramBytes)) return reject('reference host must include Linux x64, CPU model/count, and RAM');
  const model = evidence.model;
  if (!isObject(model) || !nonempty(model.name) || !nonempty(model.revision) || !sha256(model.artifactSha256) ||
      !nonempty(model.quantization) || !nonempty(model.runtime) || !nonempty(model.runtimeVersion) ||
      !nonempty(model.tokenizer) || !nonempty(model.template) || !isObject(model.inferenceSettings)) return reject('pinned model artifact, runtime, tokenizer/template, and settings are required');
  const modes = evidence.accuracy;
  if (!isObject(modes) || !isObject(modes.deterministicOnly) || !isObject(modes.combined)) return reject('deterministic-only and combined accuracy sections are required');
  for (const modeName of ['deterministicOnly', 'combined']) {
    const mode = modes[modeName];
    if (!Array.isArray(mode.observations) || mode.observations.length === 0) return reject(`${modeName} scored observation references are required`);
    const scoreGroups = [{ name: modeName, scores: mode }];
    if (modeName === 'combined') {
      if (!nonempty(mode.contextualDetector)) return reject('combined mode requires contextual detector identity');
      scoreGroups.push({ name: 'contextualOnly', scores: mode.contextualOnly });
    }
    for (const { name, scores } of scoreGroups) {
      if (!isObject(scores)) return reject(`${modeName} ${name} score counts are required`);
      for (const lang of LANGUAGES) {
        const row = scores.byLanguage?.[lang];
        if (!isObject(row) || ![row.tp, row.fp, row.fn, row.samples].every(nonnegativeInt) || row.samples === 0) return reject(`${name} requires integer TP/FP/FN and positive sample count for ${lang}`);
      }
      const cross = scores.crossBoundary;
      if (!isObject(cross) || ![cross.tp, cross.fp, cross.fn, cross.samples].every(nonnegativeInt) || cross.samples === 0) return reject(`${name} requires integer cross-boundary TP/FP/FN and sample count`);
    }
    if (!positiveInt(mode.cleanSamples) || !nonnegativeInt(mode.cleanFalsePositives) ||
        !positiveInt(mode.schemaSamples) || !nonnegativeInt(mode.schemaCompliant) || mode.schemaCompliant > mode.schemaSamples) return reject(`${modeName} requires integer clean and schema-compliance counts`);
  }
  if (!Array.isArray(evidence.performance) || evidence.performance.length !== TARGETS.length) return reject('performance summaries for exactly 1k, 12k, and 50k tokens are required');
  for (const tokens of TARGETS) {
    const group = evidence.performance.find(row => row?.targetTokens === tokens);
    if (!isObject(group) || !positiveInt(group.successfulRequests) || group.successfulRequests < 20 ||
        !positiveInt(group.coldStartSamples) || group.coldStartSamples > group.successfulRequests || !positiveInt(group.coldStartMs)) return reject(`${tokens}-token target requires integer request and cold-start sample counts`);
    if (![group.latencyP50Ms, group.latencyP95Ms, group.cpuTimeP50Ms, group.cpuTimeP95Ms,
      group.peakRssBytes, group.cpuAveragePercent, group.cpuPeakPercent,
      group.cpuDenominatorLogicalCpus, group.cpuSampleIntervalMs].every(positiveInt)) return reject(`${tokens}-token target requires positive integer latency, CPU, and RAM values`);
    if (group.latencyP50Ms > group.latencyP95Ms || group.cpuTimeP50Ms > group.cpuTimeP95Ms ||
        group.cpuAveragePercent > group.cpuPeakPercent || group.cpuPeakPercent > host.logicalCpuCount * 100 ||
        group.cpuDenominatorLogicalCpus !== host.logicalCpuCount) return reject(`${tokens}-token percentile or CPU average/peak semantics are inconsistent`);
  }
  return {
    status: 'PARTIAL_SCHEMA_VALID',
    reasons: ['this is a bounded schema check only; it does not establish Q02 quality or qualification'],
    missingQ02Evidence: MISSING_Q02_EVIDENCE,
  };
}

function loadBoundedDocument(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error('invalid');
    const bytes = Buffer.allocUnsafe(MAX_DOCUMENT_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > MAX_DOCUMENT_BYTES) throw new Error('invalid');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('invalid');
    const result = assessEvidence(loadBoundedDocument(process.argv[2]));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.status === 'NOT_QUALIFIED') process.exitCode = 1;
  } catch {
    process.stderr.write('benchmark evidence rejected the input or invocation\n');
    process.exitCode = 1;
  }
}
