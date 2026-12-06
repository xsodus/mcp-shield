import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { defaultSettings, resolveStateDirectory, StateStore } from '../src/storage/state.js';

const directories: string[] = [];
async function store(): Promise<StateStore> {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-state-'));
  directories.push(directory);
  return new StateStore(directory);
}
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe('persistent state', () => {
  it('uses protected defaults on a fresh install and stores separate validated files', async () => {
    const state = await store();
    expect(await state.readSettings()).toEqual(defaultSettings);
    expect(await state.readModels()).toEqual({ version: 1, models: [] });
    await state.updateSettings((settings) => settings);
    await state.updateModels((models) => models);
    await state.appendAudit({ version: 1, time: '2026-12-06T00:00:00Z', action: 'settings-updated' });
    expect(JSON.parse(await readFile(join(state.directory, 'audit.jsonl'), 'utf8'))).toEqual({ version: 1, time: '2026-12-06T00:00:00Z', action: 'settings-updated' });
    if (process.platform !== 'win32') {
      expect((await stat(state.directory)).mode & 0o777).toBe(0o700);
      expect((await stat(join(state.directory, 'settings.json'))).mode & 0o777).toBe(0o600);
    }
    expect(() => resolveStateDirectory({ MCP_SHIELD_STATE_DIR: 'relative' })).toThrow('absolute');
  });

  it('serializes read-modify-write updates across separate processes', async () => {
    const state = await store();
    await Promise.all(Array.from({ length: 8 }, () => promisify(execFile)(process.execPath, ['--import', 'tsx', 'tests/fixtures/update-state.mjs', state.directory])));
    expect((await state.readSettings()).limits.maxWaitingResponses).toBe(16);
    expect((await readdir(state.directory)).sort()).toEqual(['settings.json']);
  });

  it('ignores interrupted temporary writes and refuses corrupt or unsupported settings', async () => {
    const state = await store();
    await state.updateSettings((settings) => settings);
    await writeFile(join(state.directory, '.settings.json.interrupted.tmp'), '{');
    expect(await state.readSettings()).toEqual(defaultSettings);
    for (const invalid of ['{', JSON.stringify({ ...defaultSettings, version: 2 }), JSON.stringify({ ...defaultSettings, mode: 'unsafe' })]) {
      await writeFile(join(state.directory, 'settings.json'), invalid);
      await expect(state.readSettings()).rejects.toThrow('forwarding must remain disabled');
      await expect(state.updateSettings((settings) => settings)).rejects.toThrow('forwarding must remain disabled');
      expect(await readFile(join(state.directory, 'settings.json'), 'utf8')).toBe(invalid);
    }
  });

  it('rejects invalid updates and audit payloads without persisting them', async () => {
    const state = await store();
    await expect(state.updateSettings((settings) => ({ ...settings, limits: { ...settings.limits, overlapTokens: 2048 } }))).rejects.toThrow();
    expect(await state.readSettings()).toEqual(defaultSettings);
    await expect(state.appendAudit({ version: 1, time: '2026-12-06T00:00:00Z', action: 'settings-updated', secret: 'synthetic-canary' } as never)).rejects.toThrow();
    expect(await readdir(state.directory)).toEqual([]);
  });

  it('migrates a valid retired Secrets-only record under the settings lock', async () => {
    const state = await store();
    const legacy = { ...defaultSettings, mode: 'secrets-only', activeModel: 'retired-synthetic-model' };
    await writeFile(join(state.directory, 'settings.json'), JSON.stringify(legacy));
    await expect(state.readSettings()).rejects.toThrow('forwarding must remain disabled');
    const migrated = await state.activateRulesOnly();
    expect(migrated.mode).toBe('rules-only');
    expect(migrated.activeModel).toBeNull();
    expect(JSON.parse(await readFile(join(state.directory, 'settings.json'), 'utf8'))).toEqual(defaultSettings);
  });

  it('does not migrate malformed or contradictory retired state', async () => {
    const state = await store();
    for (const legacy of [
      { ...defaultSettings, mode: 'secrets-only', originalConfirmed: false },
      { ...defaultSettings, mode: 'secrets-only', activeModel: undefined },
      { ...defaultSettings, mode: 'secrets-only', limits: { ...defaultSettings.limits, maxFrameBytes: 'large' } },
    ]) {
      await writeFile(join(state.directory, 'settings.json'), JSON.stringify(legacy));
      await expect(state.activateRulesOnly()).rejects.toThrow('forwarding must remain disabled');
      expect(JSON.parse(await readFile(join(state.directory, 'settings.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(legacy)));
    }
  });

  it('fails safely on a stale lock and permits explicit recovery', async () => {
    const state = await store();
    await mkdir(join(state.directory, '.settings.lock'));
    await expect(state.updateSettings((settings) => settings)).rejects.toThrow('if no writer is running');
    expect(await state.readSettings()).toEqual(defaultSettings);
    await rm(join(state.directory, '.settings.lock'), { recursive: true });
    await state.updateSettings((settings) => settings);
    expect(await state.readSettings()).toEqual(defaultSettings);
  }, 10000);
});
