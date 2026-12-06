import { describe, expect, it } from 'vitest';
import { collectToolResultFields, mapToolResultFields, partitionSourceField } from '../src/chunking/source-map.js';
import { planWindows, type Tokenizer } from '../src/chunking/windows.js';
import { compileSchema } from '../src/policy/output-schema.js';

const string = { type: 'string' };
const object = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, properties });

const tokenizer: Tokenizer = {
  boundaries(text) {
    const offsets = [0];
    for (let i = 0; i < text.length;) {
      i += text.codePointAt(i)! > 0xffff ? 2 : 1;
      offsets.push(i);
    }
    return offsets;
  },
  countRenderedPromptTokens(prompt) { return prompt.length; },
};

describe('supported tool result source mapping', () => {
  it('maps decoded content and structured strings to distinct canonical pointers', () => {
    const value = 'escaped \\ path 🐘 ภาษาไทย';
    const schema = compileSchema(object({ 'a/b~c': object({ first: string, second: string }) }), () => {});
    const fields = collectToolResultFields({
      content: [{ type: 'text', text: value }, { type: 'text', text: value }],
      structuredContent: { 'a/b~c': { first: value, second: value } },
    }, schema);

    expect(fields.map(({ path, text }) => [path, text])).toEqual([
      ['/content/0/text', value], ['/content/1/text', value],
      ['/structuredContent/a~1b~0c/first', value], ['/structuredContent/a~1b~0c/second', value],
    ]);
    expect(new Set(fields.map(field => field.path)).size).toBe(fields.length);
    expect(value.length).toBeGreaterThan(Array.from(value).length);
  });

  it('uses the existing window budget while keeping adjacent context outside writable source spans', () => {
    const target = 'start 🐘 ภาษาไทย TOKEN-SYNTHETIC end '.repeat(5);
    const adjacent = 'adjacent context TOKEN-OUTSIDE';
    const schema = compileSchema(object({ target: string, adjacent: string }), () => {});
    const fields = collectToolResultFields({
      content: [{ type: 'text', text: 'content field' }],
      structuredContent: { target, adjacent },
    }, schema);
    const writable = fields.find(field => field.path === '/structuredContent/target')!;
    const context = fields.find(field => field.path === '/structuredContent/adjacent')!;
    const windows = planWindows({
      path: writable.path, text: writable.text, tokenizer, maxTokens: 180,
      outputReserve: 8, safetyReserve: 4, chunkTokens: 24, overlapTokens: 3,
      renderPrompt: chunk => `Context (read only): ${context.text}\nTarget ${chunk.path}: ${chunk.text}`,
    });

    expect(windows.length).toBeGreaterThan(1);
    expect(windows[0].start).toBe(0);
    expect(windows.at(-1)?.end).toBe(target.length);
    for (const window of windows) {
      expect(window.path).toBe(writable.path);
      expect(target.slice(window.start, window.end)).toBe(window.text);
      expect(window.text).not.toContain('TOKEN-OUTSIDE');
      expect(window.prompt).toContain('Context (read only):');
    }
  });

  it('rejects output representations and fields outside the supported result contract', () => {
    expect(() => collectToolResultFields({ content: [{ type: 'image', data: 'ignored' }] })).toThrow();
    expect(() => collectToolResultFields({ content: [{ type: 'text', text: 'ok', extra: 'no' }] })).toThrow();
    expect(() => collectToolResultFields({ content: [], metadata: 'unsupported' })).toThrow();
  });

  it('maps decoded leaves once and reconstructs only their original locations', () => {
    const schema = compileSchema(object({ 'a/b~c': string }), () => {});
    const calls: string[] = [];
    const result = mapToolResultFields({
      content: [{ type: 'text', text: 'repeat' }],
      structuredContent: { 'a/b~c': 'repeat' },
    }, schema, (text, path) => {
      calls.push(path);
      return `${text}!`;
    });
    expect(calls).toEqual(['/content/0/text', '/structuredContent/a~1b~0c']);
    expect(result).toEqual({ content: [{ type: 'text', text: 'repeat!' }], structuredContent: { 'a/b~c': 'repeat!' } });
  });

  it('requires structured content when a successful result is bound to an output schema', () => {
    const schema = compileSchema(object({ field: string }), () => {});
    expect(() => collectToolResultFields({ content: [{ type: 'text', text: 'safe' }] }, schema)).toThrow();
    expect(mapToolResultFields({ isError: true, content: [{ type: 'text', text: 'safe error' }] }, undefined,
      text => text)).toEqual({ isError: true, content: [{ type: 'text', text: 'safe error' }] });
  });

  it('partitions caller-typed formats at preferred boundaries with exact UTF-16 source coverage', () => {
    const fixtures = [
      { format: 'markdown' as const, text: '# Thai 🐘\r\nalpha repeated\r\n\r\n## Next\r\n' },
      { format: 'chat' as const, text: 'user: สวัสดี 🐘\r\n\r\nassistant: repeated repeated\r\n' },
      { format: 'issue' as const, text: 'Issue body\r\n\r\nComment: ข้อความ 🐘\r\n' },
      { format: 'code' as const, text: 'function one() {\r\n  return "🐘";\r\n}\r\n\nfunction two() {}\r\n' },
    ];
    for (const [index, fixture] of fixtures.entries()) {
      const field = { path: `/content/${index}/text`, text: fixture.text.repeat(8) };
      const units = partitionSourceField(field, { format: fixture.format, maxUnitLength: 32 });
      expect(units.map(unit => unit.text).join('')).toBe(field.text);
      expect(units[0].start).toBe(0);
      expect(units.at(-1)?.end).toBe(field.text.length);
      expect(units.every(unit => unit.end - unit.start <= 32)).toBe(true);
      for (let position = 0; position < field.text.length; position++) {
        expect(units.filter(unit => position >= unit.start && position < unit.end)).toHaveLength(1);
      }
      for (const unit of units) {
        expect(unit.text).toBe(field.text.slice(unit.start, unit.end));
        expect(unit.path).toBe(field.path);
        expect(unit.start === 0 || field.text[unit.start - 1] !== '\r' || field.text[unit.start] !== '\n').toBe(true);
        expect(unit.end === field.text.length || field.text[unit.end - 1] !== '\r' || field.text[unit.end] !== '\n').toBe(true);
      }
    }
  });

  it('falls back to lossless plain text and splits oversized indivisible lines safely', () => {
    const field = { path: '/content/0/text', text: ('repeat 🐘 ภาษาไทย '.repeat(30)) };
    const units = partitionSourceField(field, { format: 'plain-text', maxUnitLength: 17 });
    expect(units.map(unit => unit.text).join('')).toBe(field.text);
    expect(units.every(unit => unit.end - unit.start <= 17)).toBe(true);
    expect(() => partitionSourceField(field, { format: 'plain-text', maxUnitLength: 0 })).toThrow();
  });

  it('uses explicit section, message, comment, and function boundaries even below the size limit', () => {
    const examples = [
      { format: 'markdown' as const, text: '# A\nbody\n# B\nbody', next: '# B' },
      { format: 'chat' as const, text: 'user: one\n\nassistant: two', next: 'assistant: two' },
      { format: 'issue' as const, text: 'Issue body\n\nComment: Thai ภาษาไทย', next: 'Comment: Thai' },
      { format: 'code' as const, text: 'function one() {\n  return 1;\n}\nfunction two() {}', next: 'function two()' },
    ];
    for (const example of examples) {
      const units = partitionSourceField({ path: '/content/0/text', text: example.text }, {
        format: example.format, maxUnitLength: 500,
      });
      expect(units[1].start).toBe(example.text.indexOf(example.next));
      expect(units.map(unit => unit.text).join('')).toBe(example.text);
    }
  });

  it('handles a long field with many line boundaries without argument-limit failure', () => {
    const text = `${'x\n'.repeat(150_000)}z`;
    const units = partitionSourceField({ path: '/content/0/text', text }, {
      format: 'plain-text', maxUnitLength: 300_000,
    });
    expect(units).toHaveLength(2);
    expect(units[0].end).toBe(300_000);
    expect(units.map(unit => unit.text).join('')).toBe(text);
  });
});
