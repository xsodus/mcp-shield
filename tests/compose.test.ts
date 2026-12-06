import { describe, expect, it } from 'vitest';
import { planFields } from '../src/chunking/compose.js';
import { applyFindings } from '../src/chunking/findings.js';
import type { Tokenizer } from '../src/chunking/windows.js';

const tokenizer: Tokenizer = {
  boundaries(text) {
    const offsets = [0];
    for (let i = 0; i < text.length;) {
      const cp = text.codePointAt(i)!;
      i += cp > 0xffff ? 2 : 1;
      offsets.push(i);
    }
    return offsets;
  },
  countRenderedPromptTokens(prompt) { return prompt.length; },
};

function plan(fields: { path: string; text: string }[], options: Partial<Parameters<typeof planFields>[0]> = {}) {
  return planFields({
    fields,
    tokenizer,
    hints: new Map(fields.map(field => [field.path, { format: 'markdown' as const, maxUnitLength: 100 }])),
    window: { maxTokens: 18, outputReserve: 1, safetyReserve: 1, chunkTokens: 10, overlapTokens: 3 },
    limits: { maxTotalCodeUnits: 1000, maxReadOnlyContextCodeUnits: 100, maxFields: 10, maxWindows: 20, maxRenderedPromptTokens: 1000, maxPlanningSteps: 1000, maxUnitLength: 100 },
    renderPrompt: (source, context) => `${context}${source.text}`,
    ...options,
  });
}

describe('bounded composition of format cuts and continuous field windows', () => {
  it('keeps a cross-cut span in overlapping absolute UTF-16 windows and source-only mappings', () => {
    const field = { path: '/content/0/text', text: 'alpha\n## Section\nThai ภาษาไทย 🐘 CRLF\r\nrepeat repeat' };
    const spanText = '\n##';
    const start = field.text.indexOf(spanText);
    const windows = plan([field], {
      hints: new Map([[field.path, { format: 'markdown', maxUnitLength: 12 }]]),
      window: { maxTokens: 30, outputReserve: 1, safetyReserve: 1, chunkTokens: 10, overlapTokens: 3 },
      renderPrompt: (source, context) => `${context}[read-only] ${source.text}`,
    });
    expect(windows.length).toBeGreaterThan(1);
    expect(start < field.text.indexOf('## Section') && start + spanText.length > field.text.indexOf('## Section')).toBe(true);
    expect(windows.some(window => window.start <= start && window.end >= start + spanText.length)).toBe(true);
    expect(windows.every(window => window.path === field.path && window.text === field.text.slice(window.start, window.end))).toBe(true);
    expect(windows.every(window => window.prompt.includes('[read-only]') && window.promptTokens <= 28)).toBe(true);
    expect(windows[0].start).toBe(0);
    expect(windows.at(-1)?.end).toBe(field.text.length);
    expect(windows.slice(1).every((window, i) => window.start < windows[i].end)).toBe(true);
    const matching = windows.filter(window => start >= window.start && start + spanText.length <= window.end);
    const responses = matching.map((window, i) => ({ expectedChunkId: `c${i}`, raw: {
      chunkId: `c${i}`, findings: [{ path: field.path, start, end: start + spanText.length, type: 'token', text: spanText }],
    } }));
    const mapped = applyFindings(new Map([[field.path, field.text]]), matching.map((window, i) => ({
      chunkId: `c${i}`, path: window.path, start: window.start, end: window.end,
      boundaries: tokenizer.boundaries(window.text),
    })), responses);
    expect(mapped.get(field.path)).toBe(field.text.replace(spanText, '[REDACTED]'));
  });

  it('uses plain text for absent hints and rejects unknown hints and paths', () => {
    const field = { path: '/content/0/text', text: 'Thai ภาษาไทย 🐘\r\nrepeat repeat' };
    const escaped = { path: '/structuredContent/a~1b~0c', text: field.text };
    const repeated = { path: '/content/1/text', text: field.text };
    const windows = plan([field, escaped, repeated], {
      hints: undefined,
      limits: { maxTotalCodeUnits: 200, maxReadOnlyContextCodeUnits: 100, maxFields: 10, maxWindows: 20, maxRenderedPromptTokens: 1000, maxPlanningSteps: 1000, maxUnitLength: 100 },
    });
    expect(new Set(windows.map(window => window.path))).toEqual(new Set([field.path, escaped.path, repeated.path]));
    for (const source of [field, escaped, repeated]) {
      const sourceWindows = windows.filter(window => window.path === source.path);
      expect(sourceWindows[0].start).toBe(0);
      expect(sourceWindows.at(-1)?.end).toBe(source.text.length);
      expect(sourceWindows.every(window => window.text === source.text.slice(window.start, window.end))).toBe(true);
    }
    expect(() => plan([field], { hints: new Map([[field.path, { format: 'html', maxUnitLength: 20 } as never]]) })).toThrow(/hint/i);
    expect(() => plan([field], { hints: new Map([['/unknown', { format: 'plain-text', maxUnitLength: 20 }]]) })).toThrow(/path/i);
  });

  it('rejects total work, window count, rendered budget, duplicate paths, and oversized fields before returning any plan', () => {
    const huge = { path: '/large', text: 'x'.repeat(101) };
    expect(() => plan([huge], { limits: { maxTotalCodeUnits: 100, maxReadOnlyContextCodeUnits: 100, maxFields: 2, maxWindows: 100, maxRenderedPromptTokens: 1000, maxPlanningSteps: 1000, maxUnitLength: 10 } })).toThrow(/work cap/i);
    expect(() => plan([{ path: '/long', text: 'x'.repeat(30) }], { limits: { maxTotalCodeUnits: 100, maxReadOnlyContextCodeUnits: 100, maxFields: 2, maxWindows: 1, maxRenderedPromptTokens: 1000, maxPlanningSteps: 1000, maxUnitLength: 8 } })).toThrow(/window count cap/i);
    expect(() => plan([{ path: '/long', text: 'x'.repeat(30) }], { limits: { maxTotalCodeUnits: 100, maxReadOnlyContextCodeUnits: 100, maxFields: 2, maxWindows: 20, maxRenderedPromptTokens: 5, maxPlanningSteps: 1000, maxUnitLength: 8 } })).toThrow(/rendered prompt budget cap/i);
    expect(() => plan([{ path: '/long', text: 'x'.repeat(30) }], { limits: { maxTotalCodeUnits: 100, maxReadOnlyContextCodeUnits: 100, maxFields: 2, maxWindows: 20, maxRenderedPromptTokens: 1000, maxPlanningSteps: 1, maxUnitLength: 8 } })).toThrow(/planning work cap/i);
    expect(() => plan([huge, huge])).toThrow(/duplicate/i);
    const boundedLarge = { path: '/large', text: 'x'.repeat(90) };
    const bounded = plan([boundedLarge], { limits: { maxTotalCodeUnits: 100, maxReadOnlyContextCodeUnits: 100, maxFields: 2, maxWindows: 20, maxRenderedPromptTokens: 1000, maxPlanningSteps: 100, maxUnitLength: 50 } });
    expect(bounded.length).toBeLessThanOrEqual(20);
    expect(bounded.reduce((sum, window) => sum + window.promptTokens, 0)).toBeLessThanOrEqual(1000);
    expect(bounded.at(-1)?.end).toBe(boundedLarge.text.length);
  });
});
