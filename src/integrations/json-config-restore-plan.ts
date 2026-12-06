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
