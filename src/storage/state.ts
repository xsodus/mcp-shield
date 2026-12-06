import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { appendFile, chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { z } from 'zod';

const positive = z.number().int().positive().safe();
export const settingsSchema = z.strictObject({
  version: z.literal(1),
  mode: z.enum(['rules-only', 'rules+ollama', 'original']),
  originalConfirmed: z.literal(true).optional(),
  activeModel: z.string().min(1).max(128).nullable(),
  ollama: z.strictObject({ model: z.string().min(1).max(128), digest: z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/), localOnlyAssurance: z.literal(true) }).nullable().optional(),
  limits: z.strictObject({
    contextTokens: positive, targetTokens: positive, overlapTokens: z.number().int().nonnegative().safe(),
    outputReserveTokens: positive, safetyReserveTokens: positive, maxActiveInference: z.literal(1),
    maxWaitingResponses: z.number().int().nonnegative().safe(), idleTimeoutMs: positive,
    chunkDeadlineMs: positive, responseDeadlineMs: positive, maxFrameBytes: positive, maxResponseTokens: positive,
  }).refine((v) => v.overlapTokens < v.targetTokens && v.targetTokens + v.outputReserveTokens + v.safetyReserveTokens <= v.contextTokens && v.chunkDeadlineMs <= v.responseDeadlineMs),
}).refine((s) => (s.mode === 'original') === (s.originalConfirmed === true))
  .refine((s) => s.mode !== 'rules+ollama' || s.ollama !== null && s.ollama !== undefined);
export type Settings = z.infer<typeof settingsSchema>;
const legacySettingsSchema = z.strictObject({
  version: z.literal(1), mode: z.literal('secrets-only'),
  activeModel: z.string().min(1).max(128).nullable(),
  ollama: z.null().optional(),
  limits: z.strictObject({
    contextTokens: positive, targetTokens: positive, overlapTokens: z.number().int().nonnegative().safe(),
    outputReserveTokens: positive, safetyReserveTokens: positive, maxActiveInference: z.literal(1),
    maxWaitingResponses: z.number().int().nonnegative().safe(), idleTimeoutMs: positive,
    chunkDeadlineMs: positive, responseDeadlineMs: positive, maxFrameBytes: positive, maxResponseTokens: positive,
  }).refine((v) => v.overlapTokens < v.targetTokens && v.targetTokens + v.outputReserveTokens + v.safetyReserveTokens <= v.contextTokens && v.chunkDeadlineMs <= v.responseDeadlineMs),
});
export const defaultSettings: Settings = {
  version: 1, mode: 'rules-only', activeModel: null, ollama: null,
  limits: { contextTokens: 4096, targetTokens: 2048, overlapTokens: 256, outputReserveTokens: 1024,
    safetyReserveTokens: 512, maxActiveInference: 1, maxWaitingResponses: 8, idleTimeoutMs: 300000,
    chunkDeadlineMs: 10000, responseDeadlineMs: 60000, maxFrameBytes: 1048576, maxResponseTokens: 50000 },
};

const modelSchema = z.strictObject({
  id: z.string().min(1).max(128), path: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  source: z.enum(['catalog', 'reference', 'copy']),
});
export const modelRegistrySchema = z.strictObject({ version: z.literal(1), models: z.array(modelSchema).max(1000) })
  .refine((v) => new Set(v.models.map((model) => model.id)).size === v.models.length);
export type ModelRegistry = z.infer<typeof modelRegistrySchema>;
const auditEventSchema = z.strictObject({
  version: z.literal(1), time: z.iso.datetime(), action: z.enum(['settings-updated', 'model-registry-updated']),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

export class StateError extends Error {
  constructor(message: string) { super(message); this.name = 'StateError'; }
}

/** Resolve one per-user state directory. Overrides are useful for isolated profiles. */
export function resolveStateDirectory(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.MCP_SHIELD_STATE_DIR) {
    if (!isAbsolute(env.MCP_SHIELD_STATE_DIR)) throw new StateError('MCP_SHIELD_STATE_DIR must be an absolute path.');
    return env.MCP_SHIELD_STATE_DIR;
  }
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'mcp-shield');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'mcp-shield');
  return join(env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(homedir(), '.local', 'state'), 'mcp-shield');
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

export class StateStore {
  constructor(readonly directory = resolveStateDirectory()) {
    if (!isAbsolute(directory)) throw new StateError('State directory must be an absolute path.');
  }

  private async prepare(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await chmod(this.directory, 0o700);
  }

