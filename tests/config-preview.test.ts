import { describe, expect, it } from 'vitest';
import { previewJsonMcpConfig } from '../src/integrations/json-config-preview.js';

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
    expect(() => previewJsonMcpConfig('{"mcpServers":[]}')).toThrow('Unsupported server list');
    try {
      previewJsonMcpConfig('{"token":"TOP-SECRET');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Invalid JSON client configuration');
      expect((error as Error).message).not.toContain('TOP-SECRET');
    }
  });
});
