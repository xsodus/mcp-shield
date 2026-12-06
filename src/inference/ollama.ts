import { request as nodeRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { URL } from 'node:url';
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
  done_reason: z.literal('stop').optional(),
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
  /** Owner-selected model identity; never derive this from MCP content. */
  allowedModel?: string;
  maxInputBytes?: number;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
  transport?: OllamaTransport;
  requestFactory?: NodeRequestFactory;
};

type NodeRequestFactory = (options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;

const defaults = { maxInputBytes: 65536, maxRequestBytes: 131072, maxResponseBytes: 65536, timeoutMs: 5000 };
const hardCaps = { maxInputBytes: 1_048_576, maxRequestBytes: 2_097_152, maxResponseBytes: 2_097_152, timeoutMs: 120_000 };

function rejectCloudModel(model: string): void {
  if (model.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*(?::[A-Za-z0-9._-]+)?$/.test(model) ||
      /(?:^|[.:])cloud(?:$|[.:])/i.test(model) || /[-_.:]cloud$/i.test(model) || /ollama\.com|^https?:\/\//i.test(model)) {
    throw new Error('Invalid local Ollama model selector');
  }
}

function directTransportFactory(requestFactory: NodeRequestFactory = (options, callback) => nodeRequest(options, callback)): OllamaTransport {
  return (url, init) => new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.port !== '11434' || parsed.pathname !== '/api/chat') {
      reject(new Error('Invalid Ollama endpoint')); return;
    }
    const request = requestFactory({ hostname: '127.0.0.1', port: 11434, path: '/api/chat', method: 'POST', agent: false,
      headers: init.headers as Record<string, string> | undefined }, (response) => {
      if ((response.statusCode ?? 0) < 200 || (response.statusCode ?? 0) >= 300) { response.resume(); request.destroy(); reject(new Error('Ollama response unavailable')); return; }
      const encoding = response.headers['content-encoding'];
      if (encoding && encoding.toLowerCase() !== 'identity') { response.destroy(); request.destroy(); reject(new Error('Unsupported response encoding')); return; }
      const chunks: Buffer[] = []; let bytes = 0;
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.byteLength;
        if (bytes > hardCaps.maxResponseBytes) { response.destroy(); request.destroy(); reject(new Error('Response exceeds bound')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks, bytes) }));
      response.on('error', reject);
    });
    const signal = init.signal;
    const abort = () => { request.destroy(new Error('aborted')); };
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    request.on('error', reject);
    request.end(init.body as string);
  });
}

export async function requestFindings(model: string, prompt: string, options: OllamaOptions = {}): Promise<OllamaFinding[]> {
  const limits = { ...defaults, ...options };
  if (options.allowedModel !== model) throw new Error('Unauthorized local Ollama model selector');
  for (const key of ['maxInputBytes', 'maxRequestBytes', 'maxResponseBytes', 'timeoutMs'] as const) {
    const value = limits[key]; const cap = hardCaps[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > cap) throw new Error(`Invalid Ollama ${key} bound`);
  }
  rejectCloudModel(model);
  if (!Number.isSafeInteger(limits.maxInputBytes) || limits.maxInputBytes < 1 ||
      Buffer.byteLength(prompt, 'utf8') > limits.maxInputBytes) throw new Error('Ollama input exceeds bound');
  const body = JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], format: outputFormat, stream: false });
  if (encoder.encode(body).byteLength > limits.maxRequestBytes) throw new Error('Ollama request exceeds bound');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
  let deadlineTimer: NodeJS.Timeout;
  const deadline = new Promise<never>((_, reject) => { deadlineTimer = setTimeout(() => reject(new Error('deadline')), limits.timeoutMs); });
  try {
    const operation = (options.transport ?? directTransportFactory(options.requestFactory))(OLLAMA_CHAT_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: controller.signal,
    });
    operation.catch(() => undefined);
    const result = await Promise.race([operation, deadline]);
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
    clearTimeout(deadlineTimer!);
  }
}
