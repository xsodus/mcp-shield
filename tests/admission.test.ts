import { describe, expect, it } from 'vitest';
import { AdmissionError, InferenceAdmission } from '../src/inference/admission.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const deadline = () => performance.now() + 5000;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('inference admission', () => {
  it('runs one job at a time in FIFO order', async () => {
    const queue = new InferenceAdmission();
    const firstGate = deferred<void>();
    const started: string[] = [];
    const first = queue.submit(async () => {
      started.push('first');
      await firstGate.promise;
      return 'first';
    }, { deadlineAt: deadline() });
    const rest = ['second', 'third', 'fourth'].map(name => queue.submit(() => {
      started.push(name);
      return Promise.resolve(name);
    }, { deadlineAt: deadline() }));

    await Promise.resolve();
    expect(started).toEqual(['first']);
    firstGate.resolve();
    await expect(first).resolves.toBe('first');
    await expect(Promise.all(rest)).resolves.toEqual(['second', 'third', 'fourth']);
    expect(started).toEqual(['first', 'second', 'third', 'fourth']);
  });

  it('admits at most eight waiting calls and rejects overflow', async () => {
    const queue = new InferenceAdmission();
    const gate = deferred<void>();
    const active = queue.submit(() => gate.promise, { deadlineAt: deadline() });
    const controllers = Array.from({ length: 9 }, () => new AbortController());
    const waiting = controllers.slice(0, 8).map(controller => queue.submit(
      () => Promise.resolve('should not start'), { deadlineAt: deadline(), signal: controller.signal },
    ));
    await expect(queue.submit(() => Promise.resolve('overflow'), { deadlineAt: deadline() })).rejects.toBeInstanceOf(AdmissionError);
    expect(queue.snapshot()).toEqual({ active: true, waiting: 8 });
    for (const controller of controllers.slice(0, 8)) controller.abort();
    await expect(Promise.all(waiting)).rejects.toBeInstanceOf(AdmissionError);
    gate.resolve();
    await active;
    await pause(0);
    expect(queue.snapshot()).toEqual({ active: false, waiting: 0 });
  });

  it('cancels a waiting call without disturbing the active slot', async () => {
    const queue = new InferenceAdmission();
    const gate = deferred<void>();
    const controller = new AbortController();
    const active = queue.submit(() => gate.promise, { deadlineAt: deadline() });
    let queuedStarted = false;
    const waiting = queue.submit(() => { queuedStarted = true; return Promise.resolve('queued'); }, {
      deadlineAt: deadline(), signal: controller.signal,
    });
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(AdmissionError);
    expect(queue.snapshot()).toEqual({ active: true, waiting: 0 });
    expect(queuedStarted).toBe(false);
    gate.resolve();
    await active;
  });

  it('expires a queued job against its original absolute deadline', async () => {
    const queue = new InferenceAdmission();
    const gate = deferred<void>();
    const active = queue.submit(() => gate.promise, { deadlineAt: deadline() });
    const expired = queue.submit(() => Promise.resolve('too late'), { deadlineAt: performance.now() + 30 });
    await expect(expired).rejects.toBeInstanceOf(AdmissionError);
    expect(queue.snapshot()).toEqual({ active: true, waiting: 0 });
    gate.resolve();
    await active;
  });

  it('releases the active slot after failed work and advances FIFO', async () => {
    const queue = new InferenceAdmission();
    const started: string[] = [];
    const failed = queue.submit(() => { started.push('failed'); throw new Error('private detail'); }, { deadlineAt: deadline() });
    const next = queue.submit(() => { started.push('next'); return Promise.resolve('ok'); }, { deadlineAt: deadline() });
    await expect(failed).rejects.toBeInstanceOf(AdmissionError);
    await expect(next).resolves.toBe('ok');
    expect(started).toEqual(['failed', 'next']);
    expect(queue.snapshot()).toEqual({ active: false, waiting: 0 });
  });

  it('rejects a cancelled non-cooperative caller but retains its active slot until work stops', async () => {
    const queue = new InferenceAdmission();
    const activeController = new AbortController();
    const waitingController = new AbortController();
    const entered = deferred<void>();
    const stopWork = deferred<void>();
    let nextStarted = false;
    const active = queue.submit(async () => {
      entered.resolve();
      await stopWork.promise; // Deliberately ignores AbortSignal.
      return 'finished';
    }, { deadlineAt: deadline(), signal: activeController.signal });
    await entered.promise;
    const waiting = queue.submit(() => { nextStarted = true; return Promise.resolve('next'); }, {
      deadlineAt: deadline(), signal: waitingController.signal,
    });

    activeController.abort();
    await expect(active).rejects.toBeInstanceOf(AdmissionError);
    await Promise.resolve();
    expect(queue.snapshot()).toEqual({ active: true, waiting: 1 });
    expect(nextStarted).toBe(false);

    waitingController.abort();
    await expect(waiting).rejects.toBeInstanceOf(AdmissionError);
    stopWork.resolve();
    await pause(0);
    expect(queue.snapshot()).toEqual({ active: false, waiting: 0 });
    expect(nextStarted).toBe(false);
  });
});
