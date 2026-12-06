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
        return { status: 'accepted', value: chunk.value };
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
        if (typeof raw !== 'object' || raw === null || !('chunkId' in raw) || raw.chunkId !== chunk.chunkId) return { status: 'malformed' };
        return { status: 'accepted', value: chunk.value };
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
      validate: chunk => ({ status: 'accepted', value: chunk.value }),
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
      validate: chunk => ({ status: 'accepted', value: chunk.value }),
    })).rejects.toThrow('could not be safely processed');
    expect(calls).toEqual(['a']);
  });

  it('honors cancellation during an in-flight detector call', async () => {
    const controller = new AbortController();
    const started = deferred<void>();
    const result = runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], signal: controller.signal,
      responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: () => { started.resolve(); return new Promise(() => undefined); },
      validate: () => ({ status: 'accepted', value: 1 }),
    });
    await started.promise;
    controller.abort();
    await expect(result).rejects.toThrow('could not be safely processed');
  });

  it('retries only an explicit malformed verdict; a semantic block is terminal', async () => {
    const blockedDetect = vi.fn().mockResolvedValue({ kind: 'secret' });
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: blockedDetect,
      validate: () => ({ status: 'blocked' }),
    })).rejects.toThrow('could not be safely processed');
    expect(blockedDetect).toHaveBeenCalledTimes(1);

    const malformedDetect = vi.fn().mockResolvedValueOnce('bad').mockResolvedValueOnce('good');
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: malformedDetect,
      validate: (_chunk, raw) => raw === 'bad'
        ? { status: 'malformed' }
        : { status: 'accepted', value: 1 },
    })).resolves.toEqual([1]);
    expect(malformedDetect).toHaveBeenCalledTimes(2);
  });

  it('does not retry a thrown validation error', async () => {
    const detect = vi.fn().mockResolvedValue({});
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect,
      validate: () => { throw new Error('arbitrary validation failure'); },
    })).rejects.toThrow('could not be safely processed');
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it('does not retry detector failures', async () => {
    const detect = vi.fn().mockRejectedValue(new Error('detector unavailable'));
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect, validate: () => ({ status: 'accepted', value: 1 }),
    })).rejects.toThrow('could not be safely processed');
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it('rejects accepted output if synchronous validation crosses a deadline', async () => {
    let time = 0;
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], responseDeadlineMs: 100, chunkDeadlineMs: 50,
      now: () => time,
      detect: () => Promise.resolve({}),
      validate: () => {
        time = 50;
        return { status: 'accepted', value: 1 };
      },
    })).rejects.toThrow('could not be safely processed');
  });

  it('rejects accepted output if validation synchronously cancels the request', async () => {
    const controller = new AbortController();
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], signal: controller.signal,
      responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect: () => Promise.resolve({}),
      validate: () => {
        controller.abort();
        return { status: 'accepted', value: 1 };
      },
    })).rejects.toThrow('could not be safely processed');
  });

  it('subscribes rejection handling before detector invocation on synchronous abort and throw', async () => {
    const controller = new AbortController();
    const detect = vi.fn(() => {
      controller.abort();
      throw new Error('detector failed');
    });
    await expect(runSequential({
      chunks: [{ chunkId: 'a', value: 1 }], signal: controller.signal,
      responseDeadlineMs: 1000, chunkDeadlineMs: 500,
      detect, validate: () => ({ status: 'accepted', value: 1 }),
    })).rejects.toThrow('could not be safely processed');
    expect(detect).toHaveBeenCalledTimes(1);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => { resolve = res; });
  return { promise, resolve };
}
