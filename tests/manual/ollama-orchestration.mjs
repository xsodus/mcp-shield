import assert from 'node:assert/strict';
import { orchestrateOllamaField } from '../../dist/policy/ollama-orchestration.js';

const result = await orchestrateOllamaField('synthetic-local', { path: '/content/0/text', text: 'Thai 🐘 model-only fixture' }, {
  allowedModel: 'synthetic-local',
  transport: async (_url, init) => {
    const request = JSON.parse(init.body); const source = JSON.parse(request.messages[1].content);
    const start = source.field.indexOf('model-only');
    const content = JSON.stringify({ sourceId: source.sourceId, findings: [{ start, end: start + 10, type: 'token', text: 'model-only' }] });
    return { status: 200, body: new TextEncoder().encode(JSON.stringify({ message: { role: 'assistant', content }, done: true })) };
  },
});
assert.equal(result.get('/content/0/text'), 'Thai 🐘 [REDACTED] fixture');
process.stdout.write('PASS: built Ollama orchestration bound a canned model finding to the sent trusted field.\n');
