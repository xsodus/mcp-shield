import { describe, expect, it } from 'vitest';
import { verifySourceBoundFindings } from '../src/policy/source-bound.js';
import { trustedInferenceDetail, trustedInferenceReason } from '../src/inference/reasons.js';

const source = (text: string, start = 0, end = text.length) => ({ sourceId: 'field-1', path: '/content/0/text', text, start, end });
const finding = (sourceText: string, needle: string, type = 'token') => {
  const start = sourceText.indexOf(needle);
  return { start, end: start + needle.length, type, text: needle };
};

describe('source-bound model findings', () => {
  it('binds relative offsets to the exact decoded field and redacts duplicate exact matches', () => {
    const text = 'Thai ภาษาไทย 🐘 npm_SYNTHETICTOKEN1234567890 end';
    const token = 'npm_SYNTHETICTOKEN1234567890';
    const result = verifySourceBoundFindings(source(text), {
      sourceId: 'field-1', findings: [finding(text, token), finding(text, token)],
    });
    expect(result.get('/content/0/text')).toBe('Thai ภาษาไทย 🐘 [REDACTED] end');
    expect(result.diagnostics).toEqual([]);
  });

  it('runs the deterministic pass even when the model returns no findings', () => {
    const text = 'safe npm_SYNTHETICTOKEN1234567890 value';
    const result = verifySourceBoundFindings(source(text), { sourceId: 'field-1', findings: [] });
    expect(result.get('/content/0/text')).toBe('safe [REDACTED] value');
  });

  it('redacts a model-only non-signature span only with an exact source echo', () => {
    const text = 'safe model-only phrase';
    const start = text.indexOf('model-only');
    const result = verifySourceBoundFindings(source(text), {
      sourceId: 'field-1', findings: [{ start, end: start + 10, type: 'token', text: 'model-only' }],
    });
    expect(result.get('/content/0/text')).toBe('safe [REDACTED] phrase');
    expect(() => verifySourceBoundFindings(source(text), {
      sourceId: 'field-1', findings: [{ start, end: start + 10, type: 'token', text: 'wrong-echo' }],
    })).toThrow('Invalid source-bound');
  });

  it('rejects missing or mismatched identifiers, extra fields, and spans outside the trusted window', () => {
    expect(() => verifySourceBoundFindings(source('safe value'), { findings: [] })).toThrow('Invalid source-bound');
    expect(() => verifySourceBoundFindings(source('safe value'), { sourceId: 'other', findings: [] })).toThrow('Invalid source-bound');
    expect(() => verifySourceBoundFindings(source('safe value'), { sourceId: 'field-1', findings: [], extra: 'x' })).toThrow('Invalid source-bound');
    const text = 'left npm_SYNTHETICTOKEN1234567890 right';
    const token = 'npm_SYNTHETICTOKEN1234567890';
    const start = text.indexOf(token);
    expect(() => verifySourceBoundFindings(source(text, start, start + token.length - 1), {
      sourceId: 'field-1', findings: [{ start: 0, end: token.length, type: 'token', text: token }],
    })).toThrow('Invalid source-bound');
  });

  it('keeps invalid trusted source windows unbranded', () => {
    let thrown: unknown;
    try {
      verifySourceBoundFindings(source('safe value', 5, 4), { sourceId: 'field-1', findings: [] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ message: 'Invalid source-bound model finding' });
    expect(trustedInferenceReason(thrown)).toBeUndefined();
  });

  it('brands malformed model responses as invalid responses', () => {
    let thrown: unknown;
    try {
      verifySourceBoundFindings(source('safe value'), { sourceId: 'field-1', findings: 'not-an-array' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ message: 'Invalid source-bound model finding' });
    expect(trustedInferenceReason(thrown)).toBe('invalid-response');
  });

  it('brands valid-shape source identity and exact-text mismatches separately', () => {
    let idMismatch: unknown;
    try {
      verifySourceBoundFindings(source('safe value'), { sourceId: 'other', findings: [] });
    } catch (error) {
      idMismatch = error;
    }
    expect(trustedInferenceReason(idMismatch)).toBe('source-verification-mismatch');

    const text = 'safe model-only phrase';
    const start = text.indexOf('model-only');
    let textMismatch: unknown;
    try {
      verifySourceBoundFindings(source(text), {
        sourceId: 'field-1', findings: [{ start, end: start + 10, type: 'token', text: 'wrong-echo' }],
      });
    } catch (error) {
      textMismatch = error;
    }
    expect(trustedInferenceReason(textMismatch)).toBe('source-verification-mismatch');
  });

  it.each([
    ['source-id-mismatch', { sourceId: 'other', findings: [] }],
    ['invalid-span', { sourceId: 'field-1', findings: [{ start: 0, end: 99, type: 'token', text: 'x' }] }],
    ['text-mismatch', { sourceId: 'field-1', findings: [{ start: 0, end: 1, type: 'token', text: 'x' }] }],
    ['overlapping-spans', { sourceId: 'field-1', findings: [{ start: 0, end: 3, type: 'token', text: 'saf' }, { start: 2, end: 5, type: 'token', text: 'fe ' }] }],
  ])('reports %s without releasing the source', (detail, response) => {
    let thrown: unknown;
    try { verifySourceBoundFindings(source('safe value'), response); } catch (error) { thrown = error; }
    expect(trustedInferenceReason(thrown)).toBe('source-verification-mismatch');
    expect(trustedInferenceDetail(thrown)).toBe(detail);
    expect(thrown).toMatchObject({ message: 'Invalid source-bound model finding' });
  });

  it('rejects surrogate-splitting and ambiguous overlaps but blocks credential findings', () => {
    const text = '🐘 secret-like';
    expect(() => verifySourceBoundFindings(source(text), {
      sourceId: 'field-1', findings: [{ start: 1, end: 3, type: 'token', text: 'ignored' }],
    })).toThrow('Invalid source-bound');
    const overlapText = 'abcdef';
    expect(() => verifySourceBoundFindings(source(overlapText), {
      sourceId: 'field-1', findings: [{ start: 0, end: 3, type: 'token', text: 'abc' }, { start: 2, end: 5, type: 'api-key', text: 'cde' }],
    })).toThrow('Invalid source-bound');
    const password = 'password = synthetic-only';
    const start = password.indexOf('password');
    expect(() => verifySourceBoundFindings(source(password), {
      sourceId: 'field-1', findings: [{ start, end: start + 8, type: 'password', text: 'password' }],
    })).toThrow('Invalid source-bound model finding');
  });
});
