import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('./synthetic-worker-child.mjs', import.meta.url));
const START_FAILURE = 'Synthetic worker startup failed safely.';
const READY_FAILURE = 'Synthetic worker readiness failed safely.';
const EXIT_FAILURE = 'Synthetic worker teardown failed safely.';
const READINESS_MARKER = Buffer.from('READY\n');
const states = new WeakMap();

function exited(state) { return state.closed; }

function waitForClose(child, state, budgetMs) {
  if (exited(state)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onClose = () => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { child.removeListener('close', onClose); reject(new Error(EXIT_FAILURE)); }, budgetMs);
    child.once('close', onClose);
  });
}

export async function stopSyntheticFixture(child) {
  const state = states.get(child);
  if (!state || !state.spawned || state.closed) return;
  try { child.kill('SIGTERM'); } catch { /* sanitized fallback below */ }
  try { await waitForClose(child, state, 500); return; } catch { /* escalate once */ }
  if (state.closed) return;
  try { child.kill('SIGKILL'); } catch { /* report only bounded failure */ }
  await waitForClose(child, state, 500);
}

export function startSyntheticFixture(endpoint, mode, spawnChild = spawn) {
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let spawnTimer;
    let cleanupHandoff = () => {};
    try {
      child = spawnChild(process.execPath, [FIXTURE, mode], {
        shell: false,
        env: { PATH: process.env.PATH ?? '' },
        stdio: ['pipe', 'pipe', 'ignore', 'ignore'],
      });
    } catch {
      reject(new Error(START_FAILURE));
      return;
    }

    const state = { spawned: false, closed: false, failed: false };
    states.set(child, state);
    const onLateSpawn = () => {
      state.spawned = true;
      void stopSyntheticFixture(child).catch(() => {});
    };
    const cleanupSpawnWait = () => {
      clearTimeout(spawnTimer);
      child.removeListener('spawn', onSpawn);
      cleanupHandoff();
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      cleanupSpawnWait();
      const finish = () => reject(new Error(START_FAILURE));
      if (!state.spawned) {
        if (!state.closed) child.once('spawn', onLateSpawn);
        finish();
        return;
      }
      if (state.closed) { finish(); return; }
      void stopSyntheticFixture(child).then(finish, finish);
    };
    const onError = () => { state.failed = true; fail(); };
    const onClose = () => { state.closed = true; fail(); };
    const onStdinError = () => { state.failed = true; fail(); };
    const onStdoutError = () => { state.failed = true; fail(); };
    const onSpawn = () => {
      state.spawned = true;
      if (state.failed || state.closed) { fail(); return; }
      const onHandoffError = () => fail();
      const onHandoffClose = () => fail();
      cleanupHandoff = () => {
        child.removeListener('error', onHandoffError);
        child.removeListener('close', onHandoffClose);
      };
      child.once('error', onHandoffError);
      child.once('close', onHandoffClose);
      try {
        child.stdin.end(`${JSON.stringify({ token: endpoint.token, socketPath: endpoint.socketPath })}\n`, () => {
          cleanupHandoff();
          if (!state.failed && !state.closed && !settled) {
            settled = true;
            cleanupSpawnWait();
            resolve(child);
          } else fail();
        });
      } catch { fail(); }
    };

    child.on('error', onError);
    child.on('close', onClose);
    child.stdin.on('error', onStdinError);
    child.stdout.on('error', onStdoutError);
    child.once('spawn', onSpawn);
    spawnTimer = setTimeout(fail, 1_000);
  });
}

export function waitForSyntheticReady(child, timeoutMs = 1_000) {
  const state = states.get(child);
  if (!state || !state.spawned || state.failed || state.closed) return Promise.reject(new Error(READY_FAILURE));
  return new Promise((resolve, reject) => {
    let offset = 0;
    let settled = false;
    const stdout = child.stdout;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout.removeListener('data', onData);
      child.removeListener('error', onFailure);
      child.removeListener('close', onFailure);
      stdout.resume();
      if (error) reject(new Error(READY_FAILURE));
      else resolve();
    };
    const onFailure = () => finish(true);
    const onData = (part) => {
      const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
      for (const byte of bytes) {
        if (offset >= READINESS_MARKER.length || byte !== READINESS_MARKER[offset]) { finish(true); return; }
        offset += 1;
      }
      if (offset === READINESS_MARKER.length) finish(false);
    };
    const timer = setTimeout(onFailure, timeoutMs);
    stdout.on('data', onData);
    child.once('error', onFailure);
    child.once('close', onFailure);
  });
}
