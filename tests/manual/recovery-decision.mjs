import assert from 'node:assert/strict';
import { decideJsonMcpRecovery } from '../../dist/integrations/json-config-recovery.js';

const journal = {
  version: 1,
  state: 'in-progress',
  operations: [
    { entry: 'synthetic-first', original: { present: true, value: { command: 'synthetic-original' } }, expected: { present: true, value: { command: 'synthetic-wrapped' } } },
    { entry: 'synthetic-second', original: { present: true, value: { command: 'synthetic-before' } }, expected: { present: true, value: { command: 'synthetic-after' } } },
    { entry: 'synthetic-third', original: { present: false }, expected: { present: true, value: { command: 'synthetic-added' } } },
  ],
};

// In-memory fixture represents an interrupted transaction after its first write.
const interrupted = {
  'synthetic-first': { command: 'synthetic-wrapped' },
  'synthetic-second': { command: 'user-edit' },
  unrelated: { command: 'keep' },
};
const decision = decideJsonMcpRecovery(journal, interrupted);
assert.equal(decision.status, 'ready');
if (decision.status !== 'ready') throw new Error('Synthetic recovery decision was refused');
assert.deepEqual(decision.counts, { restore: 1, unchanged: 1, conflict: 1 });
assert.equal(decision.candidate['synthetic-first'].command, 'synthetic-original');
assert.equal(decision.candidate['synthetic-second'].command, 'user-edit');
assert.equal(decision.candidate.unrelated.command, 'keep');

const retry = decideJsonMcpRecovery(journal, decision.candidate);
assert.equal(retry.status, 'ready');
if (retry.status !== 'ready') throw new Error('Synthetic retry was refused');
assert.deepEqual(retry.counts, { restore: 0, unchanged: 2, conflict: 1 });
assert.deepEqual(retry.candidate, decision.candidate);
assert.equal(decideJsonMcpRecovery(undefined, interrupted).status, 'refused');
assert.equal(decideJsonMcpRecovery({ version: 1, operations: [] }, interrupted).status, 'refused');

console.log('PASS: synthetic in-memory recovery decided rollback, preserved an edit, and retried idempotently.');
console.log('SCOPE: no file reads or writes, durable journal, backup, or recovery operation.');
