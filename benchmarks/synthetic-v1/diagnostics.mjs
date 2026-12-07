export const DIAGNOSTIC_REASONS = Object.freeze(['blocked-detection', 'timeout', 'invalid-response', 'source-verification-mismatch', 'other']);

export function classifyDiagnostic(error) {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (message.includes('requires blocking') || message.includes('credential requires blocking') || message.includes('password requires blocking')) return 'blocked-detection';
  if (message.includes('timeout') || message.includes('deadline') || message.includes('timed out')) return 'timeout';
  if (message.includes('source-bound') || message.includes('source span') || message.includes('matched text')) return 'source-verification-mismatch';
  if (message.includes('invalid') || message.includes('schema') || message.includes('json')) return 'invalid-response';
  return 'other';
}

export function scoreAction({ expected, actual, exact, diagnosticReason }) {
  const confirmedDetection = expected === 'block' && actual === 'block' && diagnosticReason === 'blocked-detection';
  const blockedByError = actual === 'block' && !confirmedDetection;
  return { exact: Boolean(exact && !blockedByError), confirmedDetection, blockedByError };
}
