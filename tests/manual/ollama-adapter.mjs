import assert from 'node:assert/strict';
import { OLLAMA_CHAT_URL, requestFindings } from '../../dist/inference/ollama.js';

let observed;
const findings = await requestFindings('synthetic-local', 'synthetic fixture', { allowedModel: 'synthetic-local',
  transport: (url, init) => {
    observed = { url, body: JSON.parse(init.body) };
    return Promise.resolve({ status: 200, body: new TextEncoder().encode(JSON.stringify({
      model: 'synthetic-local', message: { role: 'assistant', content: '{"findings":[{"start":0,"end":8,"type":"token"}]}' }, done: true,
    })) });
  },
});
assert.equal(observed.url, OLLAMA_CHAT_URL);
assert.equal(observed.body.stream, false);
assert.equal(observed.body.tools, undefined);
assert.deepEqual(findings, [{ start: 0, end: 8, type: 'token' }]);
process.stdout.write('PASS: built Ollama adapter accepted a bounded synthetic canned response without tools or external transport.\n');
