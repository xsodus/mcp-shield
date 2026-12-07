import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCandidateArm } from '../../benchmarks/synthetic-v1/heldout-comparison.mjs';
import { expectedFixtureSha256 } from '../../benchmarks/synthetic-v1/heldout-v1/validate.mjs';

test('candidate seam masks values and accepts a valid no-candidate request', async () => {
  const seen = [];
  const classifier = request => { seen.push(request); return { fieldId: request.fieldId, verdicts: request.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' })) }; };
  await runCandidateArm('plain clean text', classifier, 'field-clean');
  const preserved = await runCandidateArm('api_key=SYNTHETIC_VALUE_ALPHA_EN', classifier, 'field-secret');
  assert.equal(seen[0].candidateIds.length, 0);
  assert.equal(seen[1].context.includes('SYNTHETIC_VALUE_ALPHA_EN'), false);
  assert.equal(preserved.output.result.content[0].text, 'api_key=SYNTHETIC_VALUE_ALPHA_EN');
  const partial = await runCandidateArm('alphaVALUE1 betaVALUE2', async request => ({ fieldId: request.fieldId, verdicts: request.candidateIds.map((candidateId, index) => ({ candidateId, action: index === 0 ? 'redact' : 'preserve' })) }), 'field-partial');
  assert.equal(partial.output.result.content[0].text, '[REDACTED] betaVALUE2');
  const duplicate = await runCandidateArm('alphaVALUE1 betaVALUE2', request => ({ fieldId: request.fieldId, verdicts: [...request.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' })), { candidateId: request.candidateIds[0], action: 'redact' }] }), 'field-duplicate');
  assert.equal(duplicate.action, 'blocked-by-error'); assert.equal(duplicate.failureKind, 'harness');
});

test('held-out comparison emits bounded hermetic aggregate report', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'heldout-comparison-')); const output = join(directory, 'report.json');
  try {
    const child = spawn(process.execPath, ['benchmarks/synthetic-v1/heldout-comparison.mjs', '--mock', output], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.equal(code, 0);
    const report = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(report.status, 'COMPLETE'); assert.equal(report.corpus.cases, 120); assert.equal(report.corpus.sha256, expectedFixtureSha256); assert.equal(report.model.realInference, false);
    assert.deepEqual(Object.keys(report.modes), ['rules-only', 'rules+ollama-fixture', 'candidate-id+ollama-fixture']);
    for (const mode of Object.values(report.modes)) { assert.equal(mode.samples, 240); assert.equal(mode.resources.daemonCpu, 'not measured'); assert.ok(!('rows' in mode)); }
    assert.equal(JSON.stringify(report).includes('SYNTH'), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('comparison refuses to overwrite an existing report', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'heldout-comparison-overwrite-')); const output = join(directory, 'report.json');
  try {
    await writeFile(output, 'sentinel\n', { flag: 'wx' });
    const child = spawn(process.execPath, ['benchmarks/synthetic-v1/heldout-comparison.mjs', '--mock', output], { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'] });
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.notEqual(code, 0); assert.equal(await readFile(output, 'utf8'), 'sentinel\n');
  } finally { await rm(directory, { recursive: true, force: true }); }
});
