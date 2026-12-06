import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';

const cancellationMarker = process.argv[2];
const pending = new Map();
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'notifications/cancelled') {
    await writeFile(cancellationMarker, String(message.params.requestId));
    continue;
  }
  if (message.method !== 'tools/call') continue;
  if (message.id === 101) {
    const timer = setTimeout(() => {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'late SYNTHETIC_SECRET payload' }] } })}\n`);
      pending.delete(message.id);
    }, 120);
    pending.set(message.id, timer);
  } else {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'Mali Example unrelated success' }] } })}\n`);
  }
}
