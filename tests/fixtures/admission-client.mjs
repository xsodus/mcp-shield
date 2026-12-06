import { createInterface } from 'node:readline';
import { requestPrivateWorker } from '../../dist/inference/ipc.js';

let endpoint;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  if (!endpoint) {
    try {
      endpoint = JSON.parse(line);
      process.stdout.write('READY\n');
    } catch { process.exitCode = 1; }
    return;
  }
  let command;
  try { command = JSON.parse(line); } catch { process.exitCode = 1; return; }
  void requestPrivateWorker(endpoint, {
    version: 1, id: command.id, operation: 'infer', chunkId: command.chunkId, prompt: 'synthetic fixture only',
  }, { timeoutMs: 5_000 }).then(
    result => process.stdout.write(`${JSON.stringify({ tag: command.tag, result })}\n`),
    () => process.stdout.write(`${JSON.stringify({ tag: command.tag, error: 'failed safely' })}\n`),
  );
});
