import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const { assessEvidence } = await import('../benchmarks/synthetic-v1/evidence-contract.mjs');
const sample = JSON.parse(readFileSync('benchmarks/synthetic-v1/evidence.sample.json', 'utf8')) as unknown;

describe('Q02 evidence contract', () => {
  it('marks the checked-in placeholder not qualified without reading it as measured evidence', () => {
    expect(assessEvidence(sample)).toMatchObject({ status: 'NOT_QUALIFIED' });
  });

  it('requires pinned provenance, separate detector modes, Q02 metrics, and all resource targets', () => {
    const missingFields = [
      { schemaVersion: 1, label: 'synthetic', commit: '0'.repeat(40), fixtureSha256: '0'.repeat(64) },
      { schemaVersion: 1, label: 'synthetic', host: { os: 'Linux', arch: 'x64', cpuModel: 'CPU', logicalCpuCount: 8, ramBytes: 1 },
        model: { name: 'm', revision: 'r', artifactSha256: '0'.repeat(64), quantization: 'q4', runtime: 'r', runtimeVersion: '1', tokenizer: 't', template: 'x', inferenceSettings: {} },
        confinement: { status: 'verified', evidenceRef: 'ref' }, boundaryAcceptance: { stdio: 'passed', http: 'unsupported-unprotected' },
        accuracy: { deterministicOnly: {}, combined: {} }, performance: [] },
    ];
    for (const evidence of missingFields) expect(assessEvidence(evidence).status).toBe('NOT_QUALIFIED');
  });

  it('never turns complete fields into a qualification result', () => {
    const row = () => ({ tp: 1, fp: 0, fn: 0, samples: 1 });
    const mode = { contextualDetector: 'pinned detector', observations: ['fixture revision only'],
      byLanguage: { en: row(), th: row(), mixed: row() }, crossBoundary: row(),
      cleanSamples: 1, cleanFalsePositives: 0, schemaSamples: 1, schemaCompliant: 1 };
    const full = { schemaVersion: 1, label: 'synthetic', commit: '0'.repeat(40), fixtureSha256: '0'.repeat(64),
      host: { os: 'Linux', arch: 'x64', cpuModel: 'CPU', logicalCpuCount: 8, ramBytes: 1_000_000 },
      model: { name: 'model', revision: 'immutable', artifactSha256: '0'.repeat(64), quantization: 'Q4', runtime: 'runtime', runtimeVersion: '1', tokenizer: 'tokenizer', template: 'template', inferenceSettings: {} },
      confinement: { status: 'verified', evidenceRef: 'evidence' }, boundaryAcceptance: { stdio: 'passed', http: 'unsupported-unprotected' },
      accuracy: { deterministicOnly: mode, combined: { ...mode, contextualOnly: mode } },
      performance: [1_000, 12_000, 50_000].map(targetTokens => ({ targetTokens, successfulRequests: 20, coldStartSamples: 1,
        coldStartMs: 100, latencyP50Ms: 1, latencyP95Ms: 2, cpuTimeP50Ms: 1, cpuTimeP95Ms: 2,
        peakRssBytes: 100, cpuAveragePercent: 50, cpuPeakPercent: 90, cpuDenominatorLogicalCpus: 8, cpuSampleIntervalMs: 100 })),
      deadlines: { perChunkMs: 5_000, wholeResponseMs: 60_000 }, memoryBudgetBytes: 200 };
    expect(assessEvidence(full)).toMatchObject({ status: 'EVIDENCE_COMPLETE_REQUIRES_REVIEW' });
    expect(assessEvidence({ ...full, performance: full.performance.map(row => row.targetTokens === 50_000 ? { ...row, successfulRequests: 19 } : row) }).status).toBe('NOT_QUALIFIED');
  });
});
