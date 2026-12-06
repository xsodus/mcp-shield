import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const { score } = await import('../benchmarks/synthetic-v1/score.mjs');
const sample = JSON.parse(readFileSync('benchmarks/synthetic-v1/observations.sample.json', 'utf8')) as Parameters<typeof score>[0];

describe('offline synthetic observation scorer', () => {
  it('reports exact span counts by language and type, separate clean FPs and fail-closed outcomes', () => {
    const result = score(sample);
    expect(result.label).toContain('SYNTHETIC');
    expect(result.metrics['en/api-key']).toMatchObject({ tp: 1, fp: 0, fn: 0, precision: 1, recall: 1, f1: 1 });
    expect(result.metrics['th/token']).toMatchObject({ tp: 0, fp: 0, fn: 1, precision: null, recall: 0, f1: 0 });
    expect(result.metrics['mixed/password']).toMatchObject({ tp: 1, fp: 1, fn: 0 });
    expect(result.cleanFalsePositives).toBe(0);
    expect(result.protectedOutcomes).toEqual({ blocked: 1, failed: 0, total: 4 });
  });
  it('handles empty denominators, counts duplicate spans once, and compares UTF-16 offsets exactly', () => {
    // In `🐘x`, x starts at UTF-16 offset 2; offset 1 is its Unicode code-point index.
    const result = score({ schemaVersion: 1, label: 'synthetic', observations: [
      { id: 'empty', language: 'en', expected: [], actual: [], protectedOutcome: 'passed' },
      { id: 'utf16', language: 'mixed', expected: [{ path: '/x', start: 2, end: 3, type: 'token' }],
        actual: [{ path: '/x', start: 1, end: 2, type: 'token' }, { path: '/x', start: 1, end: 2, type: 'token' }], protectedOutcome: 'passed' },
      { id: 'fp-only', language: 'en', expected: [], actual: [{ path: '/x', start: 0, end: 1, type: 'api-key' }], protectedOutcome: 'failed' },
      { id: 'fn-only', language: 'th', expected: [{ path: '/x', start: 0, end: 1, type: 'token' }], actual: [], protectedOutcome: 'blocked' },
      { id: 'clean-duplicates', language: 'mixed', expected: [], actual: [
        { path: '/x', start: 0, end: 1, type: 'jwt' }, { path: '/x', start: 0, end: 1, type: 'jwt' },
      ], protectedOutcome: 'passed' },
    ] });
    expect(result.cleanFalsePositives).toBe(2);
    expect(result.cleanFalsePositiveRate).toBe(2 / 3);
    expect(result.metrics['mixed/token']).toMatchObject({ tp: 0, fp: 1, fn: 1, precision: 0, recall: 0, f1: 0 });
    expect(result.metrics['en/api-key']).toMatchObject({ tp: 0, fp: 1, fn: 0, f1: 0 });
    expect(result.metrics['th/token']).toMatchObject({ tp: 0, fp: 0, fn: 1, f1: 0 });
    expect(result.metrics['mixed/jwt']).toMatchObject({ tp: 0, fp: 1, fn: 0, f1: 0 });
    expect(result.protectedOutcomes).toEqual({ blocked: 1, failed: 1, total: 5 });
    expect(score({ schemaVersion: 1, label: 'synthetic', observations: [
      { id: 'empty', language: 'en', expected: [], actual: [], protectedOutcome: 'passed' },
    ] }).cleanFalsePositiveRate).toBe(0);
    expect(score({ schemaVersion: 1, label: 'synthetic', observations: [] }).cleanFalsePositiveRate).toBeNull();
    expect(score({ schemaVersion: 1, label: 'synthetic', observations: [
      { id: 'empty', language: 'en', expected: [], actual: [], protectedOutcome: 'passed' },
    ] }).metrics).toEqual({});
  });
  it('rejects blank and duplicate observation IDs', () => {
    const row = { id: 'same', language: 'en' as const, expected: [], actual: [], protectedOutcome: 'passed' as const };
    expect(() => score({ schemaVersion: 1, label: 'synthetic', observations: [{ ...row, id: '   ' }] })).toThrow();
    expect(() => score({ schemaVersion: 1, label: 'synthetic', observations: [row, { ...row }] })).toThrow();
  });
  it('fails closed for malformed and unknown observations or span types', () => {
    for (const bad of [
      { schemaVersion: 1, label: 'synthetic', observations: [{ id: 'x', language: 'xx', expected: [], actual: [], protectedOutcome: 'passed' }] },
      { schemaVersion: 1, label: 'synthetic', observations: [{ id: 'x', language: 'en', expected: [], actual: [{ path: '/x', start: 0, end: 1, type: 'mystery' }], protectedOutcome: 'passed' }] },
      { schemaVersion: 1, label: 'synthetic', observations: [{ id: 'x', language: 'en', expected: [], actual: [{ path: '/x', start: 0, end: -1, type: 'token' }], protectedOutcome: 'passed' }] },
    ]) expect(() => score(bad)).toThrow();
  });
});
