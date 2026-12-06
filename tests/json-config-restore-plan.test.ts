import { describe, expect, it } from 'vitest';
import { planJsonMcpServerRestore, type JsonObject } from '../src/integrations/json-config-restore-plan.js';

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
});
