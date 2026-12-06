import { describe, expect, it } from 'vitest';
import { decideJsonMcpRecovery, type SyntheticRecoveryJournal } from '../src/integrations/json-config-recovery.js';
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
      second: { command: 'user-edit' },
      unrelated: { command: 'keep' },
    };
    const first = decideJsonMcpRecovery(journal, interrupted);
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;
    expect(first.counts).toEqual({ restore: 1, unchanged: 1, conflict: 1 });
    expect(first.results).toEqual([
      { ordinal: 1, status: 'restore' },
      { ordinal: 2, status: 'conflict' },
      { ordinal: 3, status: 'noop' },
    ]);
    expect(first.candidate).toEqual({ first: { command: 'synthetic-original' }, second: { command: 'user-edit' }, unrelated: { command: 'keep' } });
    expect(interrupted.first).toEqual({ command: 'synthetic-wrapped' });
    expect(JSON.stringify(first.results)).not.toMatch(/first|second|user-edit|synthetic/);

    const retry = decideJsonMcpRecovery(journal, first.candidate);
    expect(retry.status).toBe('ready');
    if (retry.status !== 'ready') return;
    expect(retry.counts).toEqual({ restore: 0, unchanged: 2, conflict: 1 });
    expect(retry.candidate).toEqual(first.candidate);
  });

  it('refuses missing, missing-state and ambiguous journal state with fixed reasons', () => {
    expect(decideJsonMcpRecovery(undefined, {}).reason).toBe('missing-journal');
    expect(decideJsonMcpRecovery({ version: 1, operations: [] }, {}).reason).toBe('missing-state');
    expect(decideJsonMcpRecovery({ ...journal, state: 'unknown' }, {}).reason).toBe('ambiguous-journal');
    expect(decideJsonMcpRecovery({ ...journal, operations: [journal.operations[0], journal.operations[0]] }, {}).reason).toBe('ambiguous-journal');
  });

  it('refuses invalid current data without echoing values', () => {
    const result = decideJsonMcpRecovery(journal, { first: undefined } as unknown as JsonObject);
    expect(result).toEqual({ status: 'refused', reason: 'invalid-current' });
  });

  it('does not invoke accessors in a malformed journal', () => {
    let reads = 0;
    const malformed = {};
    Object.defineProperty(malformed, 'state', { enumerable: true, get: () => { reads += 1; return 'in-progress'; } });
    expect(decideJsonMcpRecovery(malformed, {}).reason).toBe('ambiguous-journal');
    expect(reads).toBe(0);
  });
});
