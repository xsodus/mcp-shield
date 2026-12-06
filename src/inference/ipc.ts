import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, createConnection, type Server, type Socket } from 'node:net';
import { z } from 'zod';

export const MAX_REQUEST_FRAME_BYTES = 1_048_576;
export const MAX_RESPONSE_FRAME_BYTES = 65_536;
const MAX_IPC_TIMEOUT_MS = 60_000;
const IPC_FAILURE = 'Worker IPC request failed safely.';
const MAX_SERVER_CONNECTIONS = 32;
const MAX_INTAKE_MS = 5_000;

const idSchema = z.string().uuid();
const inferenceRequestSchema = z.object({
  version: z.literal(1),
  id: idSchema,
  operation: z.literal('infer'),
  chunkId: z.string().min(1).max(128),
  prompt: z.string().min(1).max(MAX_REQUEST_FRAME_BYTES),
}).strict();
const healthRequestSchema = z.object({ version: z.literal(1), id: idSchema, operation: z.literal('health') }).strict();
const shutdownRequestSchema = z.object({ version: z.literal(1), id: idSchema, operation: z.literal('shutdown') }).strict();
export const WorkerRequestSchema = z.discriminatedUnion('operation', [
  inferenceRequestSchema,
  healthRequestSchema,
  shutdownRequestSchema,
]);
export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;
export type WorkerOperation = WorkerRequest['operation'];

const successResponseSchema = z.discriminatedUnion('operation', [
  z.object({ version: z.literal(1), id: idSchema, ok: z.literal(true), operation: z.literal('infer'), output: z.string().max(MAX_RESPONSE_FRAME_BYTES) }).strict(),
  z.object({ version: z.literal(1), id: idSchema, ok: z.literal(true), operation: z.literal('health'), status: z.literal('ready') }).strict(),
  z.object({ version: z.literal(1), id: idSchema, ok: z.literal(true), operation: z.literal('shutdown'), status: z.literal('stopping') }).strict(),
]);
const errorResponseSchema = z.object({
  version: z.literal(1),
  id: idSchema,
  ok: z.literal(false),
  error: z.enum(['invalid_request', 'unauthorized', 'overloaded', 'deadline', 'cancelled', 'worker_failure']),
}).strict();
export const WorkerResponseSchema = z.union([successResponseSchema, errorResponseSchema]);
export type WorkerResponse = z.infer<typeof WorkerResponseSchema>;

const authenticatedFrameSchema = z.object({
  version: z.literal(1),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  request: z.unknown(),
}).strict();

export interface PrivateWorkerEndpoint {
  readonly directory: string;
  readonly socketPath: string;
  /** Ephemeral process-memory credential. Never persist or log it. */
  readonly token: string;
  close(): Promise<void>;
}

function encodeJsonFrame(value: unknown, limit: number): Buffer {
  const json = JSON.stringify(value);
  const frame = Buffer.from(`${json}\n`, 'utf8');
  if (frame.byteLength > limit) throw new Error(IPC_FAILURE);
  return frame;
}

function decodeJsonFrame<T>(frame: Buffer, limit: number, schema: z.ZodType<T>): T {
  if (frame.byteLength === 0 || frame.byteLength > limit || frame[frame.byteLength - 1] !== 0x0a) throw new Error(IPC_FAILURE);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(frame.subarray(0, -1));
  if (text.includes('\n') || text.length === 0) throw new Error(IPC_FAILURE);
  const parsed: unknown = JSON.parse(text);
  const result = schema.safeParse(parsed);
  if (!result.success) throw new Error(IPC_FAILURE);
  return result.data;
}

function encodeAuthenticatedRequest(token: string, request: WorkerRequest): Buffer {
  const checked = WorkerRequestSchema.safeParse(request);
  if (!checked.success) throw new Error(IPC_FAILURE);
  return encodeJsonFrame({ version: 1, token, request: checked.data }, MAX_REQUEST_FRAME_BYTES);
}

function decodeAuthenticatedRequest(frame: Buffer, expectedToken: string): WorkerRequest {
  const envelope = decodeJsonFrame(frame, MAX_REQUEST_FRAME_BYTES, authenticatedFrameSchema);
  const suppliedToken = Buffer.from(envelope.token, 'hex');
  const trustedToken = Buffer.from(expectedToken, 'hex');
  if (suppliedToken.byteLength !== trustedToken.byteLength || !timingSafeEqual(suppliedToken, trustedToken)) throw new Error(IPC_FAILURE);
  const parsed = WorkerRequestSchema.safeParse(envelope.request);
  if (!parsed.success) throw new Error(IPC_FAILURE);
  return parsed.data;
}

