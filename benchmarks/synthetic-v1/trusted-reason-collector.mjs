const REASONS = new Set(['deadline', 'invalid-response', 'source-verification-mismatch']);
const DETAILS = new Set(['source-id-mismatch', 'invalid-span', 'text-mismatch', 'overlapping-spans']);
const BLOCK_MESSAGE = 'Response blocked by MCP Shield.';

const isPlainRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function isExactBlockedResponse(value, requestId) {
  if (!isPlainRecord(value) || Object.keys(value).length !== 3 || value.jsonrpc !== '2.0' || value.id !== requestId ||
      !isPlainRecord(value.error) || Object.keys(value.error).length !== 2 || value.error.code !== -32603 ||
      value.error.message !== BLOCK_MESSAGE) return false;
  return !Object.hasOwn(value, 'result') && !Object.hasOwn(value.error, 'data');
}

export function createTrustedReasonCollector({ nonce, maxMessages = 128, maxMessageBytes = 4096 } = {}) {
  let poisoned = false;
  let closed = false;
  let active = null;
  let records = [];
  let observed = 0;

  const poison = () => { poisoned = true; active = null; records = []; };
  const finishActive = () => {
    if (!active) return;
    if (active.event && (!active.completed || !active.blocked)) { poison(); return; }
    if (active.event) records.push(active.event);
    active = null;
    if (records.length > maxMessages) poison();
  };

  return Object.freeze({
    beginRequest({ requestId, fixtureId, phase }) {
      if (closed || poisoned || !Number.isSafeInteger(requestId) || requestId <= 0 || typeof fixtureId !== 'string' || typeof phase !== 'string') {
        poison();
        return;
      }
      // Receipt-time context is immutable and remains active until the next request
      // starts, allowing a response/event pair to drain before another write.
      finishActive();
      active = Object.freeze({ requestId, fixtureId, phase, completed: false, blocked: false, event: null });
    },
    observe(message) {
      if (poisoned) return;
      if (closed) { poison(); return; }
      observed += 1;
      if (observed > maxMessages) { poison(); return; }
      if (!active || !isPlainRecord(message) || Object.keys(message).length !== 3 ||
          message.kind !== 'mcp-shield-inference-reason' || message.nonce !== nonce || !isPlainRecord(message.event) ||
          (Object.keys(message.event).length !== 3 && Object.keys(message.event).length !== 4) ||
          Object.keys(message.event).some(key => !['requestId', 'method', 'reason', 'detail'].includes(key)) ||
          (Object.hasOwn(message.event, 'detail') && (message.event.reason !== 'source-verification-mismatch' || !DETAILS.has(message.event.detail))) || message.event.method !== 'tools/call' ||
          !Number.isSafeInteger(message.event.requestId) || message.event.requestId <= 0 ||
          !REASONS.has(message.event.reason) || message.event.requestId !== active.requestId || active.event) {
        poison();
        return;
      }
      let size;
      try { size = Buffer.byteLength(JSON.stringify(message), 'utf8'); } catch { poison(); return; }
      if (size > maxMessageBytes) { poison(); return; }
      // Only the validated tuple is retained; the received message is never stored.
      active = Object.freeze({ ...active, event: Object.freeze({ requestId: active.requestId, fixtureId: active.fixtureId, phase: active.phase, reason: message.event.reason, ...(message.event.detail ? { detail: message.event.detail } : {}) }) });
    },
    completeResponse(response) {
      if (closed || poisoned || !active) {
        poison();
        return false;
      }
      const blocked = isExactBlockedResponse(response, active.requestId);
      if (active.event && !blocked) {
        poison();
        return false;
      }
      active = Object.freeze({ ...active, completed: true, blocked });
      return blocked;
    },
    // IPC delivery can trail the wrapped stdout response by a turn or two. Keep
    // the receipt context active for this bounded drain before the next write.
    drain() { return new Promise(resolve => setTimeout(resolve, 50)); },
    failRequest() { if (!closed && !poisoned) poison(); },
    disconnect(orderly = false) { if (!orderly) poison(); },
    close() {
      if (active?.event && (!active.completed || !active.blocked)) poison();
      closed = true;
      finishActive();
    },
    snapshot() {
      if (active?.event) {
        if (!active.completed || !active.blocked) return { poisoned: true, reasons: [] };
        finishActive();
      }
      return { poisoned, reasons: poisoned ? [] : records.map(record => ({ ...record })) };
    },
  });
}
