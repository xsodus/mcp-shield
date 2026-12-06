// Fixed repository-owned probe. It has no network, model, or worker behavior.
import { constants as fsConstants, closeSync, openSync, readFileSync, readlinkSync, statfsSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const namespaceNames = ['user', 'net', 'mnt', 'pid'];

function namespaceCheck() {
  if (process.getuid() !== 0) return false;
  for (const name of namespaceNames) {
    const expected = process.env[`MCP_PREFLIGHT_${name.toUpperCase()}_NS`];
    if (expected === undefined || process.platform !== 'linux') return false;
    if (readlinkSync(`/proc/self/ns/${name}`) === expected) return false;
  }
  const mapping = readFileSync('/proc/self/uid_map', 'utf8').trim().split(/\s+/);
  return mapping.length === 3 && mapping[0] === '0'
    && mapping[1] === process.env.MCP_PREFLIGHT_UID && mapping[2] === '1';
}

function bubblewrapCheck() {
  if (!namespaceCheck()) return false;
  const rootProbe = `/mcp-shield-preflight-${randomBytes(8).toString('hex')}`;
  let rootWritable = false;
  let rootCleanupSucceeded = true;
  try {
    const descriptor = openSync(rootProbe, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    rootWritable = true;
    closeSync(descriptor);
  } catch (error) {
    if (error?.code !== 'EROFS' && error?.code !== 'EACCES') return false;
  } finally {
    if (rootWritable) {
      try { unlinkSync(rootProbe); } catch { rootCleanupSucceeded = false; }
    }
  }
  if (!rootCleanupSucceeded || rootWritable || Number(statfsSync('/tmp').type) !== 0x01021994) return false;
  const scratch = `/tmp/mcp-shield-preflight-${randomBytes(8).toString('hex')}`;
  let descriptor;
  let scratchCreated = false;
  let scratchCleanupSucceeded = true;
  try {
    descriptor = openSync(scratch, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    scratchCreated = true;
    writeSync(descriptor, 'synthetic');
  } catch {
    return false;
  } finally {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { scratchCleanupSucceeded = false; }
    }
    if (scratchCreated) {
      try { unlinkSync(scratch); } catch { scratchCleanupSucceeded = false; }
    }
  }
  if (!scratchCleanupSucceeded) return false;
  return Object.keys(process.env).sort().join(',') === [
    'LANG', 'LC_ALL', 'MCP_PREFLIGHT_MNT_NS', 'MCP_PREFLIGHT_NET_NS',
    'MCP_PREFLIGHT_PID_NS', 'MCP_PREFLIGHT_UID', 'MCP_PREFLIGHT_USER_NS', 'PATH',
  ].sort().join(',');
}

const mode = process.argv[2];
const passed = mode === 'namespaces' ? namespaceCheck()
  : mode === 'bubblewrap' ? bubblewrapCheck()
    : false;
process.exitCode = passed ? 0 : 1;
