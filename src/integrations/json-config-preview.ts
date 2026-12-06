import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** Read-only preview for JSON clients that expose an `mcpServers` object.
 * The preview deliberately omits names, commands, arguments, URLs, environment
 * values, and all unknown fields. It never mutates or serializes the input.
 */
export type ServerPreview = { index: number; transport: 'local-stdio' | 'remote-unsupported' | 'unsupported' };

export const MAX_CONFIG_BYTES = 1_048_576;
export const PREVIEW_ERROR = 'Could not preview JSON configuration';

/** Read one explicitly named local regular file, with no-follow semantics and a hard byte bound. */
export async function previewJsonMcpConfigFile(filePath: string): Promise<ServerPreview[]> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (!filePath || filePath === '-' || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(filePath)) throw new Error();
    // O_NOFOLLOW prevents a final-component symlink race. O_NONBLOCK makes opening
    // a FIFO/device non-blocking until fstat can reject anything but regular files.
    if (constants.O_NOFOLLOW === undefined || constants.O_NONBLOCK === undefined) throw new Error();
    handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw new Error();

    // Read at most one byte beyond the limit so concurrent file growth is detected
    // without an unbounded read or trusting the initial size alone.
    const bytes = Buffer.allocUnsafe(MAX_CONFIG_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_CONFIG_BYTES) throw new Error();
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    return previewJsonMcpConfig(source);
  } catch {
    throw new Error(PREVIEW_ERROR);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function previewJsonMcpConfig(source: string): ServerPreview[] {
  let root: unknown;
  try {
    root = JSON.parse(source);
  } catch {
    // Do not expose the source document or native parser diagnostics: both may
    // contain user configuration values.
    throw new Error('Invalid JSON client configuration');
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Unsupported config shape');
  const servers = (root as Record<string, unknown>).mcpServers;
  if (servers === undefined) throw new Error('Unsupported config shape');
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Unsupported server list');
  return Object.values(servers).map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { index: index + 1, transport: 'unsupported' };
    const entry = candidate as Record<string, unknown>;
    const hasCommand = Object.hasOwn(entry, 'command');
    const hasType = Object.hasOwn(entry, 'type');
    const hasUrl = Object.hasOwn(entry, 'url');
    const command = entry.command;
    const type = entry.type;
    const url = entry.url;
    if (hasCommand && (typeof command !== 'string' || command.trim().length === 0)) return { index: index + 1, transport: 'unsupported' };
    if (hasType && (typeof type !== 'string' || type.trim().length === 0)) return { index: index + 1, transport: 'unsupported' };
    if (hasUrl && (typeof url !== 'string' || url.trim().length === 0)) return { index: index + 1, transport: 'unsupported' };

    const remoteTypes = new Set(['http', 'streamable-http', 'sse', 'ws']);
    if (typeof type === 'string' && remoteTypes.has(type)) {
      if (hasCommand || !hasUrl) return { index: index + 1, transport: 'unsupported' };
      return { index: index + 1, transport: 'remote-unsupported' };
    }
    if ((!hasType || type === 'stdio') && !hasUrl && hasCommand) return { index: index + 1, transport: 'local-stdio' };
    return { index: index + 1, transport: 'unsupported' };
  });
}
