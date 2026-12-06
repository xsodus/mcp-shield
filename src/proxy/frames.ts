import type { Readable } from 'node:stream';

export interface AcceptedFrame {
  /** Frame bytes without the terminating LF. */
  data: Buffer;
  /** Monotonic time when this reader accepted the frame's first byte. */
  ingressAt: number;
}

export interface FrameReaderOptions {
  now?: () => number;
  /** Budget for an uncorrelated partial response, based on currently pending protected calls. */
  deadlineMs?: () => number | undefined;
}

/** Avoid guessing which request owns an uncorrelated frame during mixed modes. */
export function protectedFrameBudget(
  pending: readonly { mode: 'secrets-only' | 'original'; responseDeadlineMs: number }[],
): number | undefined {
  if (pending.length === 0 || pending.some(entry => entry.mode === 'original')) return undefined;
  const budgets = pending.map(entry => entry.responseDeadlineMs);
  if (budgets.some(value => !Number.isSafeInteger(value) || value <= 0)) return undefined;
  return Math.min(...budgets);
}

/** Read bounded newline-delimited frames and retain their first-byte acceptance time. */
export async function* acceptedFrames(
  stream: Readable,
  limit: number,
  options: FrameReaderOptions = {},
): AsyncGenerator<AcceptedFrame> {
  const now = options.now ?? (() => performance.now());
  let parts: Buffer[] = [];
  let length = 0;
  let ingressAt: number | undefined;
  let deadlineAt: number | undefined;
  let deadlineTimer: NodeJS.Timeout | undefined;
  let queuedBytes = 0;
  let ended = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  const queue: AcceptedFrame[] = [];
  const signal = (): void => { wake?.(); wake = undefined; };
  const fail = (error: Error): void => {
    failure ??= error;
    if (deadlineTimer) clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
    stream.pause();
    signal();
  };
  const armDeadline = (): void => {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (deadlineAt === undefined) { deadlineTimer = undefined; return; }
    const remaining = deadlineAt - now();
    if (remaining <= 0) { fail(new Error('Frame deadline expired')); return; }
    deadlineTimer = setTimeout(() => {
      if (deadlineAt !== undefined && now() >= deadlineAt) fail(new Error('Frame deadline expired'));
      else armDeadline();
    }, Math.min(remaining, 2_147_483_647));
  };
  const onData = (value: Buffer | Uint8Array): void => {
    const acceptedAt = now();
    if (!Number.isFinite(acceptedAt)) { fail(new Error('Invalid monotonic clock')); return; }
    // The data event can run before an already-due timer callback. Reject at
    // acceptance time too, including a newline that would complete the frame.
    if (deadlineAt !== undefined && acceptedAt >= deadlineAt) {
      fail(new Error('Frame deadline expired'));
      return;
    }
    const chunk: Buffer = Buffer.from(value);
    const batch: AcceptedFrame[] = [];
    let batchBytes = 0;
    let start = 0;
    for (;;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(start, end);
      if (part.length > 0 && ingressAt === undefined) {
        ingressAt = acceptedAt;
        try {
          const budget = options.deadlineMs?.();
          if (budget !== undefined) {
            if (!Number.isSafeInteger(budget) || budget <= 0) {
              fail(new Error('Invalid frame deadline'));
              return;
            }
            deadlineAt = acceptedAt + budget;
            armDeadline();
            if (failure) return;
          }
        } catch {
          fail(new Error('Invalid frame deadline'));
          return;
        }
      }
      length += part.length;
      if (length > limit) { fail(new Error('Frame exceeds limit')); return; }
      if (part.length > 0) parts.push(part);
      if (newline === -1) break;
      if (ingressAt === undefined) { fail(new Error('Empty frame')); return; }
      if (queuedBytes + batchBytes + length > limit || queue.length + batch.length >= 1024) {
        fail(new Error('Frame queue exceeds limit'));
        return;
      }
      batch.push({ data: Buffer.concat(parts, length), ingressAt });
      batchBytes += length;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      deadlineTimer = undefined;
      deadlineAt = undefined;
      parts = [];
      length = 0;
      ingressAt = undefined;
      start = newline + 1;
    }
    queue.push(...batch);
    queuedBytes += batchBytes;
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
    if (deadlineTimer) clearTimeout(deadlineTimer);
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

/** Wait for prior stdout backpressure without renewing the frame's absolute deadline. */
export async function waitForBackpressure(
  isBlocked: () => boolean,
  waitForDrain: (timeoutMs: number) => Promise<boolean>,
  deadlineAt: number,
  now: () => number = () => performance.now(),
): Promise<boolean> {
  while (isBlocked()) {
    const remaining = deadlineAt - now();
    if (remaining <= 0 || !await waitForDrain(remaining) || now() >= deadlineAt) return false;
  }
  return now() < deadlineAt;
}
