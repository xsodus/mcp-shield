import { expect, it } from 'vitest';
import { requestBoundFindings } from '../src/inference/ollama.js';

it('accepts Ollama cached prompt metadata while validating structured findings', async () => {
  const response = { model: 'local:latest', created_at: '2026-12-07T00:00:00Z', message: { role: 'assistant', content: JSON.stringify({ sourceId: 'source', findings: [] }) }, done: true, done_reason: 'stop', prompt_eval_cached_count: 12 };
  const transport = () => Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify(response)) });
  await expect(requestBoundFindings('local:latest', 'source', 'ordinary text', { allowedModel: 'local:latest', transport })).resolves.toEqual({ sourceId: 'source', findings: [] });
});
