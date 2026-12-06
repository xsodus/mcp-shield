import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('CLI', () => {
  it('prints help', () => {
    const output = execFileSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', '--help'], { encoding: 'utf8' });
    expect(output).toContain('Usage: mcp-shield');
  });

  it('previews exactly one synthetic local JSON file without exposing its contents', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-cli-preview-'));
    try {
      const path = join(directory, 'synthetic.json');
      await writeFile(path, JSON.stringify({ mcpServers: {
        'SYNTHETIC_SERVER_NAME': { command: 'SYNTHETIC_COMMAND', args: ['SYNTHETIC_ARG'], env: { TOKEN: 'SYNTHETIC_SECRET' } },
      } }));
      const output = execFileSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', 'preview', path], { encoding: 'utf8' });
      expect(output).toBe('[{"index":1,"transport":"local-stdio"}]\n');
      expect(output).not.toMatch(/SYNTHETIC_SERVER_NAME|SYNTHETIC_COMMAND|SYNTHETIC_ARG|SYNTHETIC_SECRET/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('keeps all output generic for an unreadable explicit path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-cli-preview-'));
    const missingPath = join(directory, 'SYNTHETIC_SECRET.json');
    try {
      const { spawnSync } = await import('node:child_process');
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', 'preview', missingPath], { encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('Could not preview JSON configuration.\n');
      expect(result.stderr).not.toContain(missingPath);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
