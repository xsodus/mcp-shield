import { createInterface } from 'node:readline';

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  const result = request.method === 'initialize'
    ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1.0.0' } }
    : request.method === 'tools/call'
      ? { content: [{ type: 'text', text: request.params?.name === 'fixture' ? 'Mali Example ส่ง SYNTHETIC_SECRET แล้ว' : 'synthetic response' }] }
      : { tools: [{ name: 'fixture', description: 'Mali Example SYNTHETIC_SECRET', inputSchema: { type: 'object', properties: {} } }] };
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
