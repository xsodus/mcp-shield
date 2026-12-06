import { z } from 'zod';
import { requestTagsBody, type OllamaOptions } from './ollama.js';

const digest = /^[a-f0-9]{64}$/;
const modelName = /^[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9._-]+)?$/;
const cloudName = /(?:^|[.:])cloud(?:$|[.:])|[-_.:]cloud$|ollama\.com|^https?:\/\//i;

const tagsSchema = z.strictObject({ models: z.array(z.strictObject({
  name: z.string().min(1).max(128),
  model: z.string().min(1).max(128).optional(),
  digest: z.string().regex(digest),
  details: z.strictObject({
    format: z.literal('gguf'),
    family: z.string().min(1).max(128).optional(),
    families: z.array(z.string().min(1).max(128)).min(1).max(32).optional(),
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

/**
 * Probe only the fixed local /api/tags inventory. This does not pull, load, or infer,
 * and intentionally returns no daemon metadata or model content to callers.
 */
export async function checkOllamaReadiness(options: OllamaReadinessOptions): Promise<OllamaReadiness> {
  if (options.localOnlyAssurance !== true) return refused('operator-assurance-required');
  if (!modelName.test(options.model) || options.model.length > 128) return refused('invalid-model');
  if (cloudName.test(options.model)) return refused('cloud-model-rejected');
  if (!digest.test(options.expectedDigest)) return refused('invalid-digest');

  let body: Uint8Array;
  try { body = await requestTagsBody(options); } catch { return refused('probe-failed'); }
  let parsed: z.infer<typeof tagsSchema>;
  try { parsed = tagsSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))); }
  catch { return refused('invalid-response'); }

  const matches = parsed.models.filter((entry) => entry.name === options.model || entry.model === options.model);
  if (matches.length === 0) return refused('model-not-found');
  if (matches.length !== 1) return refused('model-ambiguous');
  const entry = matches[0];
  if (cloudName.test(entry.name) || (entry.model !== undefined && cloudName.test(entry.model))) return refused('cloud-model-rejected');
  if (entry.digest !== options.expectedDigest) return refused('digest-mismatch');
  if (entry.details.format !== 'gguf' || (!entry.details.family && !entry.details.families?.length)) return refused('not-local-artifact');
  return { ok: true, reason: 'ready' };
}