  private async read<T>(name: string, schema: z.ZodType<T>, fallback: () => T): Promise<T> {
    let raw: string;
    try { raw = await readFile(join(this.directory, name), 'utf8'); }
    catch (error) { if (isMissing(error)) return fallback(); throw new StateError(`Cannot read ${name}; check state directory permissions.`); }
    try { return schema.parse(JSON.parse(raw) as unknown); }
    catch { throw new StateError(`Invalid ${name}; forwarding must remain disabled. Restore a valid backup or move the file aside and reconfigure.`); }
  }

  async readSettings(): Promise<Settings> {
    return this.read('settings.json', settingsSchema, () => structuredClone(defaultSettings));
  }
  async readModels(): Promise<ModelRegistry> {
    return this.read('models.json', modelRegistrySchema, () => ({ version: 1, models: [] }));
  }

  private async locked<T>(name: string, fn: () => Promise<T>): Promise<T> {
    await this.prepare();
    const lock = join(this.directory, `.${name}.lock`);
    // Never steal a lock: an interrupted writer requires explicit recovery, avoiding lost updates.
    const deadline = Date.now() + 5000;
    for (;;) {
      try { await mkdir(lock, { mode: 0o700 }); break; }
      catch (error) {
        if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'EEXIST') {
          throw new StateError('Cannot lock state; check state directory permissions.');
        }
        if (Date.now() >= deadline) throw new StateError(`State is locked (${name}). Retry; if no writer is running, remove the stale lock directory.`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    try { return await fn(); } finally { await rm(lock, { recursive: true, force: true }); }
  }

  private async writeAtomic(name: string, value: unknown): Promise<void> {
    const destination = join(this.directory, name);
    const temporary = join(this.directory, `.${name}.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8'); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, destination);
      // Sync the directory so a successful rename survives a crash on supported systems.
      if (process.platform !== 'win32') {
        const dir = await open(dirname(destination), 'r');
        try { await dir.sync(); } finally { await dir.close(); }
      }
    } finally { await rm(temporary, { force: true }); }
  }

  // Serialize the final Original authorization and stdout write with policy changes.
  async withSettingsForRelease(release: (current: Settings) => void | Promise<void>): Promise<void> {
    await this.locked('settings', async () => { await release(await this.readSettings()); });
  }

  async updateSettings(change: (current: Settings) => Settings): Promise<Settings> {
    return this.locked('settings', async () => {
      const next = settingsSchema.parse(change(await this.readSettings()));
      await this.writeAtomic('settings.json', next);
      return next;
    });
  }

  /** Activate the current Rules-only mode, explicitly migrating the retired Secrets-only record. */
  async activateRulesOnly(): Promise<Settings> {
    return this.locked('settings', async () => {
      let raw: string;
      try { raw = await readFile(join(this.directory, 'settings.json'), 'utf8'); }
      catch (error) {
        if (!isMissing(error)) throw new StateError('Cannot read settings.json; check state directory permissions.');
        const next = structuredClone(defaultSettings);
        await this.writeAtomic('settings.json', next);
        return next;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(raw) as unknown; }
      catch { throw new StateError('Invalid settings.json; forwarding must remain disabled. Restore a valid backup or move the file aside and reconfigure.'); }
      const current = settingsSchema.safeParse(parsed);
      if (current.success) {
        const next = { ...current.data, mode: 'rules-only' as const, ollama: null };
        delete next.originalConfirmed;
        await this.writeAtomic('settings.json', next);
        return next;
      }
      const legacyResult = legacySettingsSchema.safeParse(parsed);
      if (!legacyResult.success) {
        throw new StateError('Invalid settings.json; forwarding must remain disabled. Restore a valid backup or move the file aside and reconfigure.');
      }
      const next = settingsSchema.parse({ ...legacyResult.data, mode: 'rules-only', activeModel: null });
      await this.writeAtomic('settings.json', next);
      return next;
    });
  }
  async updateModels(change: (current: ModelRegistry) => ModelRegistry): Promise<ModelRegistry> {
    return this.locked('models', async () => {
      const next = modelRegistrySchema.parse(change(await this.readModels()));
      await this.writeAtomic('models.json', next);
      return next;
    });
  }
  async appendAudit(event: AuditEvent): Promise<void> {
    const safe = auditEventSchema.parse(event);
    await this.locked('audit', async () => {
      await appendFile(join(this.directory, 'audit.jsonl'), `${JSON.stringify(safe)}\n`, { mode: 0o600 });
    });
  }
}
