import { describe, expect, it } from 'vitest';
import { applyFindings, type Finding, type FindingWindow } from '../src/chunking/findings.js';

const fields = new Map([
  ['/record/note', 'Mali 🐘 token-SYNTHETIC-secret نهاية'],
  ['/record/other', 'token-SYNTHETIC-secret'],
]);
const bounds = (text: string) => {
  const out = [0];
  for (let i = 0; i < text.length;) { i += text.codePointAt(i)! > 0xffff ? 2 : 1; out.push(i); }
  return out;
};
const windowFor = (chunkId: string, path: string, start: number, end: number): FindingWindow => ({
  chunkId, path, start, end, boundaries: bounds(fields.get(path)!.slice(start, end)),
});
const finding = (path: string, start: number, end: number, type = 'token'): Omit<Finding, 'chunkId'> => ({
  path, start, end, type, text: fields.get(path)!.slice(start, end),
});
const response = (chunkId: string, findings: Omit<Finding, 'chunkId'>[], extra = {}) => ({
  expectedChunkId: chunkId, raw: { chunkId, findings, ...extra },
});

describe('contextual finding reconciliation', () => {
  it('maps exact synthetic text spans and deduplicates overlapping window findings by field', () => {
    const text = fields.get('/record/note')!;
    const start = text.indexOf('token');
    const end = text.indexOf(' نهاية');
    const windows = [
      windowFor('a', '/record/note', 0, end + 1),
      windowFor('b', '/record/note', start - 1, text.length),
      windowFor('c', '/record/other', 0, fields.get('/record/other')!.length),
    ];
    const other = fields.get('/record/other')!;
    const otherStart = other.indexOf('token');
    const result = applyFindings(fields, windows, [
      response('a', [finding('/record/note', start, end)]),
      response('b', [finding('/record/note', start, end), finding('/record/note', text.indexOf('secret'), text.indexOf('secret') + 6)]),
      response('c', [finding('/record/other', otherStart, otherStart + 5)]),
    ]);
    expect(result.get('/record/note')).toContain('Mali 🐘 [REDACTED]');
    expect(result.get('/record/other')).toBe('[REDACTED]-SYNTHETIC-secret');
    expect(result.diagnostics).not.toContain('SYNTHETIC');
  });

  it('rejects bad chunk ids, non-writable paths, invalid and surrogate-splitting offsets', () => {
    const text = fields.get('/record/note')!;
    const path = '/record/note';
    const start = text.indexOf('🐘');
    const token = text.indexOf('token');
    const window = windowFor('valid', path, 0, text.length);
    for (const f of [
      { ...finding(path, token, token + 4), chunkId: 'wrong' },
      { ...finding('/record/other', 0, 4) },
      { ...finding(path, -1, 2) },
      { ...finding(path, text.length, text.length + 1) },
      { ...finding(path, start + 1, start + 2) },
      { ...finding(path, token, token + 4, 'unknown') },
    ]) expect(() => applyFindings(fields, [window], [response('valid', [f])])).toThrow();
    expect(() => applyFindings(fields, [window], [response('valid', [{ ...finding(path, token, token + 4), path: '/missing' }])])).toThrow();
  });

  it('accepts UTF-16 character spans within a multi-character token', () => {
    const path = '/record/note';
    const text = fields.get(path)!;
    const begin = text.indexOf('token');
    const window = windowFor('whole', path, 0, text.length);
    const output = applyFindings(fields, [window], [response('whole', [{
      path, start: begin + 1, end: begin + 3, text: 'ok', type: 'token',
    }])]);
    expect(output.get(path)).toContain('t[REDACTED]en');
  });

  it('blocks on password/private-key findings even when redact spans overlap', () => {
    const text = 'password fixture-only';
    const path = '/record/other';
    const map = new Map([[path, text]]);
    const w = { chunkId: 'id', path, start: 0, end: text.length, boundaries: bounds(text) };
    expect(() => applyFindings(map, [w], [response('id', [
      { path, start: 0, end: 8, text: 'password', type: 'token' },
      { path, start: 0, end: 8, text: 'password', type: 'password' },
    ])])).toThrow(/block/i);
  });
});

describe('trusted response binding and span edges', () => {
  it('rejects a known but wrong response ID and preserves trusted per-call IDs', () => {
    const text = 'ab';
    const map = new Map([['/f', text]]);
    const windows = [
      { chunkId: 'a', path: '/f', start: 0, end: 2, boundaries: [0, 1, 2] },
      { chunkId: 'b', path: '/f', start: 0, end: 2, boundaries: [0, 1, 2] },
    ];
    expect(() => applyFindings(map, windows, [
      { expectedChunkId: 'a', raw: { chunkId: 'b', findings: [] } },
    ])).toThrow();
  });

  it('keeps adjacent findings as two replacements', () => {
    const text = 'ab';
    const map = new Map([['/f', text]]);
    const window = { chunkId: 'adjacent', path: '/f', start: 0, end: 2, boundaries: [0, 1, 2] };
    const result = applyFindings(map, [window], [{
      expectedChunkId: 'adjacent',
      raw: { chunkId: 'adjacent', findings: [
        { path: '/f', start: 0, end: 1, text: 'a', type: 'token' },
        { path: '/f', start: 1, end: 2, text: 'b', type: 'api-key' },
      ] },
    }]);
    expect(result.get('/f')).toBe('[REDACTED][REDACTED]');
  });

  it('folds duplicate same-span findings from different detectors once', () => {
    const text = 'synthetic-value';
    const map = new Map([['/f', text]]);
    const window = { chunkId: 'duplicate', path: '/f', start: 0, end: text.length, boundaries: bounds(text) };
    const result = applyFindings(map, [window], [{
      expectedChunkId: 'duplicate',
      raw: { chunkId: 'duplicate', findings: [
        { path: '/f', start: 0, end: text.length, text, type: 'token' },
        { path: '/f', start: 0, end: text.length, text, type: 'api-key' },
      ] },
    }]);
    expect(result.get('/f')).toBe('[REDACTED]');
  });

  it('rejects the aggregate finding limit before processing the batch', () => {
    const text = 'x';
    const map = new Map([['/f', text]]);
    const window = { chunkId: 'bulk', path: '/f', start: 0, end: 1, boundaries: [0, 1] };
    const findings = Array.from({ length: 10001 }, () => ({
      path: '/f', start: 0, end: 1, text: 'x', type: 'token',
    }));
    expect(() => applyFindings(map, [window], [{
      expectedChunkId: 'bulk', raw: { chunkId: 'bulk', findings },
    }])).toThrow();
  });
});
