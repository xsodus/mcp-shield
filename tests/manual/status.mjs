import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'mcp-shield-status-'));
const cli = join(process.cwd(), 'dist/cli/index.js');
function run(state, ...args) {
  return spawnSync(process.execPath, [cli, 'status', ...args], {
    encoding: 'utf8', env: { ...process.env, MCP_SHIELD_STATE_DIR: state },
  });
}
try {
  const valid = join(root, 'valid');
  mkdirSync(valid);
  const settings = {
    version: 1, mode: 'original', originalConfirmed: true, activeModel: 'synthetic-model',
    limits: { contextTokens: 4096, targetTokens: 2048, overlapTokens: 256, outputReserveTokens: 1024,
      safetyReserveTokens: 512, maxActiveInference: 1, maxWaitingResponses: 8, idleTimeoutMs: 300000,
      chunkDeadlineMs: 10000, responseDeadlineMs: 60000, maxFrameBytes: 1048576, maxResponseTokens: 50000 },
  };
  writeFileSync(join(valid, 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(valid, 'models.json'), JSON.stringify({ version: 1, models: [
    { id: 'synthetic-model', path: '/SYNTHETIC_PRIVATE_PATH/model.gguf', sha256: 'a'.repeat(64), source: 'catalog' },
  ] }));
  const json = run(valid, '--json');
  assert.equal(json.status, 0, json.stderr);
  const value = JSON.parse(json.stdout);
  assert.equal(value.policyMode, 'original');
  assert.equal(value.runtimeActivation, 'not-observed');
  assert.equal(value.model.registration, 'registered');
  assert.equal(value.model.source, 'catalog');
  assert.equal(value.model.validation, 'unverified');
  assert.equal(value.model.readiness, 'unverified');
  assert.equal(value.productionIsolation, 'unverified');
  assert.doesNotMatch(json.stdout, /SYNTHETIC_PRIVATE_PATH|synthetic-model|[a-f0-9]{64}/);
  const human = run(valid);
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, 'Settings: configured\nConfigured policy mode: original\nRuntime activation: not-observed\nConfigured coverage: not-observed\nObserved connections: not-observed\nModel registry entry: registered\nModel source: catalog\nModel validation: unverified\nModel readiness: unverified\nProduction isolation: unverified\n');
  assert.deepEqual(JSON.parse(json.stdout), {
    settings: 'configured', policyMode: 'original', runtimeActivation: 'not-observed',
    configuredCoverage: 'not-observed', observedConnections: 'not-observed',
    model: { registration: 'registered', source: 'catalog', validation: 'unverified', readiness: 'unverified' },
    productionIsolation: 'unverified',
  });

  const missing = run(join(root, 'missing'), '--json');
  assert.equal(missing.status, 0, missing.stderr);
  assert.deepEqual(JSON.parse(missing.stdout), {
    settings: 'missing', policyMode: 'unavailable', runtimeActivation: 'not-observed',
    configuredCoverage: 'not-observed', observedConnections: 'not-observed',
    model: { registration: 'unknown', source: 'unavailable', validation: 'unverified', readiness: 'unverified' },
    productionIsolation: 'unverified',
  });

  const corrupt = join(root, 'corrupt');
  mkdirSync(corrupt);
  writeFileSync(join(corrupt, 'settings.json'), '{SYNTHETIC_CORRUPT_CANARY');
  writeFileSync(join(corrupt, 'models.json'), JSON.stringify({ version: 1, models: [], unknown: 'SYNTHETIC_UNKNOWN_FIELD' }));
  const invalid = run(corrupt, '--json');
  assert.equal(invalid.status, 0, invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).settings, 'invalid');
  assert.equal(JSON.parse(invalid.stdout).model.registration, 'invalid');
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /SYNTHETIC_CORRUPT_CANARY|SYNTHETIC_UNKNOWN_FIELD|unknown/);

  const unselected = join(root, 'unselected');
  mkdirSync(unselected);
  writeFileSync(join(unselected, 'settings.json'), JSON.stringify({ ...settings, activeModel: null, mode: 'secrets-only', originalConfirmed: undefined }));
  const noSelection = run(unselected, '--json');
  assert.equal(noSelection.status, 0, noSelection.stderr);
  assert.equal(JSON.parse(noSelection.stdout).model.registration, 'not-configured');

  const unresolved = join(root, 'unresolved');
  mkdirSync(unresolved);
  writeFileSync(join(unresolved, 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(unresolved, 'models.json'), JSON.stringify({ version: 1, models: [] }));
  const noRegistryEntry = run(unresolved, '--json');
  assert.equal(noRegistryEntry.status, 0, noRegistryEntry.stderr);
  assert.equal(JSON.parse(noRegistryEntry.stdout).model.registration, 'unknown');

  const linked = join(root, 'linked');
  mkdirSync(linked);
  symlinkSync(join(valid, 'settings.json'), join(linked, 'settings.json'));
  const symlinkStatus = run(linked, '--json');
  assert.equal(symlinkStatus.status, 0, symlinkStatus.stderr);
  assert.equal(JSON.parse(symlinkStatus.stdout).settings, 'unavailable');
  assert.doesNotMatch(symlinkStatus.stdout + symlinkStatus.stderr, /SYNTHETIC_PRIVATE_PATH|synthetic-model|[a-f0-9]{64}/);
  console.log('PASS: built status CLI safely classified valid, missing, corrupt, unselected, unresolved, and symlinked synthetic state; human/JSON output matched and no private canaries escaped.');
} finally { rmSync(root, { recursive: true, force: true }); }
