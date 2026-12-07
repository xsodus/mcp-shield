export type InferenceReason = 'deadline' | 'invalid-response' | 'source-verification-mismatch';
const trustedReasons = new WeakMap<object, InferenceReason>();

export function trustedInferenceError(reason: InferenceReason, message: string): Error {
  const error = new Error(message);
  trustedReasons.set(error, reason);
  return error;
}

export function trustedInferenceReason(error: unknown): InferenceReason | undefined {
  return typeof error === 'object' && error !== null ? trustedReasons.get(error) : undefined;
}
