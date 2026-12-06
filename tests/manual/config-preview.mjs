import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// This manual check writes and reads only a synthetic temporary JSON file.
const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-preview-manual-'));
try {
  const file = join(directory, 'synthetic.json');
  await writeFile(file, JSON.stringify({ mcpServers: {
    privateName: { command: 'synthetic-command', args: ['synthetic-arg'] },
    remoteName: { type: 'http', url: 'https://synthetic.invalid' },
  } }));
  const result = spawnSync(process.execPath, ['dist/cli/index.js', 'preview', file], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '[{"index":1,"transport":"local-stdio"},{"index":2,"transport":"remote-unsupported"}]\n');
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stdout, /privateName|remoteName|synthetic-command|synthetic-arg|synthetic\.invalid/);
  process.stdout.write('PASS: built CLI previewed one synthetic regular JSON file with ordinal classes only.\n');
} finally {
  await rm(directory, { recursive: true, force: true });
}
