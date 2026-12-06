import type { Readable } from 'node:stream';

export interface AcceptedFrame {
  /** Frame bytes without the terminating LF. */
  data: Buffer;
  /** Monotonic time when this reader accepted the frame's first byte. */
  ingressAt: number;
}

/** Read bounded newline-delimited frames and retain their first-byte acceptance time. */
export async function* acceptedFrames(
  stream: Readable,
  limit: number,
  now: () => number = () => performance.now(),
): AsyncGenerator<AcceptedFrame> {
  let parts: Buffer[] = [];
  let length = 0;
  let ingressAt: number | undefined;
  let queuedBytes = 0;
  let ended = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  const queue: AcceptedFrame[] = [];
  const signal = (): void => { wake?.(); wake = undefined; };
  const fail = (error: Error): void => {
    failure ??= error;
    stream.pause();
    signal();
  };
  const onData = (value: Buffer | Uint8Array): void => {
    const acceptedAt = now();
    if (!Number.isFinite(acceptedAt)) { fail(new Error('Invalid monotonic clock')); return; }
    const chunk: Buffer = Buffer.from(value);
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      if (part.length > 0 && ingressAt === undefined) ingressAt = acceptedAt;
      length += part.length;
      if (length > limit) { fail(new Error('Frame exceeds limit')); return; }
      if (part.length > 0) parts.push(part);
      if (newline === -1) break;
      if (ingressAt === undefined) { fail(new Error('Empty frame')); return; }
      if (queuedBytes + length > limit || queue.length >= 1024) {
        fail(new Error('Frame queue exceeds limit'));
        return;
      }
      queue.push({ data: Buffer.concat(parts, length), ingressAt });
      queuedBytes += length;
      parts = [];
      length = 0;
      ingressAt = undefined;
      start = newline + 1;
    }
    signal();
    if (queuedBytes >= limit) stream.pause();
  };
  const onEnd = (): void => { ended = true; signal(); };
  const onError = (error: Error): void => fail(error);
  stream.on('data', onData);
  stream.once('end', onEnd);
  stream.once('error', onError);
  stream.resume();
  try {
    for (;;) {
      if (queue.length > 0) {
        const frame = queue.shift()!;
        queuedBytes -= frame.data.length;
        if (queuedBytes < limit && !failure && !ended) stream.resume();
        yield frame;
        continue;
      }
      if (failure) throw failure;
      if (ended) {
        if (length !== 0) throw new Error('Incomplete frame');
        return;
      }
      await new Promise<void>(resolve => { wake = resolve; });
    }
  } finally {
    stream.removeListener('data', onData);
    stream.removeListener('end', onEnd);
    stream.removeListener('error', onError);
  }
}

/** Deadlines are absolute and expire at the boundary; later parsing cannot renew them. */
export function frameDeadlineExpired(ingressAt: number, budgetMs: number, now: number): boolean {
  return !Number.isFinite(ingressAt) || !Number.isFinite(now) ||
    !Number.isSafeInteger(budgetMs) || budgetMs <= 0 || now >= ingressAt + budgetMs;
}
