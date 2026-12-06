import assert from 'node:assert/strict';
import { planJsonMcpServerRestore } from '../../dist/integrations/json-config-restore-plan.js';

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
console.log('PASS: synthetic restore plan preserved unrelated edits and repeated as a no-op.');
