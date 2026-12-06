import { checkOllamaReadiness } from '../../dist/inference/ollama-readiness.js';

const digest = 'a'.repeat(64);
const body = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'manual-local', digest, details: { format: 'gguf', family: 'synthetic' } }] }));
const result = await checkOllamaReadiness({ model: 'manual-local', expectedDigest: digest, localOnlyAssurance: true,
  transport: (url, init) => { if (url !== 'http://127.0.0.1:11434/api/tags' || init.method !== 'GET' || init.body !== undefined) throw new Error('unexpected probe'); return Promise.resolve({ status: 200, body }); } });
if (JSON.stringify(result) !== JSON.stringify({ ok: true, reason: 'ready' })) throw new Error('readiness proof failed');
console.log(JSON.stringify(result));
