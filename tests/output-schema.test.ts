import { expect, it } from 'vitest';
import { compileSchema, mapStructured } from '../src/policy/output-schema.js';

const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, properties });

it('maps equal strings to independent, stable escaped JSON pointers', () => {
  const string = { type: 'string' };
  const schema = compileSchema(closed({ b: string, 'x/y~z': closed({ a: string }) }), () => {});
  const paths: string[] = [];
  const text = '🐘 ทดสอบ\n';
  mapStructured(schema, { 'x/y~z': { a: text }, b: text }, '/structuredContent', (field, path) => {
    expect(field).toBe(text);
    paths.push(path);
    return field;
  });
  expect(paths).toEqual(['/structuredContent/b', '/structuredContent/x~1y~0z/a']);
});

it('checks lengths on decoded input and sanitized output and rejects unsupported schema keywords', () => {
  const schema = compileSchema(closed({ a: { type: 'string', minLength: 2, maxLength: 3 } }), () => {});
  expect(() => mapStructured(schema, { a: '🐘' }, '', () => 'ok')).toThrow();
  expect(() => mapStructured(schema, { a: '🐘🐘' }, '', () => '[REDACTED]')).toThrow();
  expect(() => compileSchema(closed({ a: { type: 'string', pattern: '.*' } }), () => {})).toThrow();
  expect(() => compileSchema({ ...closed({}), required: ['missing'] }, () => {})).toThrow();
});
