import { compileSchema, type OutputSchema } from './output-schema.js';
import { mapToolResultFields } from '../chunking/source-map.js';
import { z } from 'zod';
import { scanKnown } from '../scanner/known.js';
import { detect } from './detector.js';
import type { Settings } from '../storage/state.js';

const textBlock = z.strictObject({ type: z.literal('text'), text: z.string() });
const envelope = z.strictObject({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number().int().safe()]),
});
const response = envelope.extend({
  result: z.strictObject({ content: z.array(textBlock).default([]), isError: z.boolean().optional(), structuredContent: z.unknown().optional() }),
});
const findings = z.array(z.strictObject({
  type: z.enum(['token', 'api-key', 'jwt']), text: z.string().min(1),
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
}));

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
  const matches = [...scanKnown(text), ...findings.parse(detect(text, path))];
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
  if (scanKnown(safe).length || findings.parse(detect(safe, path)).length) throw new Error('Residual finding');
  return safe;
}

function checkIdentifier(text: string): void {
  if (scanKnown(text).length || findings.parse(detect(text)).length) throw new Error('Unsafe protocol identifier');
}

export function inspect(value: unknown, method: unknown, settings: Settings,
  catalog: Map<string, OutputSchema | undefined>, schema?: OutputSchema): unknown {
  if (method === 'initialize') {
    const message = initialize.parse(value);
    if (settings.mode === 'secrets-only') {
      checkIdentifier(message.result.serverInfo.name);
      checkIdentifier(message.result.serverInfo.version);
    }
    return message;
  }
  if (method === 'tools/list') {
    const message = list.parse(value);
    if (settings.mode === 'secrets-only') {
      // Even an empty list must encounter the detector availability gate.
      checkIdentifier('tools/list');
    }
    for (const [index, tool] of message.result.tools.entries()) {
      if (catalog.has(tool.name)) throw new Error('Duplicate tool');
      if (settings.mode === 'secrets-only') {
        checkIdentifier(tool.name);
        if (tool.description !== undefined) tool.description = sanitize(tool.description, `/tools/${index}/description`);
      }
      const compiled = tool.outputSchema === undefined ? undefined : compileSchema(tool.outputSchema, key => {
        if (settings.mode === 'secrets-only') {
          checkIdentifier(key);
          if (/passw(?:or)?d|secret|token|credential|api[_-]?key|private[_-]?key/i.test(key)) throw new Error('Sensitive property');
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
    if (settings.mode === 'secrets-only') checkIdentifier('structuredContent');
  }
  const mapped = mapToolResultFields(message.result, isError ? undefined : schema, mapText);
  message.result.content = mapped.content;
  if (mapped.structuredContent !== undefined) message.result.structuredContent = mapped.structuredContent;
  return response.parse(message);
}
