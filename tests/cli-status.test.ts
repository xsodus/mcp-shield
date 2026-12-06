import { describe, expect, it } from 'vitest';
import { defaultSettings, type ModelRegistry, type Settings } from '../src/storage/state.js';
import { projectStatus } from '../src/cli/status.js';

const emptyModels: ModelRegistry = { version: 1, models: [] };
const loadedModels = { status: 'configured' as const, value: emptyModels };

describe('safe status projection model classification', () => {
  it('reports valid settings without an active model as not configured', () => {
    const settings: Settings = { ...structuredClone(defaultSettings), activeModel: null };
    const status = projectStatus({ status: 'configured', value: settings }, { status: 'missing' });
    expect(status.model.registration).toBe('not-configured');
    expect(status.model.validation).toBe('unverified');
    expect(status.model.readiness).toBe('unverified');
  });

  it('keeps an unresolved selected model unknown and a registry match only registered', () => {
    const settings: Settings = { ...structuredClone(defaultSettings), activeModel: 'synthetic-model' };
    expect(projectStatus({ status: 'configured', value: settings }, loadedModels).model.registration).toBe('unknown');
    const models: ModelRegistry = { version: 1, models: [
      { id: 'synthetic-model', path: '/synthetic/model.gguf', sha256: 'a'.repeat(64), source: 'copy' },
    ] };
    const selected = projectStatus({ status: 'configured', value: settings }, { status: 'configured', value: models });
    expect(selected.model.registration).toBe('registered');
    expect(selected.model.source).toBe('copy');
    expect(selected.model.validation).toBe('unverified');
    expect(selected.model.readiness).toBe('unverified');
  });

  it('does not infer a model selection from missing or invalid settings', () => {
    expect(projectStatus({ status: 'missing' }, loadedModels).model.registration).toBe('unknown');
    expect(projectStatus({ status: 'invalid' }, loadedModels).model.registration).toBe('invalid');
    expect(projectStatus({ status: 'unavailable' }, loadedModels).model.registration).toBe('unavailable');
  });
});
