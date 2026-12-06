import { compileSchema, type OutputSchema } from './output-schema.js';
import { mapToolResultFields, collectToolResultFields } from '../chunking/source-map.js';
import { z } from 'zod';
import { isSensitiveSchemaKey, scanKnown } from '../scanner/known.js';
import type { Settings } from '../storage/state.js';
import { checkOllamaReadiness } from '../inference/ollama-readiness.js';
import { orchestrateOllamaField } from './ollama-orchestration.js';
import type { OllamaTransport } from '../inference/ollama.js';

const textBlock = z.strictObject({ type: z.literal('text'), text: z.string() });
const envelope = z.strictObject({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number().int().safe()]),
});
const response = envelope.extend({
  result: z.strictObject({ content: z.array(textBlock).default([]), isError: z.boolean().optional(), structuredContent: z.unknown().optional() }),
});
const empty = z.strictObject({});
const initialize = envelope.extend({
  result: z.strictObject({
    protocolVersion: z.literal('2025-03-26'),
    capabilities: z.strictObject({ tools: empty }),
    serverInfo: z.strictObject({ name: z.string().min(1), version: z.string().min(1) }),
  }),
});
const list = envelope.extend({
  result: z.strictObject({ tools: z.array(z.strictObject({
    name: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/), description: z.string().optional(),
    outputSchema: z.unknown().optional(), inputSchema: z.strictObject({ type: z.literal('object'), properties: empty.optional() }),
  })).max(256) }),
});

function splitsSurrogate(text: string, offset: number): boolean {
  return /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(offset));
}

function sanitize(text: string, path: string): string {
  void path;
  const matches = scanKnown(text);
  let end = text.length;
  const parts: string[] = [];
  let previous: typeof matches[number] | undefined;
  for (const match of matches.sort((a, b) => b.start - a.start)) {
    if (previous && previous.start === match.start && previous.end === match.end &&
        previous.type === match.type && previous.text === match.text) continue;
    previous = match;
    if (match.end > end || text.slice(match.start, match.end) !== match.text ||
        splitsSurrogate(text, match.start) || splitsSurrogate(text, match.end)) throw new Error('Invalid finding');
    parts.push(text.slice(match.end, end), '[REDACTED]');
    end = match.start;
  }
  parts.push(text.slice(0, end));
  const safe = parts.reverse().join('');
  if (scanKnown(safe).length) throw new Error('Residual finding');
  return safe;
}

function checkIdentifier(text: string): void {
  if (scanKnown(text).length) throw new Error('Unsafe protocol identifier');
}

export function inspect(value: unknown, method: unknown, settings: Settings,
  catalog: Map<string, OutputSchema | undefined>, schema?: OutputSchema): unknown {
  if (method === 'initialize') {
    const message = initialize.parse(value);
    if (settings.mode === 'rules-only') {
      checkIdentifier(message.result.serverInfo.name);
      checkIdentifier(message.result.serverInfo.version);
    }
    return message;
  }
  if (method === 'tools/list') {
    const message = list.parse(value);
    if (settings.mode === 'rules-only') {
      checkIdentifier('tools/list');
    }
    for (const [index, tool] of message.result.tools.entries()) {
      if (catalog.has(tool.name)) throw new Error('Duplicate tool');
      if (settings.mode === 'rules-only') {
        checkIdentifier(tool.name);
        if (tool.description !== undefined) tool.description = sanitize(tool.description, `/tools/${index}/description`);
      }
      const compiled = tool.outputSchema === undefined ? undefined : compileSchema(tool.outputSchema, key => {
        if (settings.mode === 'rules-only') {
          checkIdentifier(key);
          if (isSensitiveSchemaKey(key)) throw new Error('Sensitive property');
        }
      });
      catalog.set(tool.name, compiled);
    }
    return list.parse(message);
  }
  if (method !== 'tools/call') throw new Error('Unsupported method');
  const message = response.parse(value);
  const isError = message.result.isError === true;
  if (isError && message.result.structuredContent !== undefined) throw new Error('Structured error result is unsupported');
  if (isError && message.result.content.length === 0) throw new Error('Empty tool error');
  if (!isError && !schema && (!message.result.content.length || message.result.structuredContent !== undefined)) throw new Error('Unbound result');
  const mapText = settings.mode === 'original' ? (text: string) => text : sanitize;
  if (isError && message.result.structuredContent !== undefined) throw new Error('Structured error result is unsupported');
  if (!isError && schema) {
    if (settings.mode === 'rules-only') checkIdentifier('structuredContent');
  }
  const mapped = mapToolResultFields(message.result, isError ? undefined : schema, mapText);
  message.result.content = mapped.content;
  if (mapped.structuredContent !== undefined) message.result.structuredContent = mapped.structuredContent;
  return response.parse(message);
}

