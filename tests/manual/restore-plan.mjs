import assert from 'node:assert/strict';
import { planJsonMcpServerRestore, planJsonMcpServerRestoreBatch } from '../../dist/integrations/json-config-restore-plan.js';

const original = {
  selected: { command: 'synthetic-original', env: { TOKEN: 'SYNTHETIC_TOKEN' } },
  unrelated: { command: 'synthetic-unrelated' },
};
const expected = {
  selected: { command: 'mcp-shield', env: { TOKEN: 'SYNTHETIC_TOKEN' } },
  unrelated: { command: 'synthetic-unrelated' },
};
const current = {
  selected: { command: 'mcp-shield', env: { TOKEN: 'SYNTHETIC_TOKEN' } },
  unrelated: { command: 'user-edited-unrelated' },
};

const first = planJsonMcpServerRestore('selected', original, expected, current);
assert.equal(first.diagnostic.status, 'restore');
assert.deepEqual(first.servers.selected, original.selected);
assert.deepEqual(first.servers.unrelated, current.unrelated);
const second = planJsonMcpServerRestore('selected', original, expected, first.servers);
assert.equal(second.diagnostic.status, 'noop');
assert.deepEqual(second.servers, first.servers);
assert.deepEqual(current.selected, expected.selected);

const mixed = planJsonMcpServerRestoreBatch(
  ['selected', 'edited', 'already-original'],
  { selected: original.selected, edited: { command: 'synthetic-before' }, 'already-original': { command: 'synthetic-same' } },
  { selected: expected.selected, edited: { command: 'synthetic-wrapped' }, 'already-original': { command: 'synthetic-wrapped-same' } },
  { selected: expected.selected, edited: { command: 'synthetic-user-edit' }, 'already-original': { command: 'synthetic-same' }, unrelated: { command: 'synthetic-preserved' } },
);
assert.deepEqual(mixed.counts, { restore: 1, unchanged: 1, conflict: 1 });
assert.deepEqual(mixed.results, [
  { ordinal: 1, status: 'restore' },
  { ordinal: 2, status: 'conflict' },
  { ordinal: 3, status: 'noop' },
]);
assert.deepEqual(mixed.servers.selected, original.selected);
assert.deepEqual(mixed.servers.edited, { command: 'synthetic-user-edit' });
assert.deepEqual(mixed.servers.unrelated, { command: 'synthetic-preserved' });
const repeated = planJsonMcpServerRestoreBatch(['selected'], original, expected, mixed.servers);
assert.deepEqual(repeated.counts, { restore: 0, unchanged: 1, conflict: 0 });
assert.throws(() => planJsonMcpServerRestoreBatch(['selected', 'selected'], original, expected, current), TypeError);

// This fixture reports only fixed ordinals, statuses, and counts.
console.log(JSON.stringify({ results: mixed.results, counts: mixed.counts }));
console.log('PASS: synthetic batch preview preserved unrelated changes, reported a conflict safely, and repeated as unchanged.');
