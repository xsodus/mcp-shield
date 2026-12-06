import assert from 'node:assert/strict';
import { decideJsonMcpRecovery, toSafeJsonRecoverySummary } from '../../dist/integrations/json-config-recovery.js';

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
  'synthetic-second': { command: 'SYNTHETIC_PRIVATE_CONFIG_CANARY' },
  unrelated: { command: 'keep' },
};
const decision = decideJsonMcpRecovery(journal, interrupted);
assert.equal(decision.status, 'planned');
if (decision.status !== 'planned') throw new Error('Synthetic recovery decision was refused');
assert.deepEqual(decision.privateCandidate['synthetic-first'].command, 'synthetic-original');
assert.equal(decision.privateCandidate['synthetic-second'].command, 'SYNTHETIC_PRIVATE_CONFIG_CANARY');
assert.equal(decision.privateCandidate.unrelated.command, 'keep');
assert.equal(Object.keys(decision).includes('privateCandidate'), false);
const safeSummary = toSafeJsonRecoverySummary(decision);
assert.deepEqual(safeSummary, {
  status: 'planned',
  results: [
    { ordinal: 1, status: 'restore' },
    { ordinal: 2, status: 'conflict' },
    { ordinal: 3, status: 'noop' },
  ],
  counts: { restore: 1, unchanged: 1, conflict: 1 },
});
assert.doesNotMatch(JSON.stringify(safeSummary), /synthetic|CANARY|unrelated|keep/);
assert.doesNotMatch(JSON.stringify(decision), /synthetic|CANARY|unrelated|keep/);

const retry = decideJsonMcpRecovery(journal, decision.privateCandidate);
assert.equal(retry.status, 'planned');
if (retry.status !== 'planned') throw new Error('Synthetic retry was refused');
assert.deepEqual(retry.safeSummary.counts, { restore: 0, unchanged: 2, conflict: 1 });
assert.deepEqual(retry.privateCandidate, decision.privateCandidate);
assert.deepEqual(toSafeJsonRecoverySummary(decideJsonMcpRecovery(undefined, interrupted)), { status: 'refused', reason: 'missing-journal' });
assert.deepEqual(toSafeJsonRecoverySummary(decideJsonMcpRecovery({ version: 1, operations: [] }, interrupted)), { status: 'refused', reason: 'missing-state' });

console.log(JSON.stringify(safeSummary));
console.log('PASS: safe projection excludes private config while the in-memory plan preserves it and retries idempotently.');
console.log('SCOPE: no file reads or writes, durable journal, backup, or recovery operation.');
