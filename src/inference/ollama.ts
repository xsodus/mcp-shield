import { z } from 'zod';

export const OLLAMA_CHAT_URL = 'http://127.0.0.1:11434/api/chat';
const encoder = new TextEncoder();

const findingSchema = z.strictObject({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  type: z.enum(['token', 'api-key', 'jwt', 'password', 'private-key', 'credential']),
});
const resultSchema = z.strictObject({ findings: z.array(findingSchema).max(256) });
const chatResponseSchema = z.strictObject({
  model: z.string().optional(),
  created_at: z.string().optional(),
  message: z.strictObject({ role: z.literal('assistant'), content: z.string() }),
  done: z.literal(true),
  done_reason: z.string().optional(),
  total_duration: z.number().optional(), load_duration: z.number().optional(),
  prompt_eval_count: z.number().optional(), prompt_eval_duration: z.number().optional(),
  eval_count: z.number().optional(), eval_duration: z.number().optional(),
});

const outputFormat = {
  type: 'object', additionalProperties: false,
  properties: {
    findings: { type: 'array', maxItems: 256, items: {
      type: 'object', additionalProperties: false,
      properties: {
        start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 1 },
        type: { type: 'string', enum: ['token', 'api-key', 'jwt', 'password', 'private-key', 'credential'] },
      }, required: ['start', 'end', 'type'],
    } },
  }, required: ['findings'],
} as const;

export type OllamaFinding = z.infer<typeof findingSchema>;
export type OllamaTransport = (url: string, init: RequestInit) => Promise<{ status: number; body: Uint8Array }>;

export type OllamaOptions = {
  maxInputBytes?: number;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
  transport?: OllamaTransport;
};

const defaults = { maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536, timeoutMs: 5000 };

function rejectCloudModel(model: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9._-]+)?$/.test(model) ||
      /(?:^|[.:])cloud(?:$|[.:])/i.test(model) || /ollama\.com|^https?:\/\//i.test(model)) {
    throw new Error('Invalid local Ollama model selector');
  }
}

async function directTransport(url: string, init: RequestInit): Promise<{ status: number; body: Uint8Array }> {
  const response = await fetch(url, { ...init, redirect: 'error' });
  return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
}

export async function requestFindings(model: string, prompt: string, options: OllamaOptions = {}): Promise<OllamaFinding[]> {
  const limits = { ...defaults, ...options };
  rejectCloudModel(model);
  if (!Number.isSafeInteger(limits.maxInputBytes) || limits.maxInputBytes < 1 ||
      encoder.encode(prompt).byteLength > limits.maxInputBytes) throw new Error('Ollama input exceeds bound');
  const body = JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], format: outputFormat, stream: false });
  if (encoder.encode(body).byteLength > limits.maxRequestBytes) throw new Error('Ollama request exceeds bound');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
  try {
    const transport = options.transport ?? directTransport;
    const result = await transport(OLLAMA_CHAT_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: controller.signal,
    });
    if (result.status < 200 || result.status >= 300 || result.body.byteLength > limits.maxResponseBytes) throw new Error('Ollama response unavailable');
    const parsed = chatResponseSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.body)));
    const findings = resultSchema.parse(JSON.parse(parsed.message.content)).findings;
    for (const finding of findings) {
      if (finding.end > prompt.length || finding.start >= finding.end) throw new Error('Ollama finding is out of bounds');
    }
    return findings;
  } catch {
    throw new Error('Ollama request failed');
  } finally {
    clearTimeout(timer);
  }
}
