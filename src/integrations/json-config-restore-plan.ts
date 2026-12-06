/** JSON data accepted by the in-memory MCP config restore planner. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export type RestorePlanStatus = 'restore' | 'noop' | 'conflict';

export type RestorePlanDiagnostic = {
  status: RestorePlanStatus;
  reason: 'selected-entry-matches-original' | 'selected-entry-matches-expected' | 'selected-entry-changed';
};

export type JsonMcpRestorePlan = {
  /** A copy of current server data, with only the selected entry changed on restore. */
  servers: JsonObject;
  /** Safe summary only; it contains no entry key, entry data, or path. */
  diagnostic: RestorePlanDiagnostic;
};

export type BatchRestoreResult = {
  servers: JsonObject;
  results: Array<{ ordinal: number; status: RestorePlanStatus }>;
  counts: { restore: number; unchanged: number; conflict: number };
};

/**
 * Plan a synthetic batch without I/O. All selected entries are classified
 * against the same `current` snapshot; only the returned preview map combines
 * the independently planned restorations. No diagnostic contains entry data.
 */
export function planJsonMcpServerRestoreBatch(
  selectedEntries: string[],
  original: JsonObject,
  expected: JsonObject,
  current: JsonObject,
): BatchRestoreResult {
  if (!Array.isArray(selectedEntries) || selectedEntries.length === 0 ||
      selectedEntries.some((entry) => typeof entry !== 'string' || entry.trim().length === 0) ||
      new Set(selectedEntries).size !== selectedEntries.length ||
      !isJsonObject(original) || !isJsonObject(expected) || !isJsonObject(current)) {
    throw new TypeError('Invalid synthetic restore batch input');
  }

  // Validate every selected value before producing any plan. Values not selected
  // are copied as JSON data too, so validate the complete input maps.
  if (![original, expected, current].every((value) => isJsonValue(value))) {
    throw new TypeError('Invalid synthetic restore batch input');
  }

  const results: BatchRestoreResult['results'] = [];
  const counts = { restore: 0, unchanged: 0, conflict: 0 };
  const plans = selectedEntries.map((entry, index) => {
    const plan = planJsonMcpServerRestore(entry, original, expected, current);
    const status = plan.diagnostic.status;
    results.push({ ordinal: index + 1, status });
    if (status === 'restore') counts.restore += 1;
    else if (status === 'noop') counts.unchanged += 1;
    else counts.conflict += 1;
    return { entry, plan };
  });

  const servers = copyObject(current);
  for (const { entry, plan } of plans) {
    if (plan.diagnostic.status !== 'restore') continue;
    if (Object.hasOwn(plan.servers, entry)) defineJsonProperty(servers, entry, cloneJson(plan.servers[entry]));
    else delete servers[entry];
  }
  return { servers, results, counts };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function isJsonValue(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  if (!Array.isArray(value) && !isJsonObject(value)) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, seen))
    : Object.keys(value).every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor && 'value' in descriptor && isJsonValue(descriptor.value, seen);
    });
  seen.delete(value);
  return valid;
}

/**
 * Plan restoration of one synthetic JSON `mcpServers` entry without I/O.
 * `undefined` means the named entry is absent. Unrelated entries always come
 * from `current`, including on no-op and conflict. Comparison ignores object
 * property order but preserves array order. Inputs and nested values are not
 * mutated. This helper does not read config files or commit a plan.
 */
export function planJsonMcpServerRestore(
  selectedEntry: string,
  original: JsonObject,
  expected: JsonObject,
  current: JsonObject,
): JsonMcpRestorePlan {
  const originalEntry = ownEntry(original, selectedEntry);
  const expectedEntry = ownEntry(expected, selectedEntry);
  const currentEntry = ownEntry(current, selectedEntry);
  let status: RestorePlanStatus;
  let reason: RestorePlanDiagnostic['reason'];

  if (sameJson(currentEntry, originalEntry)) {
    status = 'noop';
    reason = 'selected-entry-matches-original';
  } else if (sameJson(currentEntry, expectedEntry)) {
    status = 'restore';
    reason = 'selected-entry-matches-expected';
  } else {
    status = 'conflict';
    reason = 'selected-entry-changed';
  }

  const servers = copyObject(current);
  if (status === 'restore') {
    if (originalEntry === undefined) delete servers[selectedEntry];
    else defineJsonProperty(servers, selectedEntry, cloneJson(originalEntry));
  }

  return { servers, diagnostic: { status, reason } };
}

function ownEntry(value: JsonObject, key: string): JsonValue | undefined {
  return Object.hasOwn(value, key) ? value[key] : undefined;
}

function sameJson(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => sameJson(value, right[index]));
  }
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && sameJson(left[key], right[key]));
}

function copyObject(value: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const key of Object.keys(value)) defineJsonProperty(result, key, cloneJson(value[key]));
  return result;
}

function cloneJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (value && typeof value === 'object') return copyObject(value);
  return value;
}

function defineJsonProperty(target: JsonObject, key: string, value: JsonValue): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}
