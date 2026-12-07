import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';

const fixtures = JSON.parse(await readFile(new URL('../../benchmarks/synthetic-v1/fixtures.json', import.meta.url))).fixtures;
const selected = new Map(fixtures.filter(f => f.id === 'en-jwt-4' || f.id === 'en-api-key-4').map(f => [f.id, f]));
const outputSchema = {
  type: 'object', additionalProperties: false,
  properties: { record: { type: 'object', additionalProperties: false, properties: { note: { type: 'string' } }, required: ['note'] } },
  required: ['record'],
};

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  if (request.method === 'initialize') {
    result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'private-reason-synthetic', version: '1' } };
  } else if (request.method === 'tools/list') {
    result = { tools: [
      { name: 'fixture-text', inputSchema: { type: 'object', properties: {} } },
      { name: 'fixture-structured', inputSchema: { type: 'object', properties: {} }, outputSchema },
    ] };
  } else if (request.method === 'tools/call') {
    const fixture = selected.get(request.params?.arguments?.id);
    if (!fixture) throw new Error('unknown synthetic fixture');
    result = fixture.representation === 'structuredContent' ? { content: [], ...fixture.response } : fixture.response;
  } else {
    throw new Error('unsupported synthetic method');
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`);
}
