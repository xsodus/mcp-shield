// Fixed repository-owned probe. It has no network, model, or worker behavior.
import { constants as fsConstants, closeSync, openSync, readFileSync, readlinkSync, statfsSync, unlinkSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterReadOnlyRootCheck } from './confinement-probe-guards.mjs';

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
  const rootMountInfo = readFileSync('/proc/self/mountinfo', 'utf8');
  const writeProbe = afterReadOnlyRootCheck(rootMountInfo, () => {
    const rootProbe = `/mcp-shield-preflight-${randomBytes(8).toString('hex')}`;
    let rootWritable = false;
    let rootCleanupSucceeded = true;
    try {
      const descriptor = openSync(rootProbe, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      rootWritable = true;
      closeSync(descriptor);
    } catch (error) {
      if (error?.code !== 'EROFS') return false;
    } finally {
      if (rootWritable) {
        try { unlinkSync(rootProbe); } catch { rootCleanupSucceeded = false; }
      }
    }
    if (!rootCleanupSucceeded || rootWritable) return false;
    return true;
  });
  if (!writeProbe.checked || !writeProbe.result || Number(statfsSync('/tmp').type) !== 0x01021994) return false;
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
  return process.env.PWD === '/' && Object.keys(process.env).sort().join(',') === [
    'LANG', 'LC_ALL', 'MCP_PREFLIGHT_MNT_NS', 'MCP_PREFLIGHT_NET_NS',
    'MCP_PREFLIGHT_PID_NS', 'MCP_PREFLIGHT_UID', 'MCP_PREFLIGHT_USER_NS', 'PATH', 'PWD',
  ].sort().join(',');
}

const mode = process.argv[2];
if (mode === 'lifetime-parent') {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'lifetime-hold'], {
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore'],
    shell: false,
  });
  child.on('error', () => process.exit(2));
  let helperReadyBuffer = '';
  child.stdout.on('data', chunk => {
    helperReadyBuffer = `${helperReadyBuffer}${chunk.toString('utf8')}`.slice(-'MCP_SHIELD_HELPER_READY\n'.length);
    if (helperReadyBuffer === 'MCP_SHIELD_HELPER_READY\n') {
      process.stdout.write('MCP_SHIELD_HELPER_READY\n');
    }
  });
  setInterval(() => {}, 1000);
} else if (mode === 'lifetime-hold') {
  process.stdout.write('MCP_SHIELD_HELPER_READY\n');
  setInterval(() => {}, 1000);
} else {
  const passed = mode === 'namespaces' ? namespaceCheck()
    : mode === 'bubblewrap' ? bubblewrapCheck()
      : false;
  process.exitCode = passed ? 0 : 1;
}
