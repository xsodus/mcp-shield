const reasonBrand = Symbol('mcp-shield-inference-reason');

export type InferenceReason = 'deadline' | 'invalid-response' | 'source-verification-mismatch';

export class TrustedInferenceError extends Error {
  readonly reason: InferenceReason;
  readonly [reasonBrand] = true;

  constructor(reason: InferenceReason, message: string) {
    super(message);
    this.name = 'Error';
    this.reason = reason;
  }
}

export function trustedInferenceError(reason: InferenceReason, message: string): TrustedInferenceError {
  return new TrustedInferenceError(reason, message);
}

export function trustedInferenceReason(error: unknown): InferenceReason | undefined {
  return error instanceof TrustedInferenceError && error[reasonBrand] === true ? error.reason : undefined;
}
