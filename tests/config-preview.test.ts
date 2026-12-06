import { describe, expect, it } from 'vitest';
import { previewJsonMcpConfig } from '../src/integrations/json-config-preview.js';

describe('read-only JSON MCP config preview', () => {
  it('classifies local, remote, and unsupported entries without exposing data', () => {
    const raw = JSON.stringify({ mcpServers: {
      local: { command: 'secret-command', args: ['secret-arg'], env: { TOKEN: 'secret' }, extra: 1 },
      remote: { type: 'http', url: 'https://private.example', headers: { Authorization: 'secret' } },
      ambiguous: { url: 'https://private.example' },
      broken: { args: ['secret'] },
    }, unrelated: { credential: 'secret' } });
    const original = raw;
    const result = previewJsonMcpConfig(raw);
    expect(result).toEqual([
      { index: 1, transport: 'local-stdio' },
      { index: 2, transport: 'remote-unsupported' },
      { index: 3, transport: 'remote-unsupported' },
      { index: 4, transport: 'unsupported' },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(raw).toBe(original);
  });

  it('rejects malformed structures without coercing unknown data', () => {
    expect(() => previewJsonMcpConfig('{')).toThrow();
    expect(() => previewJsonMcpConfig('{"mcpServers":[]}')).toThrow('Unsupported server list');
  });
});
