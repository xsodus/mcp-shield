import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDiagnostic, scoreAction } from '../../benchmarks/synthetic-v1/diagnostics.mjs';

test('benchmark diagnostics use fixed reasons without exposing errors', () => {
  assert.deepEqual([
    classifyDiagnostic({ diagnosticSource: 'adapter-timeout' }),
    classifyDiagnostic({ diagnosticSource: 'source-verifier' }),
    classifyDiagnostic({ diagnosticSource: 'adapter-invalid-response' }),
    classifyDiagnostic({ diagnosticSource: 'unknown' }),
    classifyDiagnostic(new Error('timeout source-bound schema hidden')),
  ], ['timeout', 'source-verification-mismatch', 'invalid-response', 'other', 'other']);
  assert.deepEqual(scoreAction({ expected: 'block', actual: 'block', exact: true, diagnosticReason: 'blocked-detection' }), { exact: true, confirmedDetection: true, blockedByError: false });
  assert.deepEqual(scoreAction({ expected: 'block', actual: 'block', exact: true, diagnosticReason: 'other' }), { exact: false, confirmedDetection: false, blockedByError: true });
});
