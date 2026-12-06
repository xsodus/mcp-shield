import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  acceptedFrames, frameDeadlineExpired, protectedFrameBudget, waitForBackpressure, type AcceptedFrame,
} from '../src/proxy/frames.js';

async function nextFrame(iterator: AsyncIterator<AcceptedFrame, void, unknown>): Promise<AcceptedFrame | undefined> {
  const result = await iterator.next();
  return result.done ? undefined : result.value;
}

describe('STDIO frame ingress deadlines', () => {
  it('keeps the first-byte time across multipart frames and uses a half-open deadline', async () => {
    const chunks = [Buffer.from('first'), Buffer.from('-tail\nsecond\n')];
    let clock = 10;
    const frames = acceptedFrames(Readable.from(chunks), 128, { now: () => {
      const value = clock;
      clock += 100;
      return value;
    } });
    const first = await nextFrame(frames);
    if (first === undefined) throw new Error('Missing first frame');
    expect(first).toMatchObject({ data: Buffer.from('first-tail'), ingressAt: 10 });
    expect(frameDeadlineExpired(first.ingressAt, 100, 109.99)).toBe(false);
    expect(frameDeadlineExpired(first.ingressAt, 100, 110)).toBe(true);

    const second = await nextFrame(frames);
    if (second === undefined) throw new Error('Missing second frame');
    expect(second).toMatchObject({ data: Buffer.from('second'), ingressAt: 110 });
    expect(frameDeadlineExpired(second.ingressAt, 100, 210)).toBe(true);
  });

  it('captures queued frame ingress before consumer backpressure and rejects empty frames', async () => {
    let now = 1;
    const stream = new PassThrough();
    const frames = acceptedFrames(stream, 8, { now: () => now });
    stream.write('first\n');
    const first = await nextFrame(frames);
    if (first === undefined) throw new Error('Missing first frame');
    expect(first.ingressAt).toBe(1);
    now = 2;
    stream.write('next\n');
    now = 100;
    const next = await nextFrame(frames);
    if (next === undefined) throw new Error('Missing queued frame');
    expect(next).toMatchObject({ data: Buffer.from('next'), ingressAt: 2 });
    stream.end();
    expect(await frames.next()).toMatchObject({ done: true });

    const empty = acceptedFrames(Readable.from([Buffer.from('\n')]), 8);
    await expect(empty.next()).rejects.toThrow('Empty frame');
  });

  it('checks the absolute deadline in the data event before a late newline can complete a frame', async () => {
    let now = 10;
    const stream = new PassThrough();
    const frames = acceptedFrames(stream, 128, { now: () => now, deadlineMs: () => 100 });
    const waiting = frames.next();
    stream.write('{');
    now = 110;
    stream.write('}\n');
    await expect(waiting).rejects.toThrow('Frame deadline expired');
  });

  it('rejects a coalesced frame burst before yielding any part of the overflowing chunk', async () => {
    const frames = acceptedFrames(Readable.from([Buffer.from('x\n'.repeat(1025))]), 4096);
    await expect(nextFrame(frames)).rejects.toThrow('Frame queue exceeds limit');
  });

  it('does not guess a partial-frame deadline while Original requests share the connection', () => {
    expect(protectedFrameBudget([])).toBeUndefined();
    expect(protectedFrameBudget([{ mode: 'secrets-only', responseDeadlineMs: 40 },
      { mode: 'secrets-only', responseDeadlineMs: 20 }])).toBe(20);
    expect(protectedFrameBudget([{ mode: 'secrets-only', responseDeadlineMs: 20 },
      { mode: 'original', responseDeadlineMs: 40 }])).toBeUndefined();
  });

  it('counts stdout backpressure against the same absolute deadline', async () => {
    let now = 10;
    let blocked = true;
    const waitForDrain = (timeoutMs: number): Promise<boolean> => {
      expect(timeoutMs).toBe(100);
      blocked = false;
      now = 110;
      return Promise.resolve(true);
    };
    await expect(waitForBackpressure(() => blocked, waitForDrain, 110, () => now)).resolves.toBe(false);
  });
});
