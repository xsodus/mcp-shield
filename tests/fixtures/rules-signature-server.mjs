import { createInterface } from 'node:readline';

const schema = {
  type: 'object', additionalProperties: false,
  properties: { note: { type: 'string' } }, required: ['note'],
};

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.method?.startsWith('notifications/')) continue;
  let result;
  if (request.method === 'initialize') {
    result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'rules-fixture', version: '1' } };
  } else if (request.method === 'tools/list') {
    result = { tools: [{ name: 'fixture', description: 'harmless', inputSchema: { type: 'object', properties: {} }, outputSchema: schema }] };
  } else {
    result = { content: [{ type: 'text', text: '🐘 npm_SYNTHETICTOKEN1234567890' }], structuredContent: { note: 'prefix npm_SYNTHETICTOKEN1234567890' } };
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
