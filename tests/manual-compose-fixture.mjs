import assert from 'node:assert/strict';
import { planFields } from '../dist/chunking/compose.js';
import { applyFindings } from '../dist/chunking/findings.js';

const tokenizer = {
  boundaries(text) {
    const offsets = [0];
    for (let index = 0; index < text.length;) {
      const point = text.codePointAt(index);
      index += point > 0xffff ? 2 : 1;
      offsets.push(index);
    }
    return offsets;
  },
  countRenderedPromptTokens(prompt) { return prompt.length; },
};

const path = '/structuredContent/a~1b~0c';
const text = 'alpha\n## Thai ภาษาไทย 🐘\r\nrepeat repeat';
const readonlyContext = 'READ ONLY context';
const windows = planFields({
  fields: [{ path, text }],
  hints: new Map([[path, { format: 'markdown', maxUnitLength: 100 }]]),
  tokenizer,
  window: { maxTokens: 80, outputReserve: 4, safetyReserve: 4, chunkTokens: 20, overlapTokens: 4 },
  limits: {
    maxTotalCodeUnits: 1000,
    maxReadOnlyContextCodeUnits: 100,
    maxFields: 8,
    maxWindows: 50,
    maxRenderedPromptTokens: 2000,
    maxRenderedPromptCodeUnits: 2000,
    maxPlanningSteps: 500,
    maxUnitLength: 100,
  },
  readonlyContext,
  renderPrompt: (source, context) => `${context}\nSOURCE ${source.text}`,
});

const findingText = '\n##';
const start = text.indexOf(findingText);
const preferredCut = text.indexOf('##');
assert(start < preferredCut && start + findingText.length > preferredCut, 'finding must cross preferred boundary');
const selected = windows.filter(window => window.start <= start && window.end >= start + findingText.length);
assert(selected.length > 0, 'overlap should retain the cross-cut finding');
assert(windows.every(window => window.path === path && window.text === text.slice(window.start, window.end)));
assert(windows.every(window => window.prompt.includes(readonlyContext)));

const responses = selected.map((window, index) => ({
  expectedChunkId: `w${index}`,
  raw: {
    chunkId: `w${index}`,
    findings: [{ path, start, end: start + findingText.length, type: 'token', text: findingText }],
  },
}));
const mapped = applyFindings(new Map([[path, text]]), selected.map((window, index) => ({
  chunkId: `w${index}`,
  path,
  start: window.start,
  end: window.end,
  boundaries: tokenizer.boundaries(window.text),
})), responses);

assert.equal(mapped.get(path), text.replace(findingText, '[REDACTED]'));
assert.equal(mapped.has('/readonly-context'), false);
console.log(`PASS: ${windows.length} continuous overlapping windows; cross-cut UTF-16 span mapped; read-only context excluded from writable fields`);
