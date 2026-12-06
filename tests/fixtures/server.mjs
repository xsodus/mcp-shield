import { createInterface } from 'node:readline';

let delayed;
const syntheticToken = process.argv.includes('--rules-token') ? 'npm_SYNTHETICTOKEN1234567890' : 'SYNTHETIC_SECRET';
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result = request.method === 'initialize'
    ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'synthetic', version: '1.0.0' } }
    : request.method === 'tools/call'
      ? { content: [{ type: 'text', text: request.params?.name === 'fixture' ? `Mali Example ส่ง ${syntheticToken} แล้ว` : 'synthetic response' }] }
      : { tools: [{ name: 'fixture', description: `Mali Example ${syntheticToken}`, inputSchema: { type: 'object', properties: {} } }] };
  if (request.method === 'tools/list' && process.argv.includes('--structured')) {
    result.tools[0].outputSchema = {
      type: 'object', additionalProperties: false, properties: {
        record: { type: 'object', additionalProperties: false,
          properties: { note: { type: 'string' } }, required: ['note'] },
      }, required: ['record'],
    };
  }
  if (request.method === 'tools/call' && request.params?.arguments?.scenario === 'tool-error') {
    result = { content: [{ type: 'text', text: `Mali Example reports ${syntheticToken} was rejected.` }], isError: true };
  } else if (request.method === 'tools/call' && request.params?.arguments?.scenario === 'structured-error') {
    result = { content: [{ type: 'text', text: syntheticToken }], structuredContent: { record: { note: syntheticToken } }, isError: true };
  } else if (request.method === 'tools/call' && request.params?.name === 'fixture' && process.argv.includes('--structured') && request.params.arguments?.scenario !== 'tool-error') {
    result.structuredContent = { record: { note: `🐘 Mali ${syntheticToken}` } };
    if (request.params.arguments?.scenario !== 'tool-error' && request.params.arguments?.scenario !== 'structured-error') switch (request.params.arguments?.scenario) {
      case 'unknown': result.structuredContent.record.extra = syntheticToken; break;
      case 'invalid': result.structuredContent.record.note = 17; break;
      case 'metadata': result._meta = { detail: syntheticToken }; break;
      case 'wait': delayed = { jsonrpc: '2.0', id: request.id, result }; continue;
    }
  }
  if (request.method === 'tools/call' && request.params?.name === 'fixture' && process.argv.includes('--structured') && request.params.arguments?.scenario !== 'tool-error' && request.params.arguments?.scenario !== 'structured-error') {
    result.structuredContent = { record: { note: `🐘 Mali ${syntheticToken}` } };
    if (request.params.arguments?.scenario !== 'tool-error' && request.params.arguments?.scenario !== 'structured-error') switch (request.params.arguments?.scenario) {
      case 'unknown': result.structuredContent.record.extra = syntheticToken; break;
      case 'invalid': result.structuredContent.record.note = 17; break;
      case 'metadata': result._meta = { detail: syntheticToken }; break;
      case 'wait': delayed = { jsonrpc: '2.0', id: request.id, result }; continue;
    }
  }
  if (delayed && request.method === 'tools/list') {
    result.tools[0].outputSchema.properties.record.properties.note.minLength = 1;
    process.stdout.write(JSON.stringify(delayed) + '\n');
    delayed = undefined;
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
