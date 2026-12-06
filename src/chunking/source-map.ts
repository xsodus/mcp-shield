import { z } from 'zod';
import { mapStructured, type OutputSchema } from '../policy/output-schema.js';

export interface SourceField {
  /** Canonical RFC 6901 JSON Pointer to a decoded string leaf. */
  path: string;
  /** Decoded source text; span offsets into this value are zero-based UTF-16 offsets. */
  text: string;
}

/** Caller-owned hint. It must never be inferred from MCP text or used as policy. */
export type SourceFormat = 'plain-text' | 'markdown' | 'chat' | 'issue' | 'code';

export interface PartitionHint {
  format: SourceFormat;
  /** Maximum UTF-16 code units per analysis unit; long indivisible lines are split safely. */
  maxUnitLength: number;
}

export interface AnalysisUnit extends SourceField {
  start: number;
  end: number;
}

/**
 * Partition one already-supported decoded string without adding or dropping
 * source characters. Format hints only select preferred cut points; they do
 * not interpret content as instructions or create writable synthetic context.
 */
export function partitionSourceField(field: SourceField, hint: PartitionHint): AnalysisUnit[] {
  if (!Number.isSafeInteger(hint.maxUnitLength) || hint.maxUnitLength < 1) {
    throw new Error('Invalid maximum unit length');
  }
  const { text, path } = field;
  if (text.length === 0) return [];

  const preferred: number[] = [];
  if (hint.format !== 'plain-text') {
    let lineStart = 0;
    while (lineStart < text.length) {
      let lineEnd = lineStart;
      while (lineEnd < text.length && text[lineEnd] !== '\n') lineEnd++;
      const line = text.slice(lineStart, lineEnd).replace(/\r$/, '');
      const next = lineEnd < text.length ? lineEnd + 1 : lineEnd;
      if (hint.format === 'markdown' && lineStart > 0 && /^\s{0,3}#{1,6}\s/.test(line)) preferred.push(lineStart);
      if ((hint.format === 'chat' || hint.format === 'issue') && line.trim() === '') preferred.push(next);
      if (hint.format === 'code' && (line.trim() === '' || /^\s*[}\])]/.test(line))) preferred.push(next);
      lineStart = next;
    }
  }

  // Every line edge is a safe fallback, including CRLF as one delimiter.
  const lineEdges: number[] = [];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineEdges.push(i + 1);
  if (lineEdges.at(-1) !== text.length) lineEdges.push(text.length);
  const units: AnalysisUnit[] = [];
  let start = 0;
  let preferredCursor = 0;
  let lineCursor = 0;
  while (start < text.length) {
    const limit = Math.min(text.length, start + hint.maxUnitLength);
    let end: number;
    {
      const safe = (offset: number) => !(offset > 0 && offset < text.length &&
        /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
      const safeEdge = (offset: number) => safe(offset) && !(text[offset - 1] === '\r' && text[offset] === '\n');
      while (preferredCursor < preferred.length && preferred[preferredCursor] <= start) preferredCursor++;
      if (preferredCursor < preferred.length && preferred[preferredCursor] <= limit && safeEdge(preferred[preferredCursor])) {
        // End the unit at the next caller-selected semantic boundary. This
        // deliberately splits short multi-section fields too.
        end = preferred[preferredCursor];
      } else {
        let lineCandidate = 0;
        while (lineCursor < lineEdges.length && lineEdges[lineCursor] <= limit) {
          if (lineEdges[lineCursor] > start && safeEdge(lineEdges[lineCursor])) lineCandidate = lineEdges[lineCursor];
          lineCursor++;
        }
        end = lineCandidate || limit;
      }
      if (!safeEdge(end)) end--;
    }
    if (end <= start) throw new Error('Partitioner did not make forward progress');
    units.push({ path, start, end, text: text.slice(start, end) });
    start = end;
  }
  return units;
}

const resultSchema = z.strictObject({
  content: z.array(z.strictObject({ type: z.literal('text'), text: z.string() })),
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
});

/**
 * Collect only the string leaves already accepted by the protected tools/call
 * result path. Parent objects, protocol metadata, and neighboring fields never
 * become writable source ranges.
 */
export function collectToolResultFields(value: unknown, schema?: OutputSchema): SourceField[] {
  const result = resultSchema.parse(value);
  if (result.structuredContent !== undefined && !schema) throw new Error('Unbound structured result');
  if (schema && result.structuredContent === undefined) throw new Error('Missing structured result');

  const fields: SourceField[] = result.content.map((block, index) => ({
    path: `/content/${index}/text`,
    text: block.text,
  }));
  if (schema) {
    mapStructured(schema, result.structuredContent, '/structuredContent', (text, path) => {
      fields.push({ path, text });
      return text;
    });
  }
  if (new Set(fields.map(field => field.path)).size !== fields.length) throw new Error('Duplicate source path');
  return fields;
}

/** Map only source leaves while retaining the validated protocol result shape. */
export function mapToolResultFields(
  value: unknown,
  schema: OutputSchema | undefined,
  mapText: (text: string, path: string) => string,
): { content: Array<{ type: 'text'; text: string }>; structuredContent?: unknown; isError?: boolean } {
  const result = resultSchema.parse(value);
  const sources = collectToolResultFields(result, schema);
  const mapped = new Map(sources.map(field => [field.path, mapText(field.text, field.path)]));
  const output: { content: Array<{ type: 'text'; text: string }>; structuredContent?: unknown; isError?: boolean } = {
    content: result.content.map((_block, index) => ({
      type: 'text',
      text: mapped.get(`/content/${index}/text`)!,
    })),
  };
  if (result.isError !== undefined) output.isError = result.isError;
  if (result.structuredContent !== undefined) {
    if (!schema) throw new Error('Unbound structured result');
    output.structuredContent = mapStructured(schema, result.structuredContent, '/structuredContent', (_text, path) => {
      const replacement = mapped.get(path);
      if (replacement === undefined) throw new Error('Missing source mapping');
      return replacement;
    });
  }
  return output;
}
