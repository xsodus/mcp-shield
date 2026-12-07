import { describe, expect, it } from 'vitest';
import { requestBoundFindings, requestFindings } from '../src/inference/ollama.js';
import { trustedInferenceReason } from '../src/inference/reasons.js';
import { verifySourceBoundFindings } from '../src/policy/source-bound.js';

const response = (content: string) => new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true }));

describe('internal inference reason signals', () => {
  it('classifies only owned malformed model responses', async () => {
    await expect(requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', transport: () => Promise.resolve({ status: 200, body: response('{') }) })).rejects.toSatisfy(error => trustedInferenceReason(error) === 'invalid-response');
    await expect(requestFindings('local', 'safe', { allowedModel: 'local', transport: () => Promise.resolve({ status: 200, body: response('{') }) })).rejects.toSatisfy(error => trustedInferenceReason(error) === 'invalid-response');
  });

  it('classifies an owned deadline but not caller cancellation or arbitrary errors', async () => {
    const stalled = () => new Promise<never>(() => undefined);
    await expect(requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', timeoutMs: 5, transport: stalled })).rejects.toSatisfy(error => trustedInferenceReason(error) === 'deadline');
    const signalAware = (_url: string, init: RequestInit) => new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('transport aborted')), { once: true }));
    await expect(requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', timeoutMs: 5, transport: signalAware })).rejects.toSatisfy(error => trustedInferenceReason(error) === 'deadline');
    const controller = new AbortController(); controller.abort();
    await expect(requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', signal: controller.signal })).rejects.toSatisfy(error => trustedInferenceReason(error) === undefined);
    const inFlight = new AbortController();
    const request = requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', signal: inFlight.signal, transport: signalAware });
    inFlight.abort();
    await expect(request).rejects.toSatisfy(error => trustedInferenceReason(error) === undefined);
    await expect(requestBoundFindings('local', 'source', 'safe', { allowedModel: 'local', transport: () => Promise.reject(new Error('deadline')) })).rejects.toSatisfy(error => trustedInferenceReason(error) === undefined);
  });

  it('classifies source verification mismatches without changing the public message', () => {
    let error: unknown;
    try { verifySourceBoundFindings({ sourceId: 'source', path: '/content/0/text', text: 'safe', start: 0, end: 4 }, { sourceId: 'wrong', findings: [] }); }
    catch (cause) { error = cause; }
    expect(error).toMatchObject({ message: 'Invalid source-bound model finding' });
    expect(trustedInferenceReason(error)).toBe('source-verification-mismatch');
  });
});
