import { describe, expect, it } from 'vitest';
import { decideJsonMcpRecovery, toSafeJsonRecoverySummary, type SyntheticRecoveryJournal } from '../src/integrations/json-config-recovery.js';
import type { JsonObject } from '../src/integrations/json-config-restore-plan.js';

const journal: SyntheticRecoveryJournal = {
  version: 1,
  state: 'in-progress',
  operations: [
    { entry: 'first', original: { present: true, value: { command: 'synthetic-original' } }, expected: { present: true, value: { command: 'synthetic-wrapped' } } },
    { entry: 'second', original: { present: true, value: { command: 'synthetic-before' } }, expected: { present: true, value: { command: 'synthetic-after' } } },
    { entry: 'third', original: { present: false }, expected: { present: true, value: { command: 'synthetic-added' } } },
  ],
};

describe('in-memory synthetic recovery decision', () => {
  it('rolls back an expected first write, preserves a user edit and conflict, then retries idempotently', () => {
    const interrupted: JsonObject = {
      first: { command: 'synthetic-wrapped' },
      second: { command: 'SYNTHETIC_PRIVATE_CONFIG_CANARY' },
      unrelated: { command: 'keep' },
    };
    const first = decideJsonMcpRecovery(journal, interrupted);
    expect(first.status).toBe('planned');
    if (first.status !== 'planned') return;
    expect(first.privateCandidate).toEqual({ first: { command: 'synthetic-original' }, second: { command: 'SYNTHETIC_PRIVATE_CONFIG_CANARY' }, unrelated: { command: 'keep' } });
    expect(first.safeSummary).toEqual({
      status: 'planned',
      counts: { restore: 1, unchanged: 1, conflict: 1 },
      results: [
        { ordinal: 1, status: 'restore' },
        { ordinal: 2, status: 'conflict' },
        { ordinal: 3, status: 'noop' },
      ],
    });
    expect(Object.keys(first)).not.toContain('privateCandidate');
    expect(JSON.stringify(toSafeJsonRecoverySummary(first))).not.toMatch(/first|second|SYNTHETIC_PRIVATE_CONFIG_CANARY|synthetic-/);
    expect(JSON.stringify(first)).not.toMatch(/first|second|SYNTHETIC_PRIVATE_CONFIG_CANARY|synthetic-/);
    expect(interrupted.first).toEqual({ command: 'synthetic-wrapped' });

    const retry = decideJsonMcpRecovery(journal, first.privateCandidate);
    expect(retry.status).toBe('planned');
    if (retry.status !== 'planned') return;
    expect(retry.safeSummary.counts).toEqual({ restore: 0, unchanged: 2, conflict: 1 });
    expect(retry.privateCandidate).toEqual(first.privateCandidate);
  });

  it('refuses missing, missing-state and ambiguous journal state with fixed reasons', () => {
    expect(toSafeJsonRecoverySummary(decideJsonMcpRecovery(undefined, {}))).toEqual({ status: 'refused', reason: 'missing-journal' });
    expect(toSafeJsonRecoverySummary(decideJsonMcpRecovery({ version: 1, operations: [] }, {}))).toEqual({ status: 'refused', reason: 'missing-state' });
    expect(toSafeJsonRecoverySummary(decideJsonMcpRecovery({ ...journal, state: 'unknown' }, {}))).toEqual({ status: 'refused', reason: 'ambiguous-journal' });
    expect(toSafeJsonRecoverySummary(decideJsonMcpRecovery({ ...journal, operations: [journal.operations[0], journal.operations[0]] }, {}))).toEqual({ status: 'refused', reason: 'ambiguous-journal' });
  });

  it('refuses invalid current data without echoing values', () => {
    const result = decideJsonMcpRecovery(journal, { first: undefined } as unknown as JsonObject);
    expect(result).toEqual({ status: 'refused', reason: 'invalid-current' });
  });

  it('does not invoke accessors in a malformed journal', () => {
    let reads = 0;
    const malformed = {};
    Object.defineProperty(malformed, 'state', { enumerable: true, get: () => { reads += 1; return 'in-progress'; } });
    expect(toSafeJsonRecoverySummary(decideJsonMcpRecovery(malformed, {}))).toEqual({ status: 'refused', reason: 'ambiguous-journal' });
    expect(reads).toBe(0);
  });
});
