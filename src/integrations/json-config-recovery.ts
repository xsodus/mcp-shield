import { planJsonMcpServerRestoreBatch, type BatchRestoreResult, type JsonObject, type JsonValue } from './json-config-restore-plan.js';

type Snapshot = { present: false } | { present: true; value: JsonValue };

/** Synthetic journal shape accepted by the in-memory recovery decision helper. */
export type SyntheticRecoveryJournal = {
  version: 1;
  state: 'in-progress';
  operations: Array<{ entry: string; original: Snapshot; expected: Snapshot }>;
};

export type RecoveryRefusal = 'missing-journal' | 'missing-state' | 'ambiguous-journal' | 'invalid-current';
export type JsonRecoveryDecision =
  | { status: 'refused'; reason: RecoveryRefusal }
  | { status: 'ready'; candidate: JsonObject; results: BatchRestoreResult['results']; counts: BatchRestoreResult['counts'] };

/**
 * Decide how an in-memory synthetic batch should roll back after interruption.
 * Entries still at the recorded expected value are eligible; entries already
 * at their original value are no-ops; any other value is preserved as a
 * conflict. This function neither reads nor writes files or journal storage.
 */
export function decideJsonMcpRecovery(journal: unknown, current: JsonObject): JsonRecoveryDecision {
  if (journal === undefined || journal === null) return { status: 'refused', reason: 'missing-journal' };
  const record = readRecord(journal);
  if (!record) return { status: 'refused', reason: 'ambiguous-journal' };
  const state = readProperty(record, 'state');
  if (!state.found) return { status: 'refused', reason: 'missing-state' };
  if (!hasOnlyKeys(record, ['version', 'state', 'operations'])) return { status: 'refused', reason: 'ambiguous-journal' };
  if (state.value !== 'in-progress' || readProperty(record, 'version').value !== 1) {
    return { status: 'refused', reason: 'ambiguous-journal' };
  }
  const operationsSlot = readProperty(record, 'operations');
  if (!operationsSlot.found) return { status: 'refused', reason: 'ambiguous-journal' };
  const operations = readDenseArray(operationsSlot.value);
  if (!operations || operations.length === 0) return { status: 'refused', reason: 'ambiguous-journal' };

  const original: JsonObject = {};
  const expected: JsonObject = {};
  const entries: string[] = [];
  for (const operation of operations) {
    const item = readRecord(operation);
    if (!item || !hasOnlyKeys(item, ['entry', 'original', 'expected'])) return { status: 'refused', reason: 'ambiguous-journal' };
    const entry = readProperty(item, 'entry');
    const before = readProperty(item, 'original');
    const after = readProperty(item, 'expected');
    if (!entry.found || typeof entry.value !== 'string' || entry.value.trim().length === 0 ||
        !before.found || !after.found || !validSnapshot(before.value) || !validSnapshot(after.value)) {
      return { status: 'refused', reason: 'ambiguous-journal' };
    }
    entries.push(entry.value);
    assignSnapshot(original, entry.value, before.value);
    assignSnapshot(expected, entry.value, after.value);
  }
  if (new Set(entries).size !== entries.length) return { status: 'refused', reason: 'ambiguous-journal' };

  try {
    const planned = planJsonMcpServerRestoreBatch(entries, original, expected, current);
    return { status: 'ready', candidate: planned.servers, results: planned.results, counts: planned.counts };
  } catch {
    return { status: 'refused', reason: 'invalid-current' };
  }
}

function validSnapshot(value: unknown): value is Snapshot {
  const record = readRecord(value);
  if (!record) return false;
  const hasValue = Object.hasOwn(record, 'value');
  if (hasValue ? !hasOnlyKeys(record, ['present', 'value']) : !hasOnlyKeys(record, ['present'])) return false;
  const present = readProperty(record, 'present');
  if (!present.found || typeof present.value !== 'boolean') return false;
  const valueSlot = readProperty(record, 'value');
  if (!present.value) return !valueSlot.found;
  if (!valueSlot.found) return false;
  // Let the existing planner validate the JSON value through a one-entry map.
  try {
    const map: JsonObject = {};
    Object.defineProperty(map, 'entry', { value: valueSlot.value, enumerable: true, configurable: true, writable: true });
    planJsonMcpServerRestoreBatch(['entry'], map, map, map);
    return true;
  } catch {
    return false;
  }
}

function assignSnapshot(target: JsonObject, key: string, snapshot: Snapshot): void {
  if (snapshot.present) Object.defineProperty(target, key, { value: snapshot.value, enumerable: true, configurable: true, writable: true });
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string')) return undefined;
    for (const key of keys as string[]) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable || !descriptor.configurable || !descriptor.writable) return undefined;
    }
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: string[]): boolean {
  const keys = Reflect.ownKeys(record);
  return keys.length === allowed.length && keys.every((key) => typeof key === 'string' && allowed.includes(key));
}

function readProperty(record: Record<string, unknown> | undefined, key: string): { found: boolean; value?: unknown } {
  if (!record) return { found: false };
  try {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    return descriptor && 'value' in descriptor ? { found: true, value: descriptor.value } : { found: false };
  } catch {
    return { found: false };
  }
}

function readDenseArray(value: unknown): unknown[] | undefined {
  try {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
    const length = value.length;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== length + 1 || keys.some((key) => key !== 'length' &&
        (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length))) return undefined;
    const result: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable || !descriptor.configurable || !descriptor.writable) return undefined;
      result.push(descriptor.value);
    }
    return result;
  } catch {
    return undefined;
  }
}
