import { describe, expect, it } from 'vitest';
import { planJsonMcpServerRestore, planJsonMcpServerRestoreBatch, type JsonObject } from '../src/integrations/json-config-restore-plan.js';

describe('in-memory JSON MCP config restore planner', () => {
  const original: JsonObject = {
    selected: { command: 'synthetic-original', args: ['original'], env: { TOKEN: 'SYNTHETIC_ORIGINAL' } },
    unrelated: { command: 'synthetic-unrelated', args: ['kept'] },
  };
  const expected: JsonObject = {
    selected: { command: 'mcp-shield', args: ['synthetic-wrapper'], env: { TOKEN: 'SYNTHETIC_ORIGINAL' } },
    unrelated: { command: 'synthetic-unrelated', args: ['kept'] },
  };

  it('restores only the selected entry and repeats as an explicit no-op', () => {
    const current: JsonObject = {
      selected: { command: 'mcp-shield', args: ['synthetic-wrapper'], env: { TOKEN: 'SYNTHETIC_ORIGINAL' } },
      unrelated: { command: 'user-edited-unrelated', args: ['preserve this edit'] },
      added: { command: 'user-added' },
    };
    const first = planJsonMcpServerRestore('selected', original, expected, current);
    expect(first.diagnostic).toEqual({ status: 'restore', reason: 'selected-entry-matches-expected' });
    expect(first.servers).toEqual({ ...current, selected: original.selected });
    expect(current.selected).toEqual(expected.selected);

    const second = planJsonMcpServerRestore('selected', original, expected, first.servers);
    expect(second.diagnostic).toEqual({ status: 'noop', reason: 'selected-entry-matches-original' });
    expect(second.servers).toEqual(first.servers);
  });

  it('reports conflict and preserves a user edit to the selected entry', () => {
    const edited = { ...expected, selected: { command: 'user-command', args: ['user-args'] } };
    const result = planJsonMcpServerRestore('selected', original, expected, edited);
    expect(result.diagnostic).toEqual({ status: 'conflict', reason: 'selected-entry-changed' });
    expect(result.servers).toEqual(edited);
    expect(JSON.stringify(result.diagnostic)).not.toMatch(/user-command|user-args/);
  });

  it('detects entry addition and removal as changes when inconsistent with the expected state', () => {
    const added = { ...expected, selected: { command: 'user-added-command' } };
    const addition = planJsonMcpServerRestore('selected', original, { unrelated: original.unrelated! }, added);
    expect(addition.diagnostic.status).toBe('conflict');

    const removed = { unrelated: expected.unrelated! };
    const removal = planJsonMcpServerRestore('selected', original, expected, removed);
    expect(removal.diagnostic.status).toBe('conflict');
  });

  it('restores and removes entries when absence is the original state', () => {
    const originalAbsent: JsonObject = { other: { enabled: true } };
    const expectedPresent: JsonObject = { ...originalAbsent, fresh: { command: 'synthetic-wrapper' } };
    const removedAgain: JsonObject = { ...originalAbsent };
    const restore = planJsonMcpServerRestore('fresh', originalAbsent, expectedPresent, expectedPresent);
    expect(restore.diagnostic.status).toBe('restore');
    expect(Object.hasOwn(restore.servers, 'fresh')).toBe(false);
    const repeat = planJsonMcpServerRestore('fresh', originalAbsent, expectedPresent, removedAgain);
    expect(repeat.diagnostic.status).toBe('noop');
  });

  it('compares JSON objects independent of property order, including nested objects', () => {
    const expectedReordered: JsonObject = {
      unrelated: { command: 'synthetic-unrelated', args: ['kept'] },
      selected: { env: { TOKEN: 'SYNTHETIC_ORIGINAL' }, args: ['synthetic-wrapper'], command: 'mcp-shield' },
    };
    expect(planJsonMcpServerRestore('selected', original, expected, expectedReordered).diagnostic.status).toBe('restore');
  });

  it('keeps prototype-named entries as own data properties without changing prototypes', () => {
    const prototypeEntry = JSON.parse('{"__proto__":{"command":"synthetic-proto"},"constructor":{"command":"synthetic-constructor"}}') as JsonObject;
    const expectedWithWrapper = JSON.parse('{"__proto__":{"command":"synthetic-wrapper"},"constructor":{"command":"synthetic-constructor"}}') as JsonObject;
    const current = JSON.parse('{"__proto__":{"command":"synthetic-wrapper"},"constructor":{"command":"synthetic-constructor"},"unrelated":{"command":"kept"}}') as JsonObject;
    const originalPrototype: unknown = Object.getPrototypeOf(current);
    const result = planJsonMcpServerRestore('__proto__', prototypeEntry, expectedWithWrapper, current);

    expect(result.diagnostic.status).toBe('restore');
    expect(Object.getPrototypeOf(result.servers)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(current)).toBe(originalPrototype);
    expect(Object.hasOwn(result.servers, '__proto__')).toBe(true);
    expect(result.servers['__proto__']).toEqual({ command: 'synthetic-proto' });
    expect(result.servers.constructor).toEqual({ command: 'synthetic-constructor' });
    expect(result.servers.unrelated).toEqual({ command: 'kept' });
  });

  it('returns only fixed status and reason diagnostics', () => {
    const conflict = planJsonMcpServerRestore('private-name', original, expected, {
      'private-name': { password: 'SYNTHETIC_SECRET' },
    });
    expect(conflict.diagnostic).toEqual({ status: 'conflict', reason: 'selected-entry-changed' });
    expect(JSON.stringify(conflict.diagnostic)).not.toMatch(/SYNTHETIC_SECRET|private-name/);
  });

  it('plans every batch entry against one snapshot and preserves unrelated changes', () => {
    const batchOriginal: JsonObject = { one: { command: 'old-one' }, two: { command: 'old-two' }, same: { command: 'old-same' } };
    const batchExpected: JsonObject = { one: { command: 'wrapped-one' }, two: { command: 'wrapped-two' }, same: { command: 'wrapped-same' } };
    const batchCurrent: JsonObject = {
      one: { command: 'wrapped-one' }, two: { command: 'user-edit' },
      same: { command: 'old-same' }, extra: { command: 'unrelated-edit' },
    };
    const result = planJsonMcpServerRestoreBatch(['one', 'two', 'same'], batchOriginal, batchExpected, batchCurrent);
    expect(result.counts).toEqual({ restore: 1, unchanged: 1, conflict: 1 });
    expect(result.results).toEqual([
      { ordinal: 1, status: 'restore' }, { ordinal: 2, status: 'conflict' }, { ordinal: 3, status: 'noop' },
    ]);
    expect(result.servers).toEqual({ ...batchCurrent, one: batchOriginal.one });
    expect(result.servers.extra).toEqual(batchCurrent.extra);
    expect(JSON.stringify({ results: result.results, counts: result.counts })).not.toMatch(/one|two|user-edit|wrapped|command/);
    expect(batchCurrent.one).toEqual(batchExpected.one);
  });

  it('repeats as unchanged and rejects ambiguous selections or non-JSON maps', () => {
    const once = planJsonMcpServerRestoreBatch(['selected'], original, expected, expected);
    const twice = planJsonMcpServerRestoreBatch(['selected'], original, expected, once.servers);
    expect(once.counts.restore).toBe(1);
    expect(twice.counts.unchanged).toBe(1);
    expect(() => planJsonMcpServerRestoreBatch(['selected', 'selected'], original, expected, expected)).toThrow(TypeError);
    expect(() => planJsonMcpServerRestoreBatch([' '], original, expected, expected)).toThrow(TypeError);
    expect(() => planJsonMcpServerRestoreBatch(['selected'], original, expected, { bad: undefined } as unknown as JsonObject)).toThrow(TypeError);
  });

  it('accepts dense ordinary JSON arrays and clones their nested values', () => {
    const before = { selected: { command: 'synthetic-wrapped', args: ['one', { value: 2 }] } } as JsonObject;
    const source = { selected: { command: 'synthetic-original', args: ['original', { value: 1 }] } } as JsonObject;
    const planned = planJsonMcpServerRestoreBatch(['selected'], source, before, before);
    expect(planned.servers.selected).toEqual(source.selected);
    expect(planned.servers.selected).not.toBe(source.selected);
    expect((planned.servers.selected as JsonObject).args).not.toBe((source.selected as JsonObject).args);
  });

  it('rejects sparse and accessor selection arrays without invoking getters', () => {
    const sparse = new Array(1) as string[];
    expect(() => planJsonMcpServerRestoreBatch(sparse, original, expected, expected)).toThrow('Invalid synthetic restore batch input');

    let reads = 0;
    const accessor = [] as unknown as string[];
    Object.defineProperty(accessor, '0', { enumerable: true, configurable: true, get: () => { reads += 1; return 'selected'; } });
    Object.defineProperty(accessor, 'length', { value: 1 });
    expect(() => planJsonMcpServerRestoreBatch(accessor, original, expected, expected)).toThrow('Invalid synthetic restore batch input');
    expect(reads).toBe(0);
  });

  it('rejects accessor, sparse, and custom-property value arrays without invoking getters', () => {
    let reads = 0;
    const accessorArray: unknown[] = [];
    Object.defineProperty(accessorArray, '0', { enumerable: true, configurable: true, get: () => { reads += 1; return 'value'; } });
    Object.defineProperty(accessorArray, 'length', { value: 1 });
    const sparseArray = new Array(1);
    const customArray = ['value'] as unknown[] & { extra?: string };
    customArray.extra = 'not JSON';
    const frozenArray = Object.freeze(['value']);

    for (const value of [accessorArray, sparseArray, customArray, frozenArray]) {
      const invalidOriginal: JsonObject = { selected: value as never };
      expect(() => planJsonMcpServerRestoreBatch(['selected'], invalidOriginal, expected, expected)).toThrow('Invalid synthetic restore batch input');
    }
    expect(reads).toBe(0);
  });

  it('rejects object accessors without invoking them and returns only fixed validation errors', () => {
    let reads = 0;
    const accessorObject = {} as JsonObject;
    Object.defineProperty(accessorObject, 'selected', { enumerable: true, configurable: true, get: () => { reads += 1; return { command: 'synthetic' }; } });
    expect(() => planJsonMcpServerRestoreBatch(['selected'], accessorObject, expected, expected)).toThrow('Invalid synthetic restore batch input');
    expect(reads).toBe(0);
  });
});
