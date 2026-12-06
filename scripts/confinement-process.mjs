import { spawn } from 'node:child_process';
import { opendirSync, readFileSync } from 'node:fs';

const maximumTimeoutMs = 3000;
const cleanupTimeoutMs = 500;
const pollMs = 10;
const maximumProcEntries = 512;

export function processGroupHasRunningProcesses(processGroupId) {
  let directory;
  let inspected = 0;
  try {
    directory = opendirSync('/proc');
    let entry;
    while ((entry = directory.readSync()) !== null) {
      if (!/^\d+$/.test(entry.name)) continue;
      inspected += 1;
      if (inspected > maximumProcEntries) return true;
      let stat;
      try {
        stat = readFileSync(`/proc/${entry.name}/stat`, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        return true;
      }
      const match = stat.match(/^\d+ \(.*\) ([A-Z]) \d+ (\d+) /);
      if (!match) return true;
      if (Number(match[2]) === processGroupId && match[1] !== 'Z' && match[1] !== 'X') return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    try { directory?.closeSync(); } catch { /* Cleanup uncertainty fails closed. */ }
  }
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function outcomeWithin(outcome, milliseconds) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(undefined), milliseconds);
  });
  return Promise.race([outcome, timeout]).finally(() => clearTimeout(timer));
}

async function stopAndConfirmProcessGroup(processGroupId) {
  try {
    process.kill(-processGroupId, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') return false;
  }
  const deadline = Date.now() + cleanupTimeoutMs;
  while (processGroupHasRunningProcesses(processGroupId)) {
    if (Date.now() >= deadline) return false;
    await delay(pollMs);
  }
  return true;
}

async function stopUnexpectedChildren(processGroupId) {
  if (!processGroupHasRunningProcesses(processGroupId)) return true;
  await stopAndConfirmProcessGroup(processGroupId);
  return false;
}

export async function runBounded(executable, args, childEnv, timeoutMs = maximumTimeoutMs, readyMarker) {
  if (typeof executable !== 'string' || !Array.isArray(args) || childEnv === undefined
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maximumTimeoutMs) {
    return { ok: false, timedOut: false, childrenStopped: false };
  }

  let child;
  try {
    child = spawn(executable, args, {
      env: childEnv,
      stdio: readyMarker === undefined ? 'ignore' : ['ignore', 'pipe', 'ignore'],
      detached: true,
      shell: false,
    });
  } catch {
    return { ok: false, timedOut: false, childrenStopped: false };
  }

  let readySeen = readyMarker === undefined;
  let readyBuffer = '';
  if (readyMarker !== undefined && child.stdout !== null) {
    child.stdout.on('data', chunk => {
      readyBuffer = `${readyBuffer}${chunk.toString('utf8')}`.slice(-readyMarker.length);
      if (readyBuffer === readyMarker) readySeen = true;
    });
  }

  const outcome = new Promise(resolve => {
    child.once('error', () => resolve({ error: true }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const first = await outcomeWithin(outcome, timeoutMs);
  const timedOut = first === undefined;

  if (timedOut) {
    const processGroupId = child.pid;
    try { child.kill('SIGKILL'); } catch { /* The process group kill below remains authoritative. */ }
    const childrenStopped = Number.isInteger(processGroupId)
      && await stopAndConfirmProcessGroup(processGroupId);
    const exited = await outcomeWithin(outcome.then(() => true), cleanupTimeoutMs) === true;
    return {
      ok: false,
      timedOut: true,
      childrenStopped: childrenStopped && exited,
      readySeen,
    };
  }

  const result = first;
  const processGroupId = child.pid;
  const childrenStopped = Number.isInteger(processGroupId)
    && await stopUnexpectedChildren(processGroupId);
  return {
    ok: !result.error && result.code === 0 && childrenStopped,
    timedOut: false,
    childrenStopped,
    readySeen,
  };
}
