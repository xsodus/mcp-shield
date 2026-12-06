import { join } from 'node:path';
import { readBoundedUtf8File } from '../integrations/bounded-file.js';
import {
  modelRegistrySchema, resolveStateDirectory, settingsSchema,
  type ModelRegistry, type Settings,
} from '../storage/state.js';

type ReadState<T> = { status: 'configured'; value: T } | { status: 'missing' | 'unavailable' | 'invalid' };
export type SafeStatus = {
  settings: 'configured' | 'missing' | 'unavailable' | 'invalid';
  policyMode: 'rules-only' | 'rules+ollama' | 'original' | 'unavailable';
  runtimeActivation: 'not-observed';
  configuredCoverage: 'not-observed';
  observedConnections: 'not-observed';
  model: {
    registration: 'registered' | 'not-configured' | 'unknown' | 'unavailable' | 'invalid';
    source: 'catalog' | 'reference' | 'copy' | 'unavailable';
    validation: 'unverified';
    readiness: 'unverified';
  };
  productionIsolation: 'unverified';
};

const MAX_STATE_FILE_BYTES = 1_048_576;

async function readState<T>(file: string, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<ReadState<T>> {
  const read = await readBoundedUtf8File(file, MAX_STATE_FILE_BYTES);
  if (read.status !== 'read') return { status: read.status };
  try {
    const parsed: unknown = JSON.parse(read.text);
    const result = schema.safeParse(parsed);
    return result.success ? { status: 'configured', value: result.data } : { status: 'invalid' };
  } catch { return { status: 'invalid' }; }
}

/** One explicit allowlisted projection for both human and JSON output. */
export function projectStatus(settings: ReadState<Settings>, models: ReadState<ModelRegistry>): SafeStatus {
  const selectedModel = settings.status === 'configured' ? settings.value.activeModel : undefined;
  const registeredModel = selectedModel && models.status === 'configured'
    ? models.value.models.find((model) => model.id === selectedModel) : undefined;
  let registration: SafeStatus['model']['registration'];
  if (settings.status === 'invalid') registration = 'invalid';
  else if (settings.status === 'unavailable') registration = 'unavailable';
  else if (settings.status === 'missing') registration = 'unknown';
  else if (selectedModel === null) registration = 'not-configured';
  else if (models.status === 'invalid') registration = 'invalid';
  else if (models.status === 'missing' || models.status === 'unavailable') registration = 'unavailable';
  else registration = registeredModel ? 'registered' : 'unknown';
  return {
    settings: settings.status,
    policyMode: settings.status === 'configured' ? settings.value.mode : 'unavailable',
    runtimeActivation: 'not-observed',
    configuredCoverage: 'not-observed',
    observedConnections: 'not-observed',
    model: {
      registration,
      source: registeredModel ? registeredModel.source : 'unavailable',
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
    `Model registry entry: ${status.model.registration}`,
    `Model source: ${status.model.source}`,
    `Model validation: ${status.model.validation}`,
    `Model readiness: ${status.model.readiness}`,
    `Production isolation: ${status.productionIsolation}`,
  ].join('\n');
}
