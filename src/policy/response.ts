import { z } from 'zod';
import { detect } from './detector.js';
import type { Settings } from '../storage/state.js';

const textBlock = z.strictObject({ type: z.literal('text'), text: z.string() });
const response = z.strictObject({
  jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number().int().safe()]),
  result: z.strictObject({ content: z.array(textBlock).min(1), isError: z.boolean().optional() }),
});
const findings = z.array(z.strictObject({
  type: z.enum(['token', 'api-key', 'jwt']), text: z.string().min(1),
  start: z.number().int().nonnegative(), end: z.number().int().positive(),
}));

export function inspect(value: unknown, method: unknown, settings: Settings): unknown {
  if (method !== 'tools/call') throw new Error('Unsupported method');
  const message = response.parse(value);
  if (settings.mode === 'original') return message;
  for (const block of message.result.content) {
    const matches = findings.parse(detect(block.text));
    let end = block.text.length;
    const parts: string[] = [];
    for (const match of matches.sort((a, b) => b.start - a.start)) {
      if (match.end > end || block.text.slice(match.start, match.end) !== match.text) {
        throw new Error('Invalid finding');
      }
      parts.push(block.text.slice(match.end, end), '[REDACTED]');
      end = match.start;
    }
    parts.push(block.text.slice(0, end));
    block.text = parts.reverse().join('');
    if (findings.parse(detect(block.text)).length) throw new Error('Residual finding');
  }
  return response.parse(message);
}
