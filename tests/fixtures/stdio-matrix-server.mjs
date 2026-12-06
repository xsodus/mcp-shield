import { createInterface } from 'node:readline';

const scenario = process.argv[2];
const schema = {
  type: 'object', additionalProperties: false,
  properties: { record: { type: 'object', additionalProperties: false,
    properties: { note: { type: 'string' } }, required: ['note'] } },
  required: ['record'],
};

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (scenario === 'notification') {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { text: 'synthetic notice' } })}\n`);
    continue;
  }
  if (scenario === 'server-request') {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'server-1', method: 'sampling/createMessage', params: { messages: [] } })}\n`);
    continue;
  }
  let result;
  if (request.method === 'initialize') {
    result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1' } };
    if (scenario === 'handshake-capability') result.capabilities.prompts = {};
    if (scenario === 'handshake-serverinfo') result.serverInfo.extra = 'synthetic';
    if (scenario === 'handshake-unsafe-serverinfo') result.serverInfo.name = 'SYNTHETIC_SECRET';
  } else if (request.method === 'tools/list') {
    const tool = { name: 'fixture', description: 'Mali Example SYNTHETIC_SECRET', inputSchema: { type: 'object', properties: {} }, outputSchema: schema };
    if (scenario === 'unsafe-tool-name') tool.name = 'SYNTHETIC_SECRET';
    if (scenario === 'unsafe-schema-key') tool.outputSchema = {
      type: 'object', additionalProperties: false, properties: { api_token: { type: 'string' } },
    };
    result = { tools: [tool] };
    if (scenario === 'duplicate-tools') result.tools.push({ ...tool });
  } else if (scenario === 'tool-error') {
    result = { content: [{ type: 'text', text: 'Mali Example says SYNTHETIC_SECRET failed.' }], isError: true };
  } else if (scenario === 'structured-result') {
    result = { content: [{ type: 'text', text: 'synthetic text' }], structuredContent: { record: { note: 'Mali SYNTHETIC_SECRET' } } };
  } else if (scenario === 'structured-missing') {
    result = { content: [{ type: 'text', text: 'synthetic text' }] };
  } else if (scenario === 'structured-wrong') {
    result = { content: [{ type: 'text', text: 'synthetic text' }], structuredContent: { record: { note: 7 } } };
  } else if (scenario === 'structured-extra') {
    result = { content: [{ type: 'text', text: 'synthetic text' }], structuredContent: { record: { note: 'safe', extra: 'synthetic' } } };
  } else if (scenario === 'structured-error') {
    result = { content: [{ type: 'text', text: 'synthetic error' }], structuredContent: { record: { note: 'synthetic' } }, isError: true };
  } else if (scenario === 'empty-tool-error') {
    result = { content: [], isError: true };
  } else if (scenario === 'binary') {
    result = { content: [{ type: 'image', data: 'c3ludGhldGlj' }] };
  } else if (scenario === 'resource') {
    result = { content: [{ type: 'resource', resource: { uri: 'file:///synthetic.txt', mimeType: 'text/plain', text: 'synthetic resource' } }] };
  } else if (scenario === 'metadata') {
    result = { content: [{ type: 'text', text: 'synthetic text' }], _meta: { note: 'synthetic' } };
  } else if (scenario === 'jsonrpc-error') {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'synthetic upstream error', data: 'synthetic detail' } })}\n`);
    continue;
  } else if (scenario === 'notification' || scenario === 'server-request') {
    continue;
  } else {
    result = { content: [{ type: 'text', text: 'Mali Example SYNTHETIC_SECRET' }] };
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
