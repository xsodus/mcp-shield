import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('multi-client admission fixture', () => {
  it('shares bounded FIFO admission across fixed client processes over private IPC', () => {
    const output = execFileSync(process.execPath, ['tests/manual/admission-fixture.mjs'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(output).toContain('three client processes share exactly eight waiting slots');
    expect(output).toContain('dropping the active caller leaves its physical work in the active slot');
    expect(output).toContain('barriers establish FIFO start order across clients');
  });
});
