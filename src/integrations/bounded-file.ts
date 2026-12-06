import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export type BoundedFileResult =
  | { status: 'read'; text: string }
  | { status: 'missing' | 'unavailable' | 'invalid' };

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Read one bounded UTF-8 regular file without following symlinks or blocking on special files. */
export async function readBoundedUtf8File(filePath: string, maxBytes: number): Promise<BoundedFileResult> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (!filePath || filePath === '-' || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(filePath) ||
        !Number.isSafeInteger(maxBytes) || maxBytes < 0 ||
        constants.O_NOFOLLOW === undefined || constants.O_NONBLOCK === undefined) {
      return { status: 'unavailable' };
    }
    try { handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { return { status: isMissing(error) ? 'missing' : 'unavailable' }; }
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) return { status: 'invalid' };

    // Read one byte beyond the cap to detect growth after fstat without an unbounded read.
    const bytes = Buffer.allocUnsafe(maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > maxBytes) return { status: 'invalid' };
    try {
      return { status: 'read', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)) };
    } catch { return { status: 'invalid' }; }
  } catch { return { status: 'unavailable' }; }
  finally { await handle?.close().catch(() => undefined); }
}
