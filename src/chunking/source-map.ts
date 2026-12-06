import { z } from 'zod';
import { mapStructured, type OutputSchema } from '../policy/output-schema.js';

export interface SourceField {
  /** Canonical RFC 6901 JSON Pointer to a decoded string leaf. */
  path: string;
  /** Decoded source text; span offsets into this value are zero-based UTF-16 offsets. */
  text: string;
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
