import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';

describe('CLI', () => {
  it('prints help', () => {
    const output = execFileSync(process.execPath, ['--import', 'tsx', 'src/cli/index.ts', '--help'], { encoding: 'utf8' });
    expect(output).toContain('Usage: mcp-shield');
  });
});
