import { z } from 'zod';

const length = z.number().int().min(0).max(1048576);
const leaf = z.strictObject({ type: z.literal('string'), minLength: length.optional(), maxLength: length.optional() });
const branch = z.strictObject({
  type: z.literal('object'), properties: z.unknown(), required: z.array(z.string()).max(64).optional(),
  additionalProperties: z.literal(false),
});
type Node = z.infer<typeof leaf> | { type: 'object'; fields: Map<string, Node>; required: Set<string> };
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function invalid(): never { throw new Error('Unsupported schema or result'); }

// Compile only closed objects and string leaves. No references or executable validators.
export function compileSchema(raw: unknown, checkKey: (key: string) => void): Node {
  let count = 0;
  function visit(value: unknown, depth: number): Node {
    if (!record(value) || ++count > 128 || depth > 8) return invalid();
    if (value.type === 'string' && depth > 0) {
      const schema = leaf.parse(value);
      if ((schema.minLength ?? 0) > (schema.maxLength ?? Infinity)) return invalid();
      return schema;
    }
    const schema = branch.parse(value);
    if (!record(schema.properties)) return invalid();
    const entries = Object.entries(schema.properties);
    if (entries.length > 64) return invalid();
    const fields = new Map<string, Node>();
    for (const [key, child] of entries) {
      if (!/^[A-Za-z0-9_~/.-]{1,64}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key)) return invalid();
      checkKey(key);
      fields.set(key, visit(child, depth + 1));
    }
    const required = new Set(schema.required);
    if (required.size !== (schema.required?.length ?? 0) || [...required].some(key => !fields.has(key))) return invalid();
    return { type: 'object', fields, required };
  }
  return visit(raw, 0);
}

export type OutputSchema = ReturnType<typeof compileSchema>;

export function mapStructured(schema: Node, value: unknown, path: string, mapText: (text: string, path: string) => string): unknown {
  if (schema.type === 'string') {
    if (typeof value !== 'string') return invalid();
    const validate = (text: string): void => {
      const size = Array.from(text).length; // JSON Schema counts Unicode code points.
      if (size < (schema.minLength ?? 0) || size > (schema.maxLength ?? Infinity)) invalid();
    };
    validate(value);
    const safe = mapText(value, path);
    validate(safe);
    return safe;
  }
  if (!record(value) || [...schema.required].some(key => !Object.hasOwn(value, key))) return invalid();
  return Object.fromEntries(Object.keys(value).sort().map(key => {
    const field = schema.fields.get(key);
    if (!field) return invalid();
    const pointer = path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
    return [key, mapStructured(field, value[key], pointer, mapText)];
  }));
}
