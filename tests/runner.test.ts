import { describe, expect, it, vi } from 'vitest';
import { runSequential } from '../src/chunking/runner.js';

describe('sequential response runner', () => {
  it('preserves chunk order and bounds calls to the declared list', async () => {
    const calls: string[] = [];
    const result = await runSequential({
      chunks: [{ chunkId: 'a', value: 1 }, { chunkId: 'b', value: 2 }, { chunkId: 'c', value: 3 }],
      responseDeadlineMs: 1000,
      chunkDeadlineMs: 500,
      detect: chunk => { calls.push(chunk.chunkId); return Promise.resolve({ chunkId: chunk.chunkId }); },
      validate: (chunk, raw) => {
        if (typeof raw !== 'object' || raw === null || !('chunkId' in raw) || raw.chunkId !== chunk.chunkId) throw new Error('invalid');
        return chunk.value;
      },
    });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(result).toEqual([1, 2, 3]);
  });

  it('retries one malformed response only, within the same chunk deadline', async () => {
    const detect = vi.fn().mockResolvedValueOnce({ chunkId: 'wrong' }).mockResolvedValueOnce({ chunkId: 'a' });
    const result = await runSequential({
      chunks: [{ chunkId: 'a', value: 9 }], responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect,
      validate: (chunk, raw) => {
        if (typeof raw !== 'object' || raw === null || !('chunkId' in raw) || raw.chunkId !== chunk.chunkId) throw new Error('invalid');
        return chunk.value;
      },
    });
    expect(detect).toHaveBeenCalledTimes(2);
    expect(result).toEqual([9]);
  });

  it('fails closed on timeout without retry or returning earlier results', async () => {
    const calls: string[] = [];
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }, { chunkId: 'b', value: 2 }],
      responseDeadlineMs: 1000,
      chunkDeadlineMs: 20,
      detect: async chunk => {
        calls.push(chunk.chunkId);
        if (chunk.chunkId === 'b') await new Promise(resolve => setTimeout(resolve, 80));
        return { chunkId: chunk.chunkId };
      },
      validate: chunk => chunk.value,
    })).rejects.toThrow('could not be safely processed');
    expect(calls).toEqual(['a', 'b']);
  });

  it('stops before the next chunk when cancelled between chunks', async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }, { chunkId: 'b', value: 2 }],
      signal: controller.signal, responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: chunk => { calls.push(chunk.chunkId); controller.abort(); return Promise.resolve({ chunkId: chunk.chunkId }); },
      validate: chunk => chunk.value,
    })).rejects.toThrow('could not be safely processed');
    expect(calls).toEqual(['a']);
  });

  it('honors cancellation during an in-flight detector call', async () => {
    const controller = new AbortController();
    const result = runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], signal: controller.signal,
      responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: async () => new Promise(() => undefined), validate: () => 1,
    });
    controller.abort();
    await expect(result).rejects.toThrow('could not be safely processed');
  });
});
