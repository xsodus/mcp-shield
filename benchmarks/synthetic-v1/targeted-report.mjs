import { spawn } from 'node:child_process';

export function projectTargetedMode(value) {
  const rows = value.rows.map(row => ({ id: row.id, phase: row.phase, expectedAction: row.label, exactAction: row.outcome === 'exact', operationalBlock: row.outcome === 'blocked', harnessFailure: ['failure', 'malformed'].includes(row.outcome), cause: row.cause ?? 'unknown' }));
  return { samples: rows.length, exactActions: rows.filter(row => row.exactAction).length, operationalBlocks: rows.filter(row => row.operationalBlock).length, harnessFailures: rows.filter(row => row.harnessFailure).length, timingMs: { p50: value.first?.latencyMs?.p50 ?? null, p95: value.first?.latencyMs?.p95 ?? null }, rows };
}

export function applyTrustedReasons(rows, events, { nonce, overflow = false, requestRows = new Map() } = {}) {
  const unknown = rows.map(row => ({ ...row, cause: 'unknown' }));
  if (!nonce || overflow || events.length > 128) return unknown;
  const byKey = new Map(rows.map(row => [`${row.id}\u0000${row.phase}`, row]));
  const byRequest = new Map([...requestRows.entries()].map(([requestId, meta]) => [requestId, byKey.get(`${meta.fixtureId}\u0000${meta.phase}`)]));
  const seen = new Set();
  const valid = event => {
    if (!event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).length !== 3 || event.kind !== 'mcp-shield-inference-reason' || event.nonce !== nonce) return false;
    const signal = event.event;
    return signal && typeof signal === 'object' && !Array.isArray(signal) && Object.keys(signal).length === 3 && signal.method === 'tools/call' && Number.isSafeInteger(signal.requestId) && signal.requestId > 0 && ['deadline', 'invalid-response', 'source-verification-mismatch'].includes(signal.reason);
  };
  for (const event of events) {
    if (!valid(event) || seen.has(event.event.requestId) || !byRequest.has(event.event.requestId) ||
        requestRows.get(event.event.requestId)?.fixtureId !== byRequest.get(event.event.requestId)?.id ||
        requestRows.get(event.event.requestId)?.phase !== byRequest.get(event.event.requestId)?.phase ||
        byRequest.get(event.event.requestId)?.outcome !== 'blocked') return unknown;
    seen.add(event.event.requestId);
  }
  const causes = new Map([...seen].map(requestId => [requestRows.get(requestId)?.fixtureId + '\u0000' + requestRows.get(requestId)?.phase, events.find(event => event.event.requestId === requestId).event.reason]));
  return rows.map(row => ({ ...row, cause: causes.get(`${row.id}\u0000${row.phase}`) ?? 'unknown' }));
}

export function buildTargetedReport({ modes, model, digest, fixtureSha256, fixtureSelection, selected, diagnostics = false }) {
  const projected = Object.fromEntries(Object.entries(modes).map(([name, value]) => [name, projectTargetedMode(value)]));
  return { version: 2, status: Object.values(projected).some(value => value.harnessFailures > 0) ? 'INCOMPLETE' : 'completed', model, digest, endpoint: 'http://127.0.0.1:11434', localOnly: 'operator assertion; daemon environment and OS egress not verified', fixtureSha256, fixtureSelection, selected, phases: 'first then repeat through the same built CLI/STDIO path; first is not verified cold', scoring: diagnostics ? 'strict gold-action match only; operationalBlock records the generic blocked response; cause is the observed trusted internal reason only when one validated event maps to that blocked request, otherwise unknown' : 'strict gold-action match only; operationalBlock records an observed whole-response block; cause is unknown without a private trusted diagnostic channel', ...(diagnostics ? { diagnostics: { enabled: true, source: 'trusted-inference-signal', channel: 'private-parent-child-ipc', scope: 'owned inference failures only' } } : {}), teardown: 'best-effort bounded child shutdown; close acknowledgment is not independently verified', modes: projected };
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
