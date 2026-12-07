export const DIAGNOSTIC_REASONS = Object.freeze(['blocked-detection', 'timeout', 'invalid-response', 'source-verification-mismatch', 'other']);

// Only trusted code may provide diagnosticSource. Exception text is never parsed.
export function classifyDiagnostic(event) {
  const source = event && typeof event === 'object' ? event.diagnosticSource : undefined;
  if (source === 'deterministic') return 'blocked-detection';
  if (source === 'adapter-timeout') return 'timeout';
  if (source === 'adapter-invalid-response') return 'invalid-response';
  if (source === 'source-verifier') return 'source-verification-mismatch';
  return 'other';
}

export function scoreAction({ expected, actual, exact, diagnosticReason }) {
  const confirmedDetection = expected === 'block' && actual === 'block' && diagnosticReason === 'blocked-detection';
  const blockedByError = actual === 'block' && !confirmedDetection;
  return { exact: Boolean(exact && !blockedByError), confirmedDetection, blockedByError };
}
