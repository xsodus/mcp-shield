import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDiagnostic, scoreAction } from '../../benchmarks/synthetic-v1/diagnostics.mjs';

test('benchmark diagnostics use fixed reasons without exposing errors', () => {
  assert.deepEqual([
    classifyDiagnostic(new Error('request timed out with secret payload')),
    classifyDiagnostic(new Error('Invalid source-bound model finding: hidden')),
    classifyDiagnostic(new Error('schema parse failed: hidden')),
    classifyDiagnostic(new Error('unexpected hidden failure')),
  ], ['timeout', 'source-verification-mismatch', 'invalid-response', 'other']);
  assert.deepEqual(scoreAction({ expected: 'block', actual: 'block', exact: true, diagnosticReason: 'blocked-detection' }), { exact: true, confirmedDetection: true, blockedByError: false });
  assert.deepEqual(scoreAction({ expected: 'block', actual: 'block', exact: true, diagnosticReason: 'other' }), { exact: false, confirmedDetection: false, blockedByError: true });
});
