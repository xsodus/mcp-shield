const MAX_WAITING = 8;
const MAX_DEADLINE_MS = 60_000;

export class AdmissionError extends Error {
  constructor() {
    super('Inference could not be safely admitted or completed.');
    this.name = 'AdmissionError';
  }
}

export interface AdmissionOptions {
  /** Absolute monotonic deadline captured by the ingress/caller; it is never reset on dequeue. */
  deadlineAt: number;
  signal?: AbortSignal;
}

interface Job {
  work: (signal: AbortSignal) => Promise<unknown>;
  deadlineAt: number;
  parentSignal?: AbortSignal;
  controller: AbortController;
  resolve: (value: unknown) => void;
  reject: (error: AdmissionError) => void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  cancelled: boolean;
  callerSettled: boolean;
}

/**
 * In-process admission for a future shared worker. A work promise must settle only
 * after its actual inference has stopped (or a supervisor has confirmed termination).
 * Cancelling a caller does not release the slot while non-cooperative work is alive.
 */
export class InferenceAdmission {
  private active: Job | undefined;
  private readonly waiting: Job[] = [];

  constructor(private readonly now: () => number = () => performance.now()) {}

  submit<T>(work: (signal: AbortSignal) => Promise<T>, options: AdmissionOptions): Promise<T> {
    const currentTime = this.now();
    if (!Number.isFinite(options.deadlineAt) || options.deadlineAt <= currentTime ||
        options.deadlineAt - currentTime > MAX_DEADLINE_MS || options.signal?.aborted) {
      return Promise.reject(new AdmissionError());
    }
    if (this.active && this.waiting.length >= MAX_WAITING) return Promise.reject(new AdmissionError());

    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        work: signal => work(signal),
        deadlineAt: options.deadlineAt,
        parentSignal: options.signal,
        controller: new AbortController(),
        resolve: value => resolve(value as T),
        reject,
        cancelled: false,
        callerSettled: false,
      };
      job.onAbort = () => this.cancel(job);
      job.parentSignal?.addEventListener('abort', job.onAbort, { once: true });
      job.timer = setTimeout(job.onAbort, Math.max(0, job.deadlineAt - this.now()));

      if (this.active) this.waiting.push(job);
      else this.start(job);
    });
  }

  /** Exposes only aggregate state, including a cancelled job still occupying its slot. */
  snapshot(): { active: boolean; waiting: number } {
    return { active: this.active !== undefined, waiting: this.waiting.length };
  }

  private cancel(job: Job): void {
    if (job.cancelled) return;
    job.cancelled = true;
    job.controller.abort();
    const index = this.waiting.indexOf(job);
    if (index !== -1) this.waiting.splice(index, 1);
    this.settleFailure(job);
    // A running job remains the active slot until its physical work settles, but no
    // timer or parent-abort listener is needed after the caller has been cancelled.
    this.cleanup(job);
  }

  private start(job: Job): void {
    this.active = job;
    void Promise.resolve()
      .then(() => {
        if (job.cancelled || this.now() >= job.deadlineAt) {
          this.cancel(job);
          throw new AdmissionError();
        }
        return job.work(job.controller.signal);
      })
      .then(value => {
        if (job.cancelled || this.now() >= job.deadlineAt) this.cancel(job);
        else this.settleSuccess(job, value);
      }, () => {
        this.settleFailure(job);
      })
      .finally(() => {
        this.cleanup(job);
        if (this.active === job) this.active = undefined;
        this.dispatch();
      });
  }

  private dispatch(): void {
    while (!this.active && this.waiting.length > 0) {
      const next = this.waiting.shift();
      if (!next) return;
      if (next.cancelled || this.now() >= next.deadlineAt) {
        this.cancel(next);
        continue;
      }
      this.start(next);
    }
  }

  private settleSuccess(job: Job, value: unknown): void {
    if (job.callerSettled) return;
    job.callerSettled = true;
    job.resolve(value);
  }

  private settleFailure(job: Job): void {
    if (job.callerSettled) return;
    job.callerSettled = true;
    job.reject(new AdmissionError());
  }

  private cleanup(job: Job): void {
    if (job.timer) clearTimeout(job.timer);
    if (job.onAbort) job.parentSignal?.removeEventListener('abort', job.onAbort);
  }
}
