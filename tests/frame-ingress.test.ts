import { PassThrough, Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { acceptedFrames, frameDeadlineExpired, waitForBackpressure, type AcceptedFrame } from '../src/proxy/frames.js';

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
