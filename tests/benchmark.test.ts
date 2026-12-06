import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const finding = z.object({ path: z.string(), start: z.number().int(), end: z.number().int(), type: z.string(), text: z.string() });
const response = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })).optional(),
  structuredContent: z.object({ record: z.object({ note: z.string() }) }).optional() });
const fixture = z.object({ id: z.string(), language: z.enum(['en', 'th', 'mixed']), representation: z.enum(['content', 'structuredContent']),
  response, expectedAction: z.enum(['redact', 'block', 'preserve']), findings: z.array(finding), expectedResponse: response.nullable(),
  intendedBoundary: z.object({ path: z.string(), offset: z.number().int() }).optional(), oversized: z.boolean().optional(), repeated: z.boolean().optional() });
const suite = z.object({ version: z.literal(1), fixtures: z.array(fixture), malformedFindings: z.array(z.object({ id: z.string(), expected: z.literal('reject') })) })
  .parse(JSON.parse(readFileSync('benchmarks/synthetic-v1/fixtures.json', 'utf8')) as unknown);

type Response = z.infer<typeof response>;
function field(value: Response, path: string): string {
  if (path === '/content/0/text' && value.content?.[0]) return value.content[0].text;
  if (path === '/structuredContent/record/note' && value.structuredContent) return value.structuredContent.record.note;
  throw new Error(`Unexpected field: ${path}`);
}

describe('versioned synthetic benchmark', () => {
  it('meets fixture group, action, and representation coverage', () => {
    expect(new Set(suite.fixtures.map((f) => f.id)).size).toBe(suite.fixtures.length);
    for (const language of ['en', 'th', 'mixed']) expect(suite.fixtures.filter((f) => f.language === language && f.expectedAction !== 'preserve').length).toBeGreaterThanOrEqual(25);
    expect(suite.fixtures.filter((f) => f.expectedAction === 'preserve').length).toBeGreaterThanOrEqual(30);
    expect(suite.fixtures.filter((f) => f.intendedBoundary).length).toBeGreaterThanOrEqual(20);
    expect(new Set(suite.fixtures.flatMap((f) => f.findings.map((item) => item.type)))).toEqual(new Set(['api-key', 'jwt', 'token', 'password', 'private-key', 'custom-credential']));
    expect(new Set(suite.fixtures.map((f) => f.representation))).toEqual(new Set(['content', 'structuredContent']));
    expect(suite.fixtures.some((f) => f.oversized)).toBe(true);
    expect(suite.fixtures.some((f) => f.repeated)).toBe(true);
    expect(suite.malformedFindings.length).toBeGreaterThanOrEqual(5);
  });

  it('records exact UTF-16 spans, boundaries, and expected output', () => {
    for (const f of suite.fixtures) {
      const path = f.representation === 'content' ? '/content/0/text' : '/structuredContent/record/note';
      const original = field(f.response, path);
      for (const item of f.findings) {
        expect(item.path, f.id).toBe(path);
        expect(original.slice(item.start, item.end), f.id).toBe(item.text);
      }
      if (f.intendedBoundary) {
        expect(f.findings.some((item) => item.path === f.intendedBoundary?.path && item.start < f.intendedBoundary.offset && f.intendedBoundary.offset < item.end), f.id).toBe(true);
      }
      if (f.expectedAction === 'block') { expect(f.expectedResponse, f.id).toBeNull(); continue; }
      expect(f.expectedResponse, f.id).not.toBeNull();
      let expected = original;
      if (f.expectedAction === 'redact') for (const item of [...f.findings].sort((a, b) => b.start - a.start)) expected = expected.slice(0, item.start) + '[REDACTED]' + expected.slice(item.end);
      expect(field(f.expectedResponse as Response, path), f.id).toBe(expected);
    }
  });
});
