import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_CONFIG_BYTES, PREVIEW_ERROR, previewJsonMcpConfig, previewJsonMcpConfigFile } from '../src/integrations/json-config-preview.js';

describe('read-only JSON MCP config preview', () => {
  it('classifies local, remote, and unsupported entries without exposing data', () => {
    const raw = JSON.stringify({ mcpServers: {
      local: { command: 'secret-command', args: ['secret-arg'], env: { TOKEN: 'secret' }, extra: 1 },
      remote: { type: 'http', url: 'https://private.example', headers: { Authorization: 'secret' } },
      urlOnly: { url: 'https://private.example' },
      remoteMissingUrl: { type: 'sse' },
      conflict: { type: 'http', url: 'https://private.example', command: 'secret-command' },
      emptyCommand: { command: '  ' },
      unknownType: { type: 'custom', url: 'https://private.example' },
      stdioType: { type: 'stdio', command: 'node' },
      broken: { args: ['secret'] },
    }, unrelated: { credential: 'secret' } });
    const original = raw;
    const result = previewJsonMcpConfig(raw);
    expect(result).toEqual([
      { index: 1, transport: 'local-stdio' },
      { index: 2, transport: 'remote-unsupported' },
      { index: 3, transport: 'unsupported' },
      { index: 4, transport: 'unsupported' },
      { index: 5, transport: 'unsupported' },
      { index: 6, transport: 'unsupported' },
      { index: 7, transport: 'unsupported' },
      { index: 8, transport: 'local-stdio' },
      { index: 9, transport: 'unsupported' },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(raw).toBe(original);
  });

  it('rejects malformed structures without coercing unknown data', () => {
    expect(() => previewJsonMcpConfig('{"token":"TOP-SECRET')).toThrow('Invalid JSON client configuration');
    expect(() => previewJsonMcpConfig('{"projects":{}}')).toThrow('Unsupported config shape');
    expect(() => previewJsonMcpConfig('{"mcpServers":[]}')).toThrow('Unsupported server list');
    try {
      previewJsonMcpConfig('{"token":"TOP-SECRET');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Invalid JSON client configuration');
      expect((error as Error).message).not.toContain('TOP-SECRET');
    }
  });

  it('reads one bounded regular local file and returns only ordinal classes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-preview-'));
    try {
      const file = join(directory, 'synthetic.json');
      await writeFile(file, JSON.stringify({ mcpServers: {
        local: { command: 'SYNTHETIC_COMMAND', args: ['SYNTHETIC_ARG'] },
        remote: { type: 'http', url: 'https://synthetic.invalid' },
      } }));
      await expect(previewJsonMcpConfigFile(file)).resolves.toEqual([
        { index: 1, transport: 'local-stdio' },
        { index: 2, transport: 'remote-unsupported' },
      ]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('uses one fixed error for missing, malformed, oversized, nonregular, and symlink paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-preview-'));
    try {
      const malformed = join(directory, 'malformed.json');
      const oversized = join(directory, 'oversized.json');
      const symlinkPath = join(directory, 'link.json');
      const subdirectory = join(directory, 'directory.json');
      await writeFile(malformed, '{"canary":"SYNTHETIC_SECRET"');
      await writeFile(oversized, Buffer.alloc(MAX_CONFIG_BYTES + 1, 32));
      const target = join(directory, 'target.json');
      await writeFile(target, JSON.stringify({ mcpServers: { synthetic: { command: 'SYNTHETIC_TARGET' } } }));
      await expect(previewJsonMcpConfigFile(target)).resolves.toEqual([{ index: 1, transport: 'local-stdio' }]);
      await symlink(join(directory, 'target.json'), symlinkPath);
      await mkdir(subdirectory);
      for (const path of [join(directory, 'missing.json'), malformed, oversized, symlinkPath, subdirectory, '-', 'https://synthetic.invalid/config.json']) {
        await expect(previewJsonMcpConfigFile(path)).rejects.toThrow(PREVIEW_ERROR);
        try { await previewJsonMcpConfigFile(path); } catch (error) {
          expect((error as Error).message).toBe(PREVIEW_ERROR);
          expect((error as Error).message).not.toContain('SYNTHETIC_SECRET');
        }
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
