import { readFileSync, writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
let startTime = 'unavailable';
try {
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  const candidate = fields[19];
  if (/^\d+$/.test(candidate ?? '')) startTime = candidate;
} catch { /* /proc identity is optional on non-Linux runners. */ }
writeFileSync(process.argv[2], `${process.pid}\n${startTime}`);
setInterval(() => {}, 1000);
