import { describe, expect, it } from 'vitest';
import { inspectWithOllama } from '../src/policy/response.js';
import { defaultSettings } from '../src/storage/state.js';

const digest = 'a'.repeat(64);
const settings = { ...structuredClone(defaultSettings), mode: 'rules+ollama' as const, ollama: { model: 'synthetic-local', digest, localOnlyAssurance: true } };
const response = (content: string) => ({ jsonrpc: '2.0' as const, id: 1, result: { content: [{ type: 'text' as const, text: content }] } });
const tags = new TextEncoder().encode(JSON.stringify({ models: [{ name: 'synthetic-local', model: 'synthetic-local', digest, details: { format: 'gguf', family: 'synthetic' } }] }));

describe('opt-in Rules + Ollama wrapper path', () => {
  it('probes readiness before sending a bounded field and applies verified model findings', async () => {
    const calls: string[] = [];
    const transport = (url: string, init: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/api/tags')) return Promise.resolve({ status: 200, body: tags });
      const body = JSON.parse(init.body as string) as { messages: Array<{ content: string }> };
      const field = JSON.parse(body.messages[1].content) as { sourceId: string; field: string };
      const start = field.field.indexOf('model-only');
      const content = JSON.stringify({ sourceId: field.sourceId, findings: [{ start, end: start + 10, type: 'token', text: 'model-only' }] });
      return Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) });
    };
    const value = response('safe model-only phrase');
    const output = await inspectWithOllama(value, 'tools/call', settings, new Map(), undefined, { transport });
    expect((output as typeof value).result.content[0].text).toBe('safe [REDACTED] phrase');
    expect(calls[0]).toContain('/api/tags');
    expect(calls[1]).toContain('/api/chat');
  });

  it('blocks before field transport when readiness is unavailable', async () => {
    let calls = 0;
    await expect(inspectWithOllama(response('synthetic credential'), 'tools/call', settings, new Map(), undefined, {
      transport: (url) => { calls++; return Promise.resolve({ status: url.endsWith('/api/tags') ? 503 : 200, body: new Uint8Array() }); },
    })).rejects.toThrow('Ollama readiness refused');
    expect(calls).toBe(1);
  });
});
