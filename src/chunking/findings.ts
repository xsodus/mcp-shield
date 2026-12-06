import { z } from "zod";
export type FindingType = 'token' | 'api-key' | 'jwt' | 'password' | 'private-key' | 'credential';

export interface Finding {
  chunkId: string;
  path: string;
  start: number;
  end: number;
  type: string;
  text: string;
}

export interface FindingWindow {
  chunkId: string;
  path: string;
  start: number;
  end: number;
  boundaries: number[];
}

const allowed = new Set<FindingType>(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']);
const blocking = new Set<FindingType>(['password', 'private-key', 'credential']);

function invalid(): never { throw new Error('Invalid contextual finding'); }

function validOffset(text: string, offset: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= text.length &&
    !(offset > 0 && offset < text.length &&
      /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}

function reconcile(fieldText: string, findings: Finding[]): Finding[] {
  const sorted = findings.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Finding[] = [];
  for (const current of sorted) {
    const prior = merged.at(-1);
    if (!prior || current.start >= prior.end) {
      merged.push({ ...current });
      continue;
    }
    if (blocking.has(current.type as FindingType) || blocking.has(prior.type as FindingType)) {
      invalid();
    }
    const start = prior.start;
    const end = Math.max(prior.end, current.end);
    merged[merged.length - 1] = { ...prior, start, end, text: fieldText.slice(start, end) };
  }
  return merged;
}

export function applyFindings(
  fields: ReadonlyMap<string, string>,
  windows: FindingWindow[],
  responses: readonly { expectedChunkId: string; raw: unknown }[],
): Map<string, string> & { diagnostics: string[] } {
  if (responses.length > 10000 || windows.length > 10000) invalid();
  const byId = new Map<string, FindingWindow>();
  for (const window of windows) {
    if (byId.has(window.chunkId)) invalid();
    const text = fields.get(window.path);
    if (text === undefined || !validOffset(text, window.start) || !validOffset(text, window.end) ||
        window.start >= window.end || window.boundaries[0] !== 0 ||
        window.boundaries.at(-1) !== window.end - window.start) invalid();
    for (let i = 1; i < window.boundaries.length; i++) {
      if (!validOffset(text.slice(window.start, window.end), window.boundaries[i]) ||
          window.boundaries[i] <= window.boundaries[i - 1]) invalid();
    }
    byId.set(window.chunkId, window);
  }

  const grouped = new Map<string, Finding[]>();
  let totalFindings = 0;
  const invoked = new Set<string>();
  for (const response of responses) {
    if (invoked.has(response.expectedChunkId)) invalid();
    invoked.add(response.expectedChunkId);
    const window = byId.get(response.expectedChunkId);
    if (!window) invalid();
    const envelope = z.strictObject({
      chunkId: z.string().min(1).max(128),
      findings: z.array(z.strictObject({
        path: z.string().min(1).max(1024), start: z.number().int().nonnegative().safe(),
        end: z.number().int().positive().safe(), type: z.enum(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']),
        text: z.string().min(1).max(65536),
      })).max(10000),
    }).safeParse(response.raw);
    if (!envelope.success || envelope.data.chunkId !== response.expectedChunkId ||
        totalFindings + envelope.data.findings.length > 10000) invalid();
    totalFindings += envelope.data.findings.length;
    const findings = envelope.data.findings.map(f => ({ ...f, chunkId: response.expectedChunkId }));
    for (const finding of findings) {
      const field = fields.get(finding.path);
      if (!field || window.path !== finding.path || !allowed.has(finding.type) ||
          finding.start < window.start || finding.end > window.end || finding.start >= finding.end ||
          !validOffset(field, finding.start) || !validOffset(field, finding.end) ||
          field.slice(finding.start, finding.end) !== finding.text) invalid();
      if (blocking.has(finding.type)) throw new Error('Response blocked by credential finding');
      const list = grouped.get(finding.path) ?? [];
      list.push(finding);
      grouped.set(finding.path, list);
    }
  }

  const result = new Map(fields) as Map<string, string> & { diagnostics: string[] };
  for (const [path, spans] of grouped) {
    const original = fields.get(path)!;
    const merged = reconcile(original, spans);
    let safe = original;
    for (const span of merged.sort((a, b) => b.start - a.start)) {
      safe = safe.slice(0, span.start) + '[REDACTED]' + safe.slice(span.end);
    }
    result.set(path, safe);
  }
  result.diagnostics = [];
  return result;
}
