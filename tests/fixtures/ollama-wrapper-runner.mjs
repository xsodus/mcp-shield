import { wrap } from '../../dist/proxy/wrap.js';
import { StateStore } from '../../dist/storage/state.js';
import { appendFile } from 'node:fs/promises';

const state = process.argv[2];
const modelOnly = process.argv.includes('--model-only');
const cancelOnly = process.argv.includes('--cancel');
const revokeOnly = process.argv.includes('--revoke');
const oversizeOnly = process.argv.includes('--oversize');
const twoFields = process.argv.includes('--two-fields');
const marker = process.argv.find((arg) => arg.startsWith('--marker='))?.slice(9);
const signal = (name) => marker ? appendFile(`${marker}.${name}`, 'ok\n') : Promise.resolve();
const waitSignal = async (name) => { if (!marker) return; const deadline = Date.now() + 3000; while (Date.now() < deadline) { try { await import('node:fs/promises').then(({ access }) => access(`${marker}.${name}`)); return; } catch { await new Promise((resolve) => setTimeout(resolve, 5)); } } throw new Error(`missing ${name} signal`); };
const digest = 'a'.repeat(64);
const tags = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-local', model: 'synthetic-local', digest, details: { format: 'gguf', family: 'synthetic' } }] }));
const transport = async (url, init) => {
  if (url.endsWith('/api/tags')) return Promise.resolve({ status: 200, body: tags });
  const request = JSON.parse(init.body);
  const field = JSON.parse(request.messages[1].content);
  if (cancelOnly) return new Promise((_resolve, reject) => {
    const abort = () => { void signal('abort-ack').then(() => reject(new Error('cancelled')), reject); };
    init.signal?.addEventListener('abort', abort, { once: true });
    if (init.signal?.aborted) abort();
    void signal('chat-started').catch(reject);
  });
  await signal('chat-started');
  if (revokeOnly) return waitSignal('release').then(() => ({ status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ sourceId: field.sourceId, findings: [] }) }, done: true })) }));
  const marker = modelOnly ? field.field : 'npm_SYNTHETICTOKEN1234567890';
  if (!modelOnly && field.field.includes(marker)) throw new Error('deterministic value was not pre-redacted');
  const start = field.field.indexOf(marker);
  const content = JSON.stringify({ sourceId: field.sourceId, findings: modelOnly ? [{ start, end: start + marker.length, type: 'token', text: marker }] : [] });
  return Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) });
};
await wrap(process.execPath, [oversizeOnly ? 'tests/fixtures/oversize-server.mjs' : twoFields ? 'tests/fixtures/two-field-server.mjs' : 'tests/fixtures/server.mjs', ...(modelOnly || oversizeOnly || twoFields ? [] : ['--rules-token'])], new StateStore(state), { ollamaTransport: transport });
