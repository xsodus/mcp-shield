import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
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
    let unicodeCalls = 0;
    await expect(requestFindings('synthetic-local', 'ก'.repeat(20), {
      allowedModel: 'synthetic-local', maxInputBytes: 30,
      transport: () => { unicodeCalls++; return Promise.resolve({ status: 200, body: response({ findings: [] }) }); },
    })).rejects.toThrow('input exceeds bound');
    expect(unicodeCalls).toBe(0);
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

  it('streams against the selected response cap and cleans up the mocked Node request', async () => {
    class FakeResponse extends EventEmitter {
      statusCode = 200; headers: Record<string, string> = {}; destroyed = false;
      resume(): void { /* no-op */ }
      destroy(): void { this.destroyed = true; }
    }
    class FakeRequest extends EventEmitter {
      destroyed = false;
      end(): void { /* no-op */ }
      destroy(): void { this.destroyed = true; }
    }
    const exactBody = response({ findings: [] }); const exactResponse = new FakeResponse(); const exactRequest = new FakeRequest();
    const exact = requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local', maxResponseBytes: exactBody.byteLength,
      requestFactory: (_options, callback) => { setTimeout(() => { callback(exactResponse as never); exactResponse.emit('data', Buffer.from(exactBody.subarray(0, 3))); exactResponse.emit('data', Buffer.from(exactBody.subarray(3))); exactResponse.emit('end'); }, 0); return exactRequest as never; },
    });
    await expect(exact).resolves.toEqual([]);
    expect(exactRequest.destroyed).toBe(false);
    const overResponse = new FakeResponse(); const overRequest = new FakeRequest();
    await expect(requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local', maxResponseBytes: 4,
      requestFactory: (_options, callback) => { setTimeout(() => { callback(overResponse as never); overResponse.emit('data', Buffer.from('123')); overResponse.emit('data', Buffer.from('45')); }, 0); return overRequest as never; },
    })).rejects.toThrow('request failed');
    expect(overResponse.destroyed).toBe(true);
    expect(overRequest.destroyed).toBe(true);
  });

  it('does not create a request for a pre-aborted caller signal', async () => {
    const signal = new AbortController(); signal.abort(); let calls = 0;
    await expect(requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local', signal: signal.signal,
      requestFactory: () => { calls++; throw new Error('must not call'); },
    })).rejects.toThrow('cancelled');
    expect(calls).toBe(0);
  });

  it('cancels an in-flight request when the caller aborts', async () => {
    const caller = new AbortController(); let aborted = false;
    const pending = requestFindings('synthetic-local', prompt, {
      allowedModel: 'synthetic-local', signal: caller.signal,
      transport: async (_url, init) => await new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }, { once: true });
      }),
    });
    setTimeout(() => caller.abort(), 5);
    await expect(pending).rejects.toThrow('request failed');
    expect(aborted).toBe(true);
  });
});
