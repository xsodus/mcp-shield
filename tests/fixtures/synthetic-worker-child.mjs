import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';

const mode = process.argv[2];
if (!['ready-hold', 'stubborn-hold', 'exit-early', 'bad-credential', 'no-ready'].includes(mode)) process.exit(2);
if (mode === 'exit-early') process.exit(17);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  if (!input.includes('\n')) return;
  process.stdin.pause();
  try {
    const credential = JSON.parse(input.slice(0, input.indexOf('\n')));
    if (typeof credential.token !== 'string' || typeof credential.socketPath !== 'string') process.exit(3);
    const id = randomUUID();
    const token = mode === 'bad-credential' ? '0'.repeat(64) : credential.token;
    const socket = createConnection(credential.socketPath);
    let response = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify({ version: 1, token, request: { version: 1, id, operation: 'health' } })}\n`));
    socket.on('data', part => { response += part; if (response.includes('\n')) {
      try {
        const parsed = JSON.parse(response.slice(0, response.indexOf('\n')));
        if (parsed.id !== id || parsed.ok !== true || parsed.status !== 'ready') process.exit(4);
        const hold = setInterval(() => {}, 60_000);
        if (mode === 'ready-hold') process.once('SIGTERM', () => { clearInterval(hold); process.exit(0); });
        if (mode === 'stubborn-hold') process.on('SIGTERM', () => {});
        process.stdout.write(mode === 'no-ready' ? 'NOT_READY\n' : 'READY\n');
      } catch { process.exit(5); }
      socket.end();
    } });
    socket.on('error', () => process.exit(6));
  } catch { process.exit(7); }
});
