import { z } from 'zod';
import { scanKnown } from '../scanner/known.js';
import { detect } from './detector.js';
import type { Settings } from '../storage/state.js';

const textBlock = z.strictObject({ type: z.literal('text'), text: z.string() });
const envelope = z.strictObject({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number().int().safe()]),
});
const response = envelope.extend({
  result: z.strictObject({ content: z.array(textBlock).min(1), isError: z.boolean().optional() }),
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
    inputSchema: z.strictObject({ type: z.literal('object'), properties: empty.optional() }),
  })) }),
});

function splitsSurrogate(text: string, offset: number): boolean {
  return /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(offset));
}

function sanitize(text: string): string {
  const matches = [...scanKnown(text), ...findings.parse(detect(text))];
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
  if (scanKnown(safe).length || findings.parse(detect(safe)).length) throw new Error('Residual finding');
  return safe;
}

function checkIdentifier(text: string): void {
  if (scanKnown(text).length || findings.parse(detect(text)).length) throw new Error('Unsafe protocol identifier');
}

export function inspect(value: unknown, method: unknown, settings: Settings): unknown {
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
      for (const tool of message.result.tools) {
        checkIdentifier(tool.name);
        if (tool.description !== undefined) tool.description = sanitize(tool.description);
      }
    }
    return list.parse(message);
  }
  if (method !== 'tools/call') throw new Error('Unsupported method');
  const message = response.parse(value);
  if (settings.mode === 'original') return message;
  for (const block of message.result.content) block.text = sanitize(block.text);
  return response.parse(message);
}
