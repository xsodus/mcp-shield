import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';

const state = process.argv[2];
const modelOnly = process.argv.includes('--model-only');
const cancelOnly = process.argv.includes('--cancel');
const digest = 'a'.repeat(64);
const tags = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-local', model: 'synthetic-local', digest, details: { format: 'gguf', family: 'synthetic' } }] }));
const transport = (url, init) => {
  if (url.endsWith('/api/tags')) return Promise.resolve({ status: 200, body: tags });
  if (cancelOnly) return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
  const request = JSON.parse(init.body);
  const field = JSON.parse(request.messages[1].content);
  const marker = modelOnly ? field.field : 'npm_SYNTHETICTOKEN1234567890';
  if (!modelOnly && field.field.includes(marker)) throw new Error('deterministic value was not pre-redacted');
  const start = field.field.indexOf(marker);
  const content = JSON.stringify({ sourceId: field.sourceId, findings: modelOnly ? [{ start, end: start + marker.length, type: 'token', text: marker }] : [] });
  return Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) });
};
await wrap(process.execPath, ['tests/fixtures/server.mjs', ...(modelOnly ? [] : ['--rules-token'])], new StateStore(state), { ollamaTransport: transport });
