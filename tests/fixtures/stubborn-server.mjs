import { readFileSync, renameSync, writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
setTimeout(() => process.exit(0), 6_000);
let startTime = 'unavailable';
try {
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  const candidate = fields[19];
  if (/^\d+$/.test(candidate ?? '')) startTime = candidate;
} catch { /* /proc identity is optional on non-Linux runners. */ }
const marker = process.argv[2];
const temporaryMarker = `${marker}.${process.pid}.tmp`;
writeFileSync(temporaryMarker, `${process.pid}\n${startTime}`, { flag: 'wx', mode: 0o600 });
renameSync(temporaryMarker, marker);
setInterval(() => {}, 1000);
