import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { loadDocument, report } = await import('../benchmarks/synthetic-v1/report.mjs');
const sample = JSON.parse(readFileSync('benchmarks/synthetic-v1/measurements.sample.json', 'utf8')) as Parameters<typeof report>[0];

describe('synthetic measurement report aggregator', () => {
  it('keeps cold and warm groups and separates failures from timing samples', () => {
    const result = report(sample);
    expect(result.label).toContain('SYNTHETIC');
    expect(result.semantics.wallTime).toContain('monotonic');
    expect(result.semantics.peakRss).toContain('single-process');
    expect(result.groups).toEqual([
      expect.objectContaining({ sizeBytes: 128, phase: 'cold', measuredSamples: 1, errors: 0, timeouts: 1,
        wallMs: { p50: 10, p95: 10 }, processCpuMs: { p50: 4, p95: 4 },
        processCpuUtilizationPercent: { p50: 40, p95: 40 }, peakRssBytes: { p50: 2_000_000, p95: 2_000_000 }, rssSamples: 1 }),
      expect.objectContaining({ sizeBytes: 128, phase: 'warm', measuredSamples: 1, wallMs: { p50: 2, p95: 2 },
        processCpuUtilizationPercent: { p50: 50, p95: 50 }, peakRssBytes: { p50: null, p95: null }, rssSamples: 0 }),
      expect.objectContaining({ sizeBytes: 1024, phase: 'warm', measuredSamples: 0, errors: 1, timeouts: 0,
        wallMs: { p50: null, p95: null } }),
    ]);
  });

  it('rejects unbounded rows, invalid measurements, and failure rows carrying timing samples', () => {
    const row = sample.observations[0];
    for (const bad of [
      { ...sample, observations: Array(50_001).fill(row) },
      { ...sample, observations: [{ ...row, sizeBytes: 50_000_001 }] },
      { ...sample, observations: [{ ...row, wallNs: 0 }] },
      { ...sample, observations: [{ ...row, outcome: 'timeout', wallNs: 10 }] },
      { ...sample, observations: [row, { ...row }] },
    ]) expect(() => report(bad)).toThrow();
  });

  it('uses nearest-rank percentiles over successful rows and excludes mixed failures', () => {
    const rows = [1, 2, 3, 100].map((wallMs, index) => ({
      id: `success-${index}`, sizeBytes: 512, phase: 'warm' as const, outcome: 'ok' as const,
      wallNs: wallMs * 1_000_000, cpuUserUs: wallMs * 100, cpuSystemUs: 0, peakRssBytes: null,
    }));
    const result = report({ schemaVersion: 1, label: 'synthetic', observations: [
      ...rows,
      { id: 'error', sizeBytes: 512, phase: 'warm', outcome: 'error' },
      { id: 'timeout', sizeBytes: 512, phase: 'warm', outcome: 'timeout' },
    ] });
    expect(result.groups[0]).toMatchObject({ measuredSamples: 4, errors: 1, timeouts: 1,
      wallMs: { p50: 2, p95: 100 }, processCpuMs: { p50: 0.2, p95: 10 }, rssSamples: 0 });
  });

  it('bounds descriptor reads and rejects nonregular inputs with generic errors', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mcp-shield-report-'));
    const oversizedPath = join(directory, 'oversized.json');
    const nonregularPath = join(directory, 'directory');
    try {
      // A sparse local fixture exercises the cap without storing a large payload.
      writeFileSync(oversizedPath, '{}');
      truncateSync(oversizedPath, 10_000_001);
      mkdirSync(nonregularPath);
      expect(() => loadDocument(oversizedPath)).toThrow('synthetic measurement report rejected the input or invocation');
      expect(() => loadDocument(nonregularPath)).toThrow('synthetic measurement report rejected the input or invocation');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
