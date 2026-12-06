import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';

const state = process.argv[2];
const digest = 'a'.repeat(64);
const tags = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-local', model: 'synthetic-local', digest, details: { format: 'gguf', family: 'synthetic' } }] }));
const transport = (url, init) => {
  if (url.endsWith('/api/tags')) return Promise.resolve({ status: 200, body: tags });
  const request = JSON.parse(init.body);
  const field = JSON.parse(request.messages[1].content);
  const content = JSON.stringify({ sourceId: field.sourceId, findings: [] });
  return Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) });
};
await wrap(process.execPath, ['tests/fixtures/server.mjs', '--rules-token'], new StateStore(state), { ollamaTransport: transport });
