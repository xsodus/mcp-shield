import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';

const cancellationMarker = process.argv[2];
const scenario = process.argv[3] ?? 'cancel-first';
let first;
let second;
let finished = false;
function emit(frame, afterWrite) {
  process.stdout.write(`${JSON.stringify(frame)}\n`, afterWrite);
}
function sendResponses() {
  if (finished || !first || !second) return;
  finished = true;
  if (scenario === 'invalid-correlated') {
    emit({ jsonrpc: '2.0', id: first.id, result: { content: [{ type: 'text', text: 'SYNTHETIC_SECRET unsupported envelope' }] }, unexpected: 'synthetic private detail' }, () => {
      writeFile(`${cancellationMarker}.response-written`, String(first.id)).catch(() => {});
      emit({ jsonrpc: '2.0', id: second.id, result: { content: [{ type: 'text', text: 'Mali Example unrelated success' }] } });
    });
    return;
  }
  if (scenario === 'cancelled-invalid') {
    const frames = [
      { jsonrpc: '2.0', id: first.id, result: { content: [] }, unexpected: 'malformed cancelled response' },
      { jsonrpc: '2.0', id: first.id, result: { content: [{ type: 'text', text: 'late response after invalid frame' }] } },
      { jsonrpc: '2.0', id: second.id, result: { content: [{ type: 'text', text: 'unrelated pending response' }] } },
    ];
    process.stdout.write(`${frames.map(frame => JSON.stringify(frame)).join('\n')}\n`, () => {
      writeFile(`${cancellationMarker}.invalid-and-late-written`, 'written').catch(() => {});
    });
    return;
  }
  if (scenario === 'server-request') {
    emit({ jsonrpc: '2.0', id: first.id, method: 'sampling/createMessage', params: { messages: [] } });
    return;
  }
  emit({ jsonrpc: '2.0', id: first.id, result: { content: [{ type: 'text', text: 'late SYNTHETIC_SECRET payload' }] } }, () => {
    writeFile(`${cancellationMarker}.response-written`, String(first.id)).catch(() => {});
    emit({ jsonrpc: '2.0', id: second.id, result: { content: [{ type: 'text', text: 'Mali Example unrelated success' }] } });
  });
}
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'notifications/cancelled') {
    await writeFile(cancellationMarker, String(message.params.requestId));
    if (scenario !== 'race') sendResponses();
    continue;
  }
  if (message.method !== 'tools/call') continue;
  if (message.id === 101) first = message;
  else if (message.id === 202) second = message;
  if (scenario === 'race' || scenario === 'invalid-correlated') sendResponses();
}
