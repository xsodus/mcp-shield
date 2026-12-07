import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('held-out comparison emits bounded hermetic aggregate report', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'heldout-comparison-')); const output = join(directory, 'report.json');
  try {
    const child = spawn(process.execPath, ['benchmarks/synthetic-v1/heldout-comparison.mjs', '--mock', output], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.equal(code, 0);
    const report = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(report.status, 'COMPLETE'); assert.equal(report.corpus.cases, 120); assert.equal(report.model.realInference, false);
    assert.deepEqual(Object.keys(report.modes), ['rules-only', 'rules+ollama-fixture', 'candidate-id+ollama-fixture']);
    for (const mode of Object.values(report.modes)) { assert.equal(mode.samples, 240); assert.equal(mode.resources.daemonCpu, 'not measured'); assert.ok(!('rows' in mode)); }
    assert.equal(JSON.stringify(report).includes('SYNTH'), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
