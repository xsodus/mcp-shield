import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { OLLAMA_TAGS_URL } from '../src/inference/ollama.js';
import { checkOllamaReadiness } from '../src/inference/ollama-readiness.js';

const model = 'synthetic-local';
const expectedDigest = 'a'.repeat(64);
const tags = (entries: unknown[]) => new TextEncoder().encode(JSON.stringify({ models: entries }));
const entry = (overrides: Record<string, unknown> = {}) => ({ name: model, model, modified_at: '2026-01-01T00:00:00Z', size: 123456, digest: expectedDigest, details: { parent_model: '', format: 'gguf', family: 'synthetic', families: ['synthetic'], parameter_size: '1B', quantization_level: 'Q4_K_M', ...((overrides.details as object | undefined) ?? {}) }, ...overrides });
const base = { model, expectedDigest, localOnlyAssurance: true };

describe('Ollama local readiness probe', () => {
  it('accepts local inventory metadata returned by Ollama 0.40', async () => {
    const local = entry({ capabilities: ['completion', 'tools'], details: { parent_model: '', format: 'gguf', family: 'qwen2', families: ['qwen2'], parameter_size: '1.5B', quantization_level: 'Q4_K_M', context_length: 32768, embedding_length: 1536, runner: 'ggml' } });
    await expect(checkOllamaReadiness({ ...base, transport: () => Promise.resolve({ status: 200, body: tags([local]) }) })).resolves.toEqual({ ok: true, reason: 'ready' });
    await expect(checkOllamaReadiness({ ...base, expectedDigest: 'b'.repeat(64), transport: () => Promise.resolve({ status: 200, body: tags([local]) }) })).resolves.toEqual({ ok: false, reason: 'digest-mismatch' });
  });
  it('uses only fixed GET /api/tags and returns a safe ready result', async () => {
    let seen: { url: string; method?: string; body?: unknown } | undefined;
    await expect(checkOllamaReadiness({ ...base, transport: (url, init) => { seen = { url, method: init.method, body: init.body }; return Promise.resolve({ status: 200, body: tags([entry()]) }); } })).resolves.toEqual({ ok: true, reason: 'ready' });
    expect(seen).toEqual({ url: OLLAMA_TAGS_URL, method: 'GET', body: undefined });
  });

  it('reuses the bounded direct transport for a GET probe', async () => {
    class Response extends EventEmitter { statusCode = 200; headers: Record<string, string> = { 'content-length': String(tags([entry()]).byteLength) }; resume(): void {} destroy(): void {} }
    class Request extends EventEmitter { end(): void { setTimeout(() => { const response = new Response(); this.callback(response); response.emit('data', Buffer.from(tags([entry()]))); response.emit('end'); }, 0); } destroy(): void {} callback: (response: Response) => void = () => {}; }
    let seen: { path?: string; method?: string } = {};
    const result = await checkOllamaReadiness({ ...base, requestFactory: (options, callback) => { seen = { path: options.path, method: options.method }; const request = new Request(); request.callback = callback as never; return request as never; } });
    expect(result).toEqual({ ok: true, reason: 'ready' });
    expect(seen).toEqual({ path: '/api/tags', method: 'GET' });
  });

  it('requires explicit local-only assurance before any probe', async () => {
    let calls = 0;
    await expect(checkOllamaReadiness({ ...base, localOnlyAssurance: false, transport: () => { calls++; return Promise.resolve({ status: 200, body: tags([]) }); } })).resolves.toEqual({ ok: false, reason: 'operator-assurance-required' });
    expect(calls).toBe(0);
  });

  it('uses a snapshot of identity and bounds across the asynchronous probe', async () => {
    const options: { model: string; expectedDigest: string; localOnlyAssurance: boolean; maxResponseBytes: number; transport?: (url: string, init: RequestInit) => Promise<{ status: number; body: Uint8Array }> } = { ...base, maxResponseBytes: 4096, transport: () => { options.model = 'other:latest'; options.expectedDigest = 'b'.repeat(64); options.localOnlyAssurance = false; options.maxResponseBytes = 1; return Promise.resolve({ status: 200, body: tags([entry()]) }); } };
    const result = await checkOllamaReadiness(options);
    expect(result).toEqual({ ok: true, reason: 'ready' });
  });

  it('rejects cloud selectors, invalid digests, and untrusted metadata', async () => {
    await expect(checkOllamaReadiness({ ...base, model: 'synthetic:cloud', transport: () => Promise.resolve({ status: 200, body: tags([]) }) })).resolves.toEqual({ ok: false, reason: 'cloud-model-rejected' });
    await expect(checkOllamaReadiness({ ...base, expectedDigest: 'not-a-digest', transport: () => Promise.resolve({ status: 200, body: tags([]) }) })).resolves.toEqual({ ok: false, reason: 'invalid-digest' });
    await expect(checkOllamaReadiness({ ...base, transport: () => Promise.resolve({ status: 200, body: tags([entry({ details: { format: 'safetensors', family: 'synthetic' } })]) }) })).resolves.toEqual({ ok: false, reason: 'invalid-response' });
    await expect(checkOllamaReadiness({ ...base, transport: () => Promise.resolve({ status: 200, body: tags([entry({ remote: true })]) }) })).resolves.toEqual({ ok: false, reason: 'invalid-response' });
  });

  it('fails closed on absent, duplicate, mismatched, and oversized inventory', async () => {
    const probe = (body: Uint8Array, extra: Record<string, unknown> = {}) => checkOllamaReadiness({ ...base, ...extra, transport: () => Promise.resolve({ status: 200, body }) });
    await expect(probe(tags([]))).resolves.toEqual({ ok: false, reason: 'model-not-found' });
    await expect(probe(tags([entry(), entry({ name: model + '-other', model: 'other' })]))).resolves.toEqual({ ok: true, reason: 'ready' });
    await expect(probe(tags([entry(), entry({ name: 'other:latest', model })]))).resolves.toEqual({ ok: false, reason: 'model-ambiguous' });
    await expect(probe(tags([entry({ model: 'other:latest' })]))).resolves.toEqual({ ok: false, reason: 'model-ambiguous' });
    await expect(probe(tags([entry({ digest: 'b'.repeat(64) })]))).resolves.toEqual({ ok: false, reason: 'digest-mismatch' });
    await expect(probe(tags([entry({ digest: expectedDigest })]), { expectedDigest: `sha256:${expectedDigest}` })).resolves.toEqual({ ok: true, reason: 'ready' });
    await expect(probe(tags([entry({ digest: `sha256:${expectedDigest}` })]), { expectedDigest: `sha256:${expectedDigest}` })).resolves.toEqual({ ok: true, reason: 'ready' });
    await expect(probe(tags([entry({ digest: `sha256:${expectedDigest}` })]))).resolves.toEqual({ ok: true, reason: 'ready' });
    await expect(probe(new Uint8Array(1024), { maxResponseBytes: 64 })).resolves.toEqual({ ok: false, reason: 'probe-failed' });
  });
});
