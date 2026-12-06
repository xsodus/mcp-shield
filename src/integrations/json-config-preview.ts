/** Read-only preview for JSON clients that expose an `mcpServers` object.
 * The preview deliberately omits names, commands, arguments, URLs, environment
 * values, and all unknown fields. It never mutates or serializes the input.
 */
export type ServerPreview = { index: number; transport: 'local-stdio' | 'remote-unsupported' | 'unsupported' };

export function previewJsonMcpConfig(source: string): ServerPreview[] {
  const root: unknown = JSON.parse(source);
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Unsupported config shape');
  const servers = (root as Record<string, unknown>).mcpServers;
  if (servers === undefined) return [];
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Unsupported server list');
  return Object.values(servers).map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { index: index + 1, transport: 'unsupported' };
    const entry = candidate as Record<string, unknown>;
    if (typeof entry.url === 'string' || (typeof entry.type === 'string' && entry.type !== 'stdio')) {
      return { index: index + 1, transport: 'remote-unsupported' };
    }
    if (typeof entry.command === 'string') return { index: index + 1, transport: 'local-stdio' };
    return { index: index + 1, transport: 'unsupported' };
  });
}
