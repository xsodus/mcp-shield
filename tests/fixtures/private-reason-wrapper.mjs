import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';

const state = process.argv[2];
const nonce = process.argv[3];
const diagnostics = process.argv.includes('--diagnostics');
const transportError = process.argv.includes('--transport-error');
const eventMode = process.argv.find(arg => arg.startsWith('--event='))?.slice('--event='.length) ?? 'valid';
let chatCount = 0;
const tags = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-local', model: 'synthetic-local', digest: 'a'.repeat(64), details: { format: 'gguf', family: 'synthetic' } }] }));

const transport = async (url, init) => {
  if (url.endsWith('/api/tags')) return { status: 200, body: tags };
  const request = JSON.parse(init.body);
  const field = JSON.parse(request.messages[1].content);
  chatCount += 1;
  if (transportError) throw new Error('synthetic transport failure');
  if (chatCount === 1) {
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content: '{' }, done: true })) };
  }
  const badText = '#';
  const content = JSON.stringify({ sourceId: field.sourceId, findings: [{ start: 0, end: 1, type: 'token', text: badText }] });
  return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) };
};

const send = (message) => {
  if (typeof process.send !== 'function' || !process.connected) return;
  try { process.send(message); } catch { /* private diagnostics are best effort */ }
};
const sink = diagnostics ? (event) => {
  const message = { kind: 'mcp-shield-inference-reason', nonce, event };
  if (eventMode === 'absent') return;
  if (eventMode === 'throw') throw new Error('synthetic sink failure');
  if (eventMode === 'invalid') { send({ kind: 'unexpected', event: { requestId: event.requestId, reason: 'invalid-response' } }); return; }
  if (eventMode === 'unmatched') { send({ kind: message.kind, nonce, event: { ...event, requestId: 999 } }); send(message); return; }
  if (eventMode === 'wrong-nonce') { send({ ...message, nonce: 'untrusted-nonce' }); return; }
  if (eventMode === 'late') { const timer = setTimeout(() => send(message), 250); timer.unref(); return; }
  send(message);
  if (eventMode === 'disconnect') { try { process.disconnect?.(); } catch { /* channel teardown is non-fatal */ } return; }
  if (eventMode === 'duplicate') send(message);
} : undefined;

await wrap(process.execPath, ['tests/fixtures/private-reason-upstream.mjs'], new StateStore(state), { ollamaTransport: transport, inferenceReasonSink: sink });