function encodeResponse(response: WorkerResponse): Buffer {
  const checked = WorkerResponseSchema.safeParse(response);
  if (!checked.success) throw new Error(IPC_FAILURE);
  return encodeJsonFrame(checked.data, MAX_RESPONSE_FRAME_BYTES);
}

function decodeResponse(frame: Buffer, expectedId: string, expectedOperation: WorkerOperation): WorkerResponse {
  const response = decodeJsonFrame(frame, MAX_RESPONSE_FRAME_BYTES, WorkerResponseSchema);
  if (response.id !== expectedId || (response.ok && response.operation !== expectedOperation)) throw new Error(IPC_FAILURE);
  return response;
}

async function checkPrivateEndpoint(directory: string, socketPath: string): Promise<void> {
  const [directoryStat, socketStat] = await Promise.all([lstat(directory), lstat(socketPath)]);
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  const privateDirectory = directoryStat.isDirectory() && !directoryStat.isSymbolicLink() && (directoryStat.mode & 0o077) === 0;
  const privateSocket = socketStat.isSocket() && (socketStat.mode & 0o077) === 0;
  const ownedByCurrentUser = currentUid === undefined || (directoryStat.uid === currentUid && socketStat.uid === currentUid);
  if (!privateDirectory || !privateSocket || !ownedByCurrentUser) throw new Error(IPC_FAILURE);
}

function genericError(id: string, error: 'invalid_request' | 'unauthorized' | 'overloaded' | 'deadline' | 'cancelled' | 'worker_failure'): WorkerResponse {
  return { version: 1, id, ok: false, error };
}

export async function listenPrivateWorkerEndpoint(
  handler: (request: WorkerRequest) => Promise<WorkerResponse>,
  options: { allowedOperations?: readonly WorkerOperation[] } = {},
): Promise<PrivateWorkerEndpoint> {
  let directory: string | undefined;
  let socketPath: string | undefined;
  const token = randomBytes(32).toString('hex');
  let closed = false;
  const sockets = new Set<Socket>();
  let active = 0;
  let server: Server | undefined;
  const allowedOperations = new Set<WorkerOperation>(options.allowedOperations ?? ['infer', 'health']);

  try {
    directory = await mkdtemp(join(tmpdir(), 'mcp-shield-ipc-'));
    socketPath = join(directory, 'worker.sock');
    await chmod(directory, 0o700);
    const createdServer = createServer((socket: Socket) => {
      if (closed || sockets.size >= MAX_SERVER_CONNECTIONS) { socket.destroy(); return; }
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      const intakeTimer = setTimeout(() => socket.destroy(), MAX_INTAKE_MS);
      socket.once('close', () => clearTimeout(intakeTimer));
      const frameParts: Buffer[] = [];
      let frameBytes = 0;
      let hasTerminator = false;
      let handled = false;
      socket.on('data', chunk => {
        if (handled) {
          socket.destroy();
          return;
        }
        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        frameBytes += part.byteLength;
        if (frameBytes > MAX_REQUEST_FRAME_BYTES) {
          handled = true;
          socket.destroy();
          return;
        }
        frameParts.push(part);
        if (part.includes(0x0a)) hasTerminator = true;
        if (!hasTerminator) return;
        clearTimeout(intakeTimer);
        handled = true;
        const frame = Buffer.concat(frameParts, frameBytes);
        void (async () => {
          let request: WorkerRequest;
          try {
            request = decodeAuthenticatedRequest(frame, token);
          } catch {
            socket.destroy();
            return;
          }
          let response: WorkerResponse;
          try {
            if (!allowedOperations.has(request.operation)) {
              response = genericError(request.id, 'unauthorized');
            } else {
              if (active >= MAX_SERVER_CONNECTIONS) response = genericError(request.id, 'overloaded');
              else { active += 1; try { response = await handler(request); } finally { active -= 1; } }
            }
            const checked = WorkerResponseSchema.safeParse(response);
            const operationMismatch = checked.success && checked.data.ok && checked.data.operation !== request.operation;
            if (!checked.success || checked.data.id !== request.id || operationMismatch) {
              response = genericError(request.id, 'worker_failure');
            } else response = checked.data;
          } catch {
            response = genericError(request.id, 'worker_failure');
          }
          try { socket.end(encodeResponse(response)); }
          catch { socket.destroy(); }
        })();
      });
      socket.on('error', () => socket.destroy());
    });
    server = createdServer;

    await new Promise<void>((resolve, reject) => {
      createdServer.once('error', reject);
      createdServer.listen(socketPath, () => {
        createdServer.removeListener('error', reject);
        resolve();
      });
    });
    await chmod(socketPath, 0o600);
    await checkPrivateEndpoint(directory, socketPath);
  } catch {
    await new Promise<void>(resolve => { if (server?.listening) server.close(() => resolve()); else resolve(); }).catch(() => undefined);
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw new Error(IPC_FAILURE);
  }

  if (!server || !directory || !socketPath) throw new Error(IPC_FAILURE);
  const ownedServer = server;
  const ownedDirectory = directory;
  const ownedSocketPath = socketPath;
  let closePromise: Promise<void> | undefined;
  return {
    directory: ownedDirectory,
    socketPath: ownedSocketPath,
    token,
    close() {
      if (closePromise) return closePromise;
      closed = true;
      closePromise = (async () => {
        for (const socket of sockets) socket.destroy();
        try {
          await new Promise<void>((resolve, reject) => {
            try { ownedServer.close(error => error ? reject(error) : resolve()); }
            catch { reject(new Error(IPC_FAILURE)); }
          });
          await rm(ownedDirectory, { recursive: true, force: true });
        } catch { throw new Error(IPC_FAILURE); }
      })();
      return closePromise;
    },
  };
}

