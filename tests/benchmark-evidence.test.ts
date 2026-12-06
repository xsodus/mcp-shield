import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { assessEvidence } = await import('../benchmarks/synthetic-v1/evidence-contract.mjs');
const sample = JSON.parse(readFileSync('benchmarks/synthetic-v1/evidence.sample.json', 'utf8')) as unknown;

describe('Q02 evidence contract', () => {
  it('marks the checked-in placeholder not qualified without reading it as measured evidence', () => {
    const result = assessEvidence(sample);
    expect(result.status).toBe('NOT_QUALIFIED');
    expect(Array.isArray(result.missingQ02Evidence)).toBe(true);
  });

  it('marks a bounded Linux x64 schema as partial and lists remaining Q02 evidence', () => {
    const row = () => ({ tp: 1, fp: 0, fn: 0, samples: 1 });
    const mode = { observations: ['synthetic fixture reference'],
      byLanguage: { en: row(), th: row(), mixed: row() }, crossBoundary: row(),
      cleanSamples: 1, cleanFalsePositives: 0, schemaSamples: 1, schemaCompliant: 1 };
    const full = { schemaVersion: 1, label: 'synthetic', commit: '0'.repeat(40), fixtureSha256: '0'.repeat(64),
      host: { os: 'Linux', arch: 'x64', cpuModel: 'CPU', logicalCpuCount: 8, ramBytes: 1_000_000 },
      model: { name: 'model', revision: 'immutable', artifactSha256: '0'.repeat(64), quantization: 'Q4', runtime: 'runtime', runtimeVersion: '1', tokenizer: 'tokenizer', template: 'template', inferenceSettings: {} },
      accuracy: { deterministicOnly: mode, combined: { ...mode, contextualDetector: 'synthetic detector', contextualOnly: mode } },
      performance: [1_000, 12_000, 50_000].map(targetTokens => ({ targetTokens, successfulRequests: 20, coldStartSamples: 1,
        coldStartMs: 100, latencyP50Ms: 1, latencyP95Ms: 2, cpuTimeP50Ms: 1, cpuTimeP95Ms: 2,
        peakRssBytes: 100, cpuAveragePercent: 50, cpuPeakPercent: 90, cpuDenominatorLogicalCpus: 8, cpuSampleIntervalMs: 100 })) };
    const result = assessEvidence(full);
    expect(result.status).toBe('PARTIAL_SCHEMA_VALID');
    expect(result.missingQ02Evidence).toEqual(expect.arrayContaining([
      expect.stringContaining('tokenizer-measured token sizes'),
      expect.stringContaining('per-type recall'),
      expect.stringContaining('50k per-chunk and whole-response maximum latency'),
    ]));
    expect(assessEvidence({ ...full, fixtureSha256: 123 }).status).toBe('NOT_QUALIFIED');
    expect(assessEvidence({ ...full, host: { ...full.host, arch: 'arm64' } }).status).toBe('NOT_QUALIFIED');
    expect(assessEvidence({ ...full, accuracy: { ...full.accuracy, deterministicOnly: { ...mode, byLanguage: { ...mode.byLanguage, en: { ...row(), samples: 1.5 } } } } }).status).toBe('NOT_QUALIFIED');
    expect(assessEvidence({ ...full, performance: full.performance.map(row => row.targetTokens === 1_000 ? { ...row, latencyP50Ms: 3 } : row) }).status).toBe('NOT_QUALIFIED');
    expect(assessEvidence({ ...full, performance: full.performance.map(row => row.targetTokens === 1_000 ? { ...row, cpuAveragePercent: 95 } : row) }).status).toBe('NOT_QUALIFIED');
  });

  it('uses bounded single-file input and fixed diagnostics for the CLI', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-shield-evidence-'));
    const input = join(directory, 'synthetic.json');
    const link = join(directory, 'link.json');
    try {
      writeFileSync(input, JSON.stringify(sample));
      symlinkSync(input, link);
      const script = 'benchmarks/synthetic-v1/evidence-contract.mjs';
      const valid = spawnSync(process.execPath, [script, input], { encoding: 'utf8' });
      expect(valid.status).toBe(1);
      expect(valid.stdout).toContain('NOT_QUALIFIED');
      const rejected = spawnSync(process.execPath, [script, link], { encoding: 'utf8' });
      expect(rejected.status).toBe(1);
      expect(rejected.stdout).toBe('');
      expect(rejected.stderr).toBe('benchmark evidence rejected the input or invocation\n');
      writeFileSync(input, 'SYNTHETIC_RAW_CANARY'.padEnd(1_000_001, 'x'));
      const oversized = spawnSync(process.execPath, [script, input], { encoding: 'utf8' });
      expect(oversized.status).toBe(1);
      expect(oversized.stdout).toBe('');
      expect(oversized.stderr).toBe('benchmark evidence rejected the input or invocation\n');
      expect(oversized.stderr).not.toContain('SYNTHETIC_RAW_CANARY');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
