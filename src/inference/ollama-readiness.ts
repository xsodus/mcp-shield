import { z } from 'zod';
import { requestTagsBody, type OllamaOptions } from './ollama.js';

const digest = /^(?:sha256:)?[a-f0-9]{64}$/;
const modelName = /^[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9._-]+)?$/;
const cloudName = /(?:^|[.:])cloud(?:$|[.:])|[-_.:]cloud$|ollama\.com|^https?:\/\//i;

const tagsSchema = z.strictObject({ models: z.array(z.strictObject({
  name: z.string().min(1).max(128),
  model: z.string().min(1).max(128).optional(),
  modified_at: z.string().min(1).max(128).optional(),
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  digest: z.string().regex(digest),
  capabilities: z.array(z.string().max(128)).max(128).optional(),
  details: z.strictObject({
    parent_model: z.string().max(128).optional(),
    format: z.literal('gguf'),
    family: z.string().min(1).max(128).optional(),
    families: z.array(z.string().min(1).max(128)).min(1).max(32).optional(),
    parameter_size: z.string().max(128).optional(),
    quantization_level: z.string().max(128).optional(),
    context_length: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    embedding_length: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    runner: z.string().max(128).optional(),
  }),
})).max(256) });

export type OllamaReadinessReason =
  | 'ready' | 'operator-assurance-required' | 'invalid-model' | 'invalid-digest'
  | 'probe-failed' | 'invalid-response' | 'model-not-found' | 'model-ambiguous'
  | 'digest-mismatch' | 'cloud-model-rejected' | 'not-local-artifact';

export type OllamaReadiness = { ok: boolean; reason: OllamaReadinessReason };

export type OllamaReadinessOptions = OllamaOptions & {
  model: string;
  expectedDigest: string;
  /** Explicit owner acknowledgement that the daemon is configured local-only. */
  localOnlyAssurance?: boolean;
};

function refused(reason: OllamaReadinessReason): OllamaReadiness { return { ok: false, reason }; }
function canonicalDigest(value: string): string { return value.startsWith('sha256:') ? value.slice('sha256:'.length) : value; }
export function isValidOllamaModelSelector(value: string): boolean { return value.length <= 128 && modelName.test(value) && !cloudName.test(value); }
export function isValidOllamaDigest(value: string): boolean { return digest.test(value); }

/**
 * Probe only the fixed local /api/tags inventory. This does not pull, load, or infer,
 * and intentionally returns no daemon metadata or model content to callers.
 */
export async function checkOllamaReadiness(options: OllamaReadinessOptions): Promise<OllamaReadiness> {
  const modelSelector = options.model;
  const expectedDigest = options.expectedDigest;
  const localOnlyAssurance = options.localOnlyAssurance;
  const probeOptions = { ...options };
  if (localOnlyAssurance !== true) return refused('operator-assurance-required');
  if (modelSelector.length > 128 || !modelName.test(modelSelector)) return refused('invalid-model');
  if (cloudName.test(modelSelector)) return refused('cloud-model-rejected');
  if (!isValidOllamaDigest(expectedDigest)) return refused('invalid-digest');

  let body: Uint8Array;
  try { body = await requestTagsBody(probeOptions); } catch { return refused('probe-failed'); }
  let parsed: z.infer<typeof tagsSchema>;
  try { parsed = tagsSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))); }
  catch { return refused('invalid-response'); }

  const named = parsed.models.filter((entry) => entry.name === modelSelector);
  const aliases = parsed.models.filter((entry) => entry.name !== modelSelector && entry.model === modelSelector);
  if (aliases.length > 0) return refused('model-ambiguous');
  if (named.length === 0) return refused('model-not-found');
  if (named.length !== 1) return refused('model-ambiguous');
  const entry = named[0];
  if (entry.model !== undefined && entry.model !== modelSelector) return refused('model-ambiguous');
  if (cloudName.test(entry.name) || (entry.model !== undefined && cloudName.test(entry.model))) return refused('cloud-model-rejected');
  if (canonicalDigest(entry.digest) !== canonicalDigest(expectedDigest)) return refused('digest-mismatch');
  if (entry.details.format !== 'gguf' || (!entry.details.family && !entry.details.families?.length)) return refused('not-local-artifact');
  return { ok: true, reason: 'ready' };
}
