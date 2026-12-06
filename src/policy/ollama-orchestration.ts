import { randomUUID } from 'node:crypto';
import { requestBoundFindings, type OllamaOptions } from '../inference/ollama.js';
import { verifySourceBoundFindings, type TrustedSourceWindow } from './source-bound.js';

export type OrchestrationField = { path: string; text: string };

/**
 * Internal future seam only. Deterministic preflight runs before any model call;
 * the model sees a structured, possibly redacted copy. No payload is logged and
 * the wrapper does not call this function yet.
 */
export async function orchestrateOllamaField(model: string, field: OrchestrationField, options: OllamaOptions): Promise<Map<string, string> & { diagnostics: string[] }> {
  if (!field.path || field.text.length === 0 || field.text.length > 1_048_576) throw new Error('Unsupported Ollama field');
  const sourceId = `ollama-source-${randomUUID()}`;
  const initial: TrustedSourceWindow = { sourceId, path: field.path, text: field.text, start: 0, end: field.text.length };
  const preflight = verifySourceBoundFindings(initial, { sourceId, findings: [] });
  const safeText = preflight.get(field.path);
  if (safeText === undefined) throw new Error('Unsupported Ollama field');
  const sent: TrustedSourceWindow = { ...initial, text: safeText, end: safeText.length };
  const response = await requestBoundFindings(model, sourceId, safeText, options);
  return verifySourceBoundFindings(sent, response);
}
