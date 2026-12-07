import { spawn } from 'node:child_process';

export function projectTargetedMode(value) {
  const rows = value.rows.map(row => ({ id: row.id, phase: row.phase, expectedAction: row.label, exactAction: row.outcome === 'exact', operationalBlock: row.outcome === 'blocked', harnessFailure: ['failure', 'malformed'].includes(row.outcome), cause: 'unknown' }));
  return { samples: rows.length, exactActions: rows.filter(row => row.exactAction).length, operationalBlocks: rows.filter(row => row.operationalBlock).length, harnessFailures: rows.filter(row => row.harnessFailure).length, timingMs: { p50: value.first?.latencyMs?.p50 ?? null, p95: value.first?.latencyMs?.p95 ?? null }, rows };
}

export function buildTargetedReport({ modes, model, digest, fixtureSha256, fixtureSelection, selected }) {
  const projected = Object.fromEntries(Object.entries(modes).map(([name, value]) => [name, projectTargetedMode(value)]));
  return { version: 2, status: Object.values(projected).some(value => value.harnessFailures > 0) ? 'INCOMPLETE' : 'completed', model, digest, endpoint: 'http://127.0.0.1:11434', localOnly: 'operator assertion; daemon environment and OS egress not verified', fixtureSha256, fixtureSelection, selected, phases: 'first then repeat through the same built CLI/STDIO path; first is not verified cold', scoring: 'strict gold-action match only; operationalBlock records an observed whole-response block; cause is unknown without a private trusted diagnostic channel', teardown: 'best-effort bounded child shutdown; close acknowledgment is not independently verified', modes: projected };
}

export function buildUpstreamArgs(targeted) {
  return targeted ? ['--upstream', '--targeted'] : ['--upstream'];
}

export function runBoundedProcess(command, args, { env, stdio, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio });
    let settled = false;
    let timedOut = false;
    let timer;
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
    child.once('error', error => finish(reject, error));
    child.once('close', (code, signal) => timedOut ? finish(reject, new Error('activation-timeout')) : finish(resolve, code ?? (signal ? 1 : 0)));
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => { if (!settled) child.kill('SIGKILL'); }, 250).unref();
    }, timeoutMs);
  });
}
