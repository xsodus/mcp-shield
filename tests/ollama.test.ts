import { describe, expect, it } from 'vitest';
import { OLLAMA_CHAT_URL, requestFindings } from '../src/inference/ollama.js';

const prompt = 'synthetic 🐘 credential';
const response = (content: unknown) => new TextEncoder().encode(JSON.stringify({
  model: 'synthetic-local', message: { role: 'assistant', content: JSON.stringify(content) }, done: true,
}));

describe('isolated Ollama adapter', () => {
  it('sends bounded non-streaming schema requests to the fixed loopback endpoint', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const findings = await requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local',
      transport: (url, init) => { seen.url = url; seen.init = init; return Promise.resolve({ status: 200, body: response({ findings: [{ start: 12, end: 22, type: 'token' }] }) }); },
    });
    expect(findings).toEqual([{ start: 12, end: 22, type: 'token' }]);
    expect(seen.url).toBe(OLLAMA_CHAT_URL);
    expect(typeof seen.init?.body).toBe('string');
    const body = JSON.parse(seen.init?.body as string) as { stream?: boolean; tools?: unknown; format?: { type?: string; properties?: unknown } };
    expect(body.stream).toBe(false);
    expect(body.tools).toBeUndefined();
    expect(body.format).toMatchObject({ type: 'object', properties: { findings: { type: 'array' } } });
  });

  it('rejects cloud selectors and oversized input before transport', async () => {
    let calls = 0;
    const transport = () => { calls++; return Promise.resolve({ status: 200, body: response({ findings: [] }) }); };
    await expect(requestFindings('synthetic:cloud', prompt, { allowedModel: 'synthetic:cloud', transport })).rejects.toThrow('local Ollama model selector');
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'synthetic-local', maxInputBytes: 2, transport })).rejects.toThrow('input exceeds bound');
    expect(calls).toBe(0);
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'different-model', transport })).rejects.toThrow('Unauthorized local Ollama model selector');
  });

  it('fails closed on oversized, malformed, invalid, and non-success responses', async () => {
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'synthetic-local', maxResponseBytes: 2, transport: () => Promise.resolve({ status: 200, body: response({ findings: [] }) }) })).rejects.toThrow('request failed');
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'synthetic-local', transport: () => Promise.resolve({ status: 200, body: new TextEncoder().encode('{') }) })).rejects.toThrow('request failed');
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'synthetic-local', transport: () => Promise.resolve({ status: 200, body: response({ findings: [{ start: 0, end: 999, type: 'token' }] }) }) })).rejects.toThrow('request failed');
    await expect(requestFindings('synthetic-local', prompt, { allowedModel: 'synthetic-local', transport: () => Promise.resolve({ status: 503, body: new Uint8Array() }) })).rejects.toThrow('request failed');
  });

  it('aborts a stalled transport and clears its timeout', async () => {
    let aborted = false;
    await expect(requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local',
      timeoutMs: 10,
      transport: async (_url, init) => await new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }, { once: true });
      }),
    })).rejects.toThrow('request failed');
    expect(aborted).toBe(true);
  });

  it('enforces the hard deadline even when an injected transport ignores abort', async () => {
    const started = performance.now();
    await expect(requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local', timeoutMs: 20,
      transport: () => new Promise((resolve) => setTimeout(() => resolve({ status: 200, body: response({ findings: [] }) }), 500)),
    })).rejects.toThrow('request failed');
    expect(performance.now() - started).toBeLessThan(300);
  });
});