export async function requestPrivateWorker(
  endpoint: Pick<PrivateWorkerEndpoint, 'directory' | 'socketPath' | 'token'>,
  request: WorkerRequest,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<WorkerResponse> {
  const started = process.hrtime.bigint();
  const timeoutMs = options.timeoutMs ?? MAX_IPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_IPC_TIMEOUT_MS || options.signal?.aborted) throw new Error(IPC_FAILURE);
  const deadline = started + BigInt(timeoutMs) * 1_000_000n;
  const remaining = () => Number(deadline - process.hrtime.bigint()) / 1_000_000;
  const requestSnapshot = WorkerRequestSchema.safeParse(request);
  if (!requestSnapshot.success) throw new Error(IPC_FAILURE);
  const validatedRequest = requestSnapshot.data;
  const endpointSnapshot = { directory: endpoint.directory, socketPath: endpoint.socketPath, token: endpoint.token };
  let frame: Buffer;
  try {
    if (remaining() <= 0) throw new Error(IPC_FAILURE);
    let setupTimer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        checkPrivateEndpoint(endpointSnapshot.directory, endpointSnapshot.socketPath),
        new Promise<never>((_, reject) => { setupTimer = setTimeout(() => reject(new Error(IPC_FAILURE)), Math.max(1, remaining())); }),
      ]);
    } finally { if (setupTimer) clearTimeout(setupTimer); }
    if (remaining() <= 0) throw new Error(IPC_FAILURE);
    if (options.signal?.aborted) throw new Error(IPC_FAILURE);
    frame = encodeAuthenticatedRequest(endpointSnapshot.token, validatedRequest);
  } catch {
    throw new Error(IPC_FAILURE);
  }
  if (remaining() <= 0) throw new Error(IPC_FAILURE);
  return new Promise<WorkerResponse>((resolve, reject) => {
    const socket = createConnection(endpointSnapshot.socketPath);
    const responseParts: Buffer[] = [];
    let receivedBytes = 0;
    let settled = false;
    const finish = (error?: Error, response?: WorkerResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      if (error) reject(new Error(IPC_FAILURE));
      else if (response) resolve(response);
      else reject(new Error(IPC_FAILURE));
    };
    const onAbort = () => finish(new Error(IPC_FAILURE));
    const timer = setTimeout(() => finish(new Error(IPC_FAILURE)), Math.max(1, remaining()));
    options.signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () => {
      try { if (remaining() <= 0) { finish(new Error(IPC_FAILURE)); return; } socket.write(frame); }
      catch { finish(new Error(IPC_FAILURE)); }
    });
    socket.on('data', chunk => {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      receivedBytes += part.byteLength;
      if (receivedBytes > MAX_RESPONSE_FRAME_BYTES) {
        finish(new Error(IPC_FAILURE));
        return;
      }
      responseParts.push(part);
    });
    socket.once('error', () => finish(new Error(IPC_FAILURE)));
    socket.once('end', () => {
      if (settled) return;
      try {
        const response = decodeResponse(Buffer.concat(responseParts, receivedBytes), validatedRequest.id, validatedRequest.operation);
        if (remaining() <= 0) { finish(new Error(IPC_FAILURE)); return; }
        finish(undefined, response);
      }
      catch { finish(new Error(IPC_FAILURE)); }
    });
    socket.once('close', () => { if (!settled) finish(new Error(IPC_FAILURE)); });
  });
}
