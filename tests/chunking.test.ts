import { describe, expect, it } from 'vitest';
import { planWindows, type Tokenizer } from '../src/chunking/windows.js';

const tokenizer: Tokenizer = {
  boundaries(text) {
    const offsets = [0];
    for (let i = 0; i < text.length;) {
      const point = text.codePointAt(i)!;
      i += point > 0xffff ? 2 : 1;
      offsets.push(i);
    }
    return offsets;
  },
  countRenderedPromptTokens(prompt) { return prompt.length; },
};

describe('token-budgeted windows', () => {
  it('shrinks windows for full rendered prompt overhead and covers UTF-16 source edges', () => {
    const text = 'A สวัสดี 🐘 B คำท้าย';
    const windows = planWindows({ path: '/content/0/text', text, tokenizer, maxTokens: 14,
      outputReserve: 2, safetyReserve: 1, chunkTokens: 8, overlapTokens: 2,
      renderPrompt: chunk => `meta ${chunk.text}` });
    expect(windows.length).toBeGreaterThan(1);
    expect(windows[0].start).toBe(0);
    expect(windows.at(-1)?.end).toBe(text.length);
    expect(windows.every(w => tokenizer.boundaries(text).includes(w.start) && tokenizer.boundaries(text).includes(w.end))).toBe(true);
    expect(windows.every(w => w.promptTokens + 3 <= 14)).toBe(true);
    expect(windows[0].tokenEnd - windows[0].tokenStart).toBeLessThan(8);
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i - 1].tokenEnd - windows[i].tokenStart).toBe(2);
    }
    expect(windows.map(w => w.start)[0]).toBe(0);
    expect(windows.map(w => w.end).at(-1)).toBe(text.length);
    let reconstructed = windows[0].text;
    for (let i = 1; i < windows.length; i++) {
      const novelStart = windows[i - 1].end - windows[i].start;
      reconstructed += windows[i].text.slice(novelStart);
    }
    expect(reconstructed).toBe(text);
    for (let i = 1; i < windows.length; i++) expect(windows[i].start).toBeLessThan(windows[i - 1].end);
  });

  it('rejects a budget that cannot fit a safe token window', () => {
    expect(() => planWindows({ path: '/field', text: 'สวัสดี', tokenizer, maxTokens: 5,
      outputReserve: 2, safetyReserve: 1, chunkTokens: 2, overlapTokens: 0, renderPrompt: chunk => 'template metadata '.repeat(5) + chunk.text }))
      .toThrow(/fit/i);
  });

  it('rejects malformed rendered-token counts', () => {
    for (const count of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 0]) {
      const broken: Tokenizer = { ...tokenizer, countRenderedPromptTokens: () => count };
      expect(() => planWindows({ path: '/field', text: 'abc', tokenizer: broken, maxTokens: 10,
        outputReserve: 1, safetyReserve: 1, chunkTokens: 2, overlapTokens: 0, renderPrompt: c => c.text }))
        .toThrow(/token count/i);
    }
  });

  it('rejects invalid overlap and tokenizer boundaries', () => {
    expect(() => planWindows({ path: '/field', text: 'abc', tokenizer, maxTokens: 10,
      outputReserve: 1, safetyReserve: 1, chunkTokens: 2, overlapTokens: 2, renderPrompt: c => c.text })).toThrow();
    const broken: Tokenizer = { ...tokenizer, boundaries: () => [0, 1, 1, 3] };
    expect(() => planWindows({ path: '/field', text: 'abc', tokenizer: broken, maxTokens: 10,
      outputReserve: 1, safetyReserve: 1, chunkTokens: 2, overlapTokens: 0, renderPrompt: c => c.text })).toThrow();
  });
});
