import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  modelRegistrySchema, resolveStateDirectory, settingsSchema,
  type ModelRegistry, type Settings,
} from '../storage/state.js';

type ReadState<T> = { status: 'configured'; value: T } | { status: 'missing' | 'invalid' };
export type SafeStatus = {
  settings: 'configured' | 'missing' | 'invalid';
  policyMode: 'secrets-only' | 'original' | 'unavailable';
  runtimeActivation: 'not-observed';
  configuredCoverage: 'not-observed';
  observedConnections: 'not-observed';
  model: {
    configuration: 'configured' | 'not-configured' | 'unavailable' | 'invalid';
    source: 'catalog' | 'reference' | 'copy' | 'unavailable';
    validation: 'unverified';
    readiness: 'unverified';
  };
  productionIsolation: 'unverified';
};

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function readState<T>(file: string, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<ReadState<T>> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch (error) { if (isMissing(error)) return { status: 'missing' }; throw error; }
  try {
    const parsed: unknown = JSON.parse(text);
    const result = schema.safeParse(parsed);
    return result.success ? { status: 'configured', value: result.data } : { status: 'invalid' };
  } catch { return { status: 'invalid' }; }
}

/** One explicit allowlisted projection for both human and JSON output. */
export function projectStatus(settings: ReadState<Settings>, models: ReadState<ModelRegistry>): SafeStatus {
  const configuredModel = settings.status === 'configured' && settings.value.activeModel !== null &&
    models.status === 'configured' && models.value.models.find((model) => model.id === settings.value.activeModel);
  return {
    settings: settings.status,
    policyMode: settings.status === 'configured' ? settings.value.mode : 'unavailable',
    runtimeActivation: 'not-observed',
    configuredCoverage: 'not-observed',
    observedConnections: 'not-observed',
    model: {
      configuration: models.status === 'invalid' ? 'invalid' : models.status === 'missing' ? 'unavailable' : configuredModel ? 'configured' : 'not-configured',
      source: configuredModel ? configuredModel.source : 'unavailable',
      validation: 'unverified',
      readiness: 'unverified',
    },
    productionIsolation: 'unverified',
  };
}

export async function readStatus(directory = resolveStateDirectory()): Promise<SafeStatus> {
  const [settings, models] = await Promise.all([
    readState(join(directory, 'settings.json'), settingsSchema),
    readState(join(directory, 'models.json'), modelRegistrySchema),
  ]);
  return projectStatus(settings, models);
}

export function renderStatus(status: SafeStatus): string {
  return [
    `Settings: ${status.settings}`,
    `Configured policy mode: ${status.policyMode}`,
    `Runtime activation: ${status.runtimeActivation}`,
    `Configured coverage: ${status.configuredCoverage}`,
    `Observed connections: ${status.observedConnections}`,
    `Model configuration: ${status.model.configuration}`,
    `Model source: ${status.model.source}`,
    `Model validation: ${status.model.validation}`,
    `Model readiness: ${status.model.readiness}`,
    `Production isolation: ${status.productionIsolation}`,
  ].join('\n');
}
