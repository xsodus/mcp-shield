export interface DetectionChunk<T> {
  chunkId: string;
  value: T;
}

export interface SequentialRunnerOptions<T, R> {
  chunks: readonly DetectionChunk<T>[];
  signal?: AbortSignal;
  /** Absolute wall-clock budget from runner entry (frame acceptance must be wired above this seam). */
  responseDeadlineMs: number;
  /** Budget for a chunk's first attempt, any validation, and its one permitted retry. */
  chunkDeadlineMs: number;
  maxAttempts?: number;
  now?: () => number;
  detect: (chunk: DetectionChunk<T>, signal: AbortSignal) => Promise<unknown>;
  /** Must validate the untrusted response against this trusted chunk, including its exact ID. */
  validate: (chunk: DetectionChunk<T>, raw: unknown) => R;
}

function fail(): never {
  throw new Error('Detection response could not be safely processed.');
}

function linkedAbort(parent: AbortSignal | undefined): { signal: AbortSignal; dispose: () => void; abort: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (parent?.aborted) controller.abort();
  else parent?.addEventListener('abort', onAbort, { once: true });
  return { signal: controller.signal, abort: () => controller.abort(), dispose: () => parent?.removeEventListener('abort', onAbort) };
}

export async function runSequential<T, R>(options: SequentialRunnerOptions<T, R>): Promise<R[]> {
  const now = options.now ?? Date.now;
  const responseEnd = now() + options.responseDeadlineMs;
  const maxAttempts = options.maxAttempts ?? 2;
  if (!Array.isArray(options.chunks)) fail();
  const chunks = options.chunks as readonly DetectionChunk<T>[];
  if (!Number.isSafeInteger(options.responseDeadlineMs) || options.responseDeadlineMs <= 0 || options.responseDeadlineMs > 60000 ||
      !Number.isSafeInteger(options.chunkDeadlineMs) || options.chunkDeadlineMs <= 0 || options.chunkDeadlineMs > 60000 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 2 ||
      chunks.length > 10000 ||
      chunks.some(chunk => !chunk || typeof chunk.chunkId !== 'string' || chunk.chunkId.length === 0) ||
      new Set(chunks.map(chunk => chunk.chunkId)).size !== chunks.length) fail();

  const results: R[] = [];
  for (const chunk of chunks) {
    if (options.signal?.aborted || now() >= responseEnd) fail();
    const chunkEnd = Math.min(responseEnd, now() + options.chunkDeadlineMs);
    let accepted: { value: R } | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const remaining = Math.min(responseEnd, chunkEnd) - now();
      if (remaining <= 0 || options.signal?.aborted) fail();
      const linked = linkedAbort(options.signal);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => { linked.abort(); reject(new Error('timeout')); }, remaining);
        });
        const cancelled = new Promise<never>((_, reject) => {
          onAbort = () => reject(new Error('cancelled'));
          if (linked.signal.aborted) onAbort();
          else linked.signal.addEventListener('abort', onAbort, { once: true });
        });
        const raw = await Promise.race([options.detect(chunk, linked.signal), timeout, cancelled]);
        if (options.signal?.aborted || now() >= responseEnd || now() >= chunkEnd) fail();
        try {
          accepted = { value: options.validate(chunk, raw) };
          break;
        } catch {
          if (attempt + 1 >= maxAttempts) fail();
        }
      } catch {
        fail();
      } finally {
        if (timer) clearTimeout(timer);
        if (onAbort) linked.signal.removeEventListener('abort', onAbort);
        linked.dispose();
        linked.abort();
      }
    }
    if (accepted === undefined) fail();
    results.push(accepted.value);
  }
  if (options.signal?.aborted || now() >= responseEnd) fail();
  return results;
}