/** Opt-in contextual path. Complete supported fields only; any failure blocks the response. */
export async function inspectWithOllama(value: unknown, method: unknown, settings: Settings,
  catalog: Map<string, OutputSchema | undefined>, schema?: OutputSchema,
  runtime: { transport?: OllamaTransport; signal?: AbortSignal; deadlineAt?: number; beforeField?: () => Promise<void> } = {}): Promise<unknown> {
  if (settings.mode !== 'rules+ollama' || !settings.ollama) throw new Error('Ollama mode is not configured');
  const rulesSettings: Settings = { ...settings, mode: 'rules-only', ollama: null };
  const deterministic = inspect(structuredClone(value), method, rulesSettings, catalog, schema);
  if (method !== 'tools/call') return deterministic;
  const deterministicMessage = response.parse(deterministic);
  const effectiveSchema = deterministicMessage.result.isError === true ? undefined : schema;
  const fields = collectToolResultFields(deterministicMessage.result, effectiveSchema);
  if (fields.length > 64 || fields.reduce((sum, field) => sum + Buffer.byteLength(field.text, 'utf8'), 0) > 262144) throw new Error('Ollama response exceeds bound');
  for (const field of fields) {
    if (field.text.length === 0 || field.text.length > 65536 || Buffer.byteLength(field.text, 'utf8') > 65536) throw new Error('Unsupported Ollama field');
  }
  const ingressDeadline = runtime.deadlineAt ?? performance.now() + settings.limits.responseDeadlineMs;
  const responseRemaining = ingressDeadline - performance.now();
  if (responseRemaining <= 0) throw new Error('Ollama response deadline expired');
  const readiness = await checkOllamaReadiness({ model: settings.ollama.model, expectedDigest: settings.ollama.digest,
    localOnlyAssurance: settings.ollama.localOnlyAssurance, allowedModel: settings.ollama.model,
    timeoutMs: Math.max(1, Math.floor(Math.min(responseRemaining, 5000))), maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536,
    transport: runtime.transport, signal: runtime.signal });
  if (!readiness.ok) throw new Error('Ollama readiness refused');
  if (runtime.signal?.aborted || performance.now() >= ingressDeadline) throw new Error('Ollama response deadline expired');
  const replacements = new Map<string, string>();
  for (const field of fields) {
    await runtime.beforeField?.();
    const remaining = ingressDeadline - performance.now();
    if (remaining <= 0) throw new Error('Ollama response deadline expired');
    const result = await orchestrateOllamaField(settings.ollama.model, field, {
      allowedModel: settings.ollama.model, timeoutMs: Math.max(1, Math.floor(Math.min(remaining, 10000))),
      maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536,
      transport: runtime.transport, signal: runtime.signal,
    });
    if (runtime.signal?.aborted || performance.now() >= ingressDeadline) throw new Error('Ollama response deadline expired');
    const safe = result.get(field.path);
    if (safe === undefined) throw new Error('Ollama field was not verified');
    replacements.set(field.path, safe);
  }
  if (runtime.signal?.aborted || performance.now() >= ingressDeadline) throw new Error('Ollama response deadline expired');
  const parsed = deterministicMessage;
  const finalResult = mapToolResultFields(parsed.result, effectiveSchema, (text, path) => {
    const replacement = replacements.get(path);
    if (replacement === undefined) throw new Error('Ollama field was not verified');
    return replacement;
  });
  const finalMessage = response.parse({ ...parsed, result: finalResult });
  collectToolResultFields(finalMessage.result, effectiveSchema);
  return finalMessage;
}
