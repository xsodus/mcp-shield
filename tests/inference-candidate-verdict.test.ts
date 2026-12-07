import { describe, expect, it } from 'vitest';
import { requestCandidateVerdicts } from '../src/inference/candidate-verdict.js';

const req = { fieldId: 'field-1', context: 'x candidate-1 y candidate-2', candidateIds: ['candidate-1', 'candidate-2'] };
const response = (value: unknown) => new TextEncoder().encode(JSON.stringify({ done: true, message: { role: 'assistant', content: JSON.stringify(value) } }));

describe('candidate verdict adapter', () => {
  it('sends separate system and opaque candidate request and validates complete response', async () => {
    let body = '';
    const result = await requestCandidateVerdicts('local:latest', req, { allowedModel: 'local:latest', transport: (_url, init) => { body = typeof init.body === 'string' ? init.body : ''; return Promise.resolve({ status: 200, body: response({ fieldId: 'field-1', verdicts: [{ candidateId: 'candidate-1', action: 'redact' }, { candidateId: 'candidate-2', action: 'preserve' }] }) }); } });
    const parsed: { messages: Array<{ role: string; content: string }> } = JSON.parse(body) as { messages: Array<{ role: string; content: string }> }; expect(parsed.messages[0].role).toBe('system'); expect(parsed.messages[1].content).toContain('candidate-1'); expect(parsed.messages[1].content).not.toContain('secret-value'); expect(result.verdicts).toHaveLength(2);
  });
  it.each([
    [{ fieldId: 'field-1', verdicts: [{ candidateId: 'candidate-1', action: 'preserve' }] }],
    [{ fieldId: 'field-1', verdicts: [{ candidateId: 'candidate-1', action: 'preserve' }, { candidateId: 'candidate-1', action: 'redact' }] }],
    [{ fieldId: 'wrong', verdicts: [{ candidateId: 'candidate-1', action: 'preserve' }, { candidateId: 'candidate-2', action: 'preserve' }] }],
  ])('rejects incomplete, duplicate, or wrong-echo responses', async value => {
    await expect(requestCandidateVerdicts('local:latest', req, { allowedModel: 'local:latest', transport: () => Promise.resolve({ status: 200, body: response(value) }) })).rejects.toThrow('Candidate verdict request unavailable');
  });
  it('fails closed on deadline and malformed HTTP response', async () => {
    const stalled = (_url: string, init: RequestInit) => new Promise<{ status: number; body: Uint8Array }>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    await expect(requestCandidateVerdicts('local:latest', req, { allowedModel: 'local:latest', timeoutMs: 5, transport: stalled })).rejects.toThrow('Candidate verdict request unavailable');
    await expect(requestCandidateVerdicts('local:latest', req, { allowedModel: 'local:latest', transport: () => Promise.resolve({ status: 200, body: new TextEncoder().encode('{') }) })).rejects.toThrow('Candidate verdict request unavailable');
    const late = () => new Promise<{ status: number; body: Uint8Array }>(resolve => setTimeout(() => resolve({ status: 200, body: response({ fieldId: 'field-1', verdicts: [{ candidateId: 'candidate-1', action: 'preserve' }, { candidateId: 'candidate-2', action: 'preserve' }] }) }), 20));
    await expect(requestCandidateVerdicts('local:latest', req, { allowedModel: 'local:latest', timeoutMs: 5, transport: late })).rejects.toThrow('Candidate verdict request unavailable');
  });
  it('binds response validation to the sent snapshot', async () => {
    const mutable = { ...req, candidateIds: [...req.candidateIds] };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const pending = requestCandidateVerdicts('local:latest', mutable, { allowedModel: 'local:latest', transport: async (_url, init) => {
      await gate;
      const rawBody = typeof init.body === 'string' ? init.body : ''; const sent = JSON.parse(rawBody) as { messages: Array<{ content: string }> };
      const sentUser = JSON.parse(sent.messages[1].content) as typeof req;
      return { status: 200, body: response({ fieldId: sentUser.fieldId, verdicts: sentUser.candidateIds.map(candidateId => ({ candidateId, action: 'preserve' })) }) };
    } });
    mutable.fieldId = 'changed'; mutable.candidateIds.splice(0, 1); release();
    const result = await pending; expect(result.fieldId).toBe('field-1'); expect(result.verdicts.map(item => item.candidateId)).toEqual(['candidate-1', 'candidate-2']);
    await expect(requestCandidateVerdicts('local:latest', { ...req, extra: true } as typeof req, { allowedModel: 'local:latest', transport: () => Promise.reject(new Error('must not send')) })).rejects.toThrow('Invalid candidate verdict response');
  });
  it('rejects oversized arrays and never invokes candidate iterators or accessors', async () => {
    const oversized = { ...req, candidateIds: new Array(65).fill('candidate-1') };
    let called = false;
    await expect(requestCandidateVerdicts('local:latest', oversized, { allowedModel: 'local:latest', transport: () => { called = true; return Promise.reject(new Error('must not send')); } })).rejects.toThrow('Invalid candidate verdict response');
    expect(called).toBe(false);
    const accessorIds = ['candidate-1']; Object.defineProperty(accessorIds, '0', { get: () => { throw new Error('accessor invoked'); } });
    await expect(requestCandidateVerdicts('local:latest', { ...req, candidateIds: accessorIds }, { allowedModel: 'local:latest', transport: () => { called = true; return Promise.reject(new Error('must not send')); } })).rejects.toThrow('Invalid candidate verdict response');
    const iterableIds = ['candidate-1']; Object.defineProperty(iterableIds, Symbol.iterator, { get: () => { throw new Error('iterator invoked'); } });
    await expect(requestCandidateVerdicts('local:latest', { ...req, candidateIds: iterableIds }, { allowedModel: 'local:latest', transport: () => { called = true; return Promise.reject(new Error('must not send')); } })).rejects.toThrow('Invalid candidate verdict response');
  });
});
