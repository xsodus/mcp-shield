import { scanKnown } from '../scanner/known.js';
import { applyFindings, type FindingWindow } from '../chunking/findings.js';
import { trustedInferenceError, type InferenceDetail } from '../inference/reasons.js';
import { z } from 'zod';

const findingType = z.enum(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']);
const modelResponse = z.strictObject({
  sourceId: z.string().min(1).max(128),
  findings: z.array(z.strictObject({
    start: z.number().int().nonnegative().safe(),
    end: z.number().int().positive().safe(),
    type: findingType,
    text: z.string().min(1).max(65536),
  })).max(256),
});

export type TrustedSourceWindow = {
  sourceId: string;
  path: string;
  text: string;
  start: number;
  end: number;
};

function safeBoundary(text: string, offset: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= text.length &&
    !(offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}

const INVALID_MESSAGE = 'Invalid source-bound model finding';

function invalidLocal(): never { throw new Error(INVALID_MESSAGE); }
function invalidResponse(): never { throw trustedInferenceError('invalid-response', INVALID_MESSAGE); }
function invalidClaim(detail: InferenceDetail): never { throw trustedInferenceError('source-verification-mismatch', INVALID_MESSAGE, detail); }

/**
 * Verify findings against one complete trusted decoded source field. Model offsets
 * are relative to that field, never to an instruction/template. The bounded text
 * claim must exactly match the original source slice and is never logged.
 */
export function verifySourceBoundFindings(source: TrustedSourceWindow, raw: unknown): Map<string, string> & { diagnostics: string[] } {
  if (!source || typeof source !== 'object' || typeof source.sourceId !== 'string' || typeof source.path !== 'string' ||
      typeof source.text !== 'string' || !Number.isSafeInteger(source.start) || !Number.isSafeInteger(source.end) ||
      source.sourceId.length === 0 || source.sourceId.length > 128 || source.path.length > 1024 ||
      source.start !== 0 || source.end !== source.text.length || !safeBoundary(source.text, source.start) ||
      !safeBoundary(source.text, source.end) || source.start >= source.end || source.end - source.start > 1_048_576) invalidLocal();
  const parsed = modelResponse.safeParse(raw);
  if (!parsed.success) invalidResponse();
  if (parsed.data.sourceId !== source.sourceId) invalidClaim('source-id-mismatch');
  const windowText = source.text.slice(source.start, source.end);
  const seen = new Set<string>();
  const converted = parsed.data.findings.map((finding) => {
    if (!safeBoundary(windowText, finding.start) || !safeBoundary(windowText, finding.end) || finding.start >= finding.end) invalidClaim('invalid-span');
    const absoluteStart = source.start + finding.start;
    const absoluteEnd = source.start + finding.end;
    if (source.text.slice(absoluteStart, absoluteEnd) !== finding.text) invalidClaim('text-mismatch');
    const key = `${absoluteStart}:${absoluteEnd}:${finding.type}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    return { path: source.path, start: absoluteStart, end: absoluteEnd, type: finding.type, text: source.text.slice(absoluteStart, absoluteEnd) };
  }).filter((finding): finding is NonNullable<typeof finding> => finding !== undefined);
  const sorted = [...converted].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end &&
        (sorted[i].start !== sorted[i - 1].start || sorted[i].end !== sorted[i - 1].end)) invalidClaim('overlapping-spans');
  }
  let deterministicMatches;
  try { deterministicMatches = scanKnown(windowText); }
  catch { invalidLocal(); }
  const deterministic = deterministicMatches.map((finding) => ({
    path: source.path, start: source.start + finding.start, end: source.start + finding.end,
    type: finding.type, text: source.text.slice(source.start + finding.start, source.start + finding.end),
  }));
  const window: FindingWindow = { chunkId: source.sourceId, path: source.path, start: source.start, end: source.end, boundaries: [0, source.end - source.start] };
  const result = applyFindings(new Map([[source.path, source.text]]), [window], [{ expectedChunkId: source.sourceId, raw: {
    chunkId: source.sourceId, findings: [...converted, ...deterministic],
  } }]);
  const sanitized = result.get(source.path);
  if (sanitized === undefined) invalidLocal();
  try {
    if (scanKnown(sanitized).length > 0) invalidLocal();
  } catch (error) {
    if (error instanceof Error && error.message === INVALID_MESSAGE) throw error;
    invalidLocal();
  }
  return result;
}
