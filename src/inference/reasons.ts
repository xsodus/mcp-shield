export type InferenceReason = 'deadline' | 'invalid-response' | 'source-verification-mismatch';
export type InferenceDetail = 'source-id-mismatch' | 'invalid-span' | 'text-mismatch' | 'overlapping-spans';
const trustedDetails = new WeakMap<object, InferenceDetail>();
const trustedReasons = new WeakMap<object, InferenceReason>();

export function trustedInferenceError(reason: InferenceReason, message: string, detail?: InferenceDetail): Error {
  const error = new Error(message);
  trustedReasons.set(error, reason);
  if (reason === 'source-verification-mismatch' && detail) trustedDetails.set(error, detail);
  return error;
}

export function trustedInferenceReason(error: unknown): InferenceReason | undefined {
  return typeof error === 'object' && error !== null ? trustedReasons.get(error) : undefined;
}

export function trustedInferenceDetail(error: unknown): InferenceDetail | undefined {
  return typeof error === 'object' && error !== null ? trustedDetails.get(error) : undefined;
}
