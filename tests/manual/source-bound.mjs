import assert from 'node:assert/strict';
import { verifySourceBoundFindings } from '../../dist/policy/source-bound.js';

const text = 'Thai ภาษาไทย 🐘 npm_SYNTHETICTOKEN1234567890';
const token = 'npm_SYNTHETICTOKEN1234567890';
const start = text.indexOf(token);
const result = verifySourceBoundFindings({ sourceId: 'manual-field', path: '/content/0/text', text, start: 0, end: text.length }, {
  sourceId: 'manual-field', findings: [{ start, end: start + token.length, type: 'token', text: token }],
});
assert.equal(result.get('/content/0/text'), 'Thai ภาษาไทย 🐘 [REDACTED]');
process.stdout.write('PASS: built source-bound verification redacted one synthetic finding against the trusted decoded field.\n');
