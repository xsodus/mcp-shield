import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readBoundedUtf8File } from '../src/integrations/bounded-file.js';
import { MAX_CONFIG_BYTES } from '../src/integrations/json-config-preview.js';

describe('bounded no-follow UTF-8 file reader', () => {
  it('reads one bounded regular synthetic file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-bounded-'));
    try {
      const file = join(directory, 'synthetic.txt');
      await writeFile(file, 'synthetic safe text');
      await expect(readBoundedUtf8File(file, 32)).resolves.toEqual({ status: 'read', text: 'synthetic safe text' });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('returns only fixed states for missing, nonregular, oversized, invalid UTF-8, and symlink files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mcp-shield-bounded-'));
    try {
      const regular = join(directory, 'regular.txt');
      const oversized = join(directory, 'oversized.txt');
      const invalidUtf8 = join(directory, 'invalid-utf8.txt');
      const folder = join(directory, 'folder');
      const link = join(directory, 'link.txt');
      await writeFile(regular, 'synthetic target');
      await writeFile(oversized, Buffer.alloc(MAX_CONFIG_BYTES + 1, 120));
      await writeFile(invalidUtf8, Buffer.from([0xc3, 0x28]));
      await mkdir(folder);
      await symlink(regular, link);

      await expect(readBoundedUtf8File(join(directory, 'missing.txt'), 64)).resolves.toEqual({ status: 'missing' });
      await expect(readBoundedUtf8File(folder, 64)).resolves.toEqual({ status: 'invalid' });
      await expect(readBoundedUtf8File(oversized, MAX_CONFIG_BYTES)).resolves.toEqual({ status: 'invalid' });
      await expect(readBoundedUtf8File(invalidUtf8, 64)).resolves.toEqual({ status: 'invalid' });
      await expect(readBoundedUtf8File(link, 64)).resolves.toEqual({ status: 'unavailable' });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
