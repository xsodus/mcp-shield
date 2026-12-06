#!/usr/bin/env node

// Capability preflight only. It never starts the MCP Shield worker or has an
// unconfined fallback. Child processes execute only the repository-owned toy.
import { accessSync, constants, readFileSync, readlinkSync, statSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runBounded } from './confinement-process.mjs';

const env = { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' };
const toy = fileURLToPath(new URL('./worker-confinement-toy.mjs', import.meta.url));
const currentIds = process.getuid?.() === undefined || process.geteuid?.() === undefined
  || process.getgid?.() === undefined || process.getegid?.() === undefined
  ? undefined
  : {
    uid: process.getuid(),
    euid: process.geteuid(),
    gid: process.getgid(),
    egid: process.getegid(),
  };
const linuxX64 = platform() === 'linux' && arch() === 'x64';

function report(name, value) {
  process.stdout.write(`${name}: ${value}\n`);
}

function findExecutable(name) {
  for (const directory of ['/usr/bin', '/bin']) {
    try {
      const path = `${directory}/${name}`;
      accessSync(path, constants.X_OK);
      const mode = statSync(path).mode;
      if ((mode & 0o6000) !== 0) return undefined;
      return path;
    } catch {
      // Continue through this fixed search list without exposing host paths.
    }
  }
  return undefined;
}

function safeToProbe() {
  if (!linuxX64 || currentIds === undefined || currentIds.uid === 0
    || currentIds.uid !== currentIds.euid || currentIds.gid !== currentIds.egid) return false;
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const noNewPrivileges = status.match(/^NoNewPrivs:\s+(\d+)$/m)?.[1];
    const capPrm = status.match(/^CapPrm:\s+([0-9a-f]+)$/m)?.[1];
    const capEff = status.match(/^CapEff:\s+([0-9a-f]+)$/m)?.[1];
    const capAmb = status.match(/^CapAmb:\s+([0-9a-f]+)$/m)?.[1];
    if (noNewPrivileges !== '1' || capPrm === undefined || capEff === undefined || capAmb === undefined
      || BigInt(`0x${capPrm}`) !== 0n || BigInt(`0x${capEff}`) !== 0n
      || BigInt(`0x${capAmb}`) !== 0n) return false;
    const interpreterMode = statSync(process.execPath).mode;
    return (interpreterMode & 0o6000) === 0;
  } catch {
    return false;
  }
}

function namespaceEnvironment() {
  try {
    return {
      ...env,
      MCP_PREFLIGHT_UID: String(currentIds.uid),
      MCP_PREFLIGHT_USER_NS: readlinkSync('/proc/self/ns/user'),
      MCP_PREFLIGHT_NET_NS: readlinkSync('/proc/self/ns/net'),
      MCP_PREFLIGHT_MNT_NS: readlinkSync('/proc/self/ns/mnt'),
      MCP_PREFLIGHT_PID_NS: readlinkSync('/proc/self/ns/pid'),
    };
  } catch {
    return undefined;
  }
}

report('host_linux_x64', linuxX64 ? 'AVAILABLE' : 'UNAVAILABLE');
const safe = safeToProbe();
report('no_new_privs_unprivileged_context', safe ? 'AVAILABLE' : 'UNAVAILABLE');
const childEnv = safe ? namespaceEnvironment() : undefined;
const interpreter = process.execPath;
const lifetime = safe
  ? await runBounded(interpreter, [toy, 'lifetime-parent'], childEnv, 500, 'MCP_SHIELD_HELPER_READY\n')
  : { timedOut: false, childrenStopped: false };
const lifetimePassed = lifetime.timedOut && lifetime.readySeen && lifetime.childrenStopped;
report('probe_lifetime_binding', lifetimePassed ? 'PASS' : 'UNAVAILABLE');
const canRunNamespaceProbes = safe && childEnv !== undefined
  && lifetimePassed;
const userNs = findExecutable('unshare');
report(
  'namespace_behavior_probe',
  canRunNamespaceProbes && (await runBounded(userNs, [
    '--user', '--map-root-user', '--net', '--mount', '--pid', '--fork',
    '--mount-proc', '--', interpreter, toy, 'namespaces',
  ], childEnv)).ok && lifetimePassed ? 'PASS' : 'UNAVAILABLE',
);

const bubblewrap = findExecutable('bwrap');
report(
  'bubblewrap_behavior_probe',
  canRunNamespaceProbes && (await runBounded(bubblewrap, [
    '--unshare-user', '--uid', '0', '--gid', '0', '--chdir', '/',
    '--unshare-net', '--unshare-pid', '--unshare-uts',
    '--unshare-ipc', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/tmp', '--die-with-parent', '--cap-drop', 'ALL',
    '--', interpreter, toy, 'bubblewrap',
  ], childEnv)).ok && lifetimePassed ? 'PASS' : 'UNAVAILABLE',
);

let seccompPresent = false;
try {
  seccompPresent = readFileSync('/proc/sys/kernel/seccomp/actions_avail', 'utf8')
    .trim().split(/\s+/).includes('kill_process');
} catch {
  // Missing or unreadable interfaces are reported as unavailable.
}
report('seccomp_kernel_interface_present', linuxX64 && seccompPresent ? 'PRESENT' : 'ABSENT');

let cgroupMemoryPresent = false;
try {
  cgroupMemoryPresent = readFileSync('/sys/fs/cgroup/cgroup.controllers', 'utf8')
    .trim().split(/\s+/).includes('memory');
} catch {
  // Missing or unreadable interfaces are reported as unavailable.
}
report('cgroup_v2_memory_controller_present', linuxX64 && cgroupMemoryPresent ? 'PRESENT' : 'ABSENT');

report('worker_launcher_and_required_controls', 'NOT_VERIFIED');
report('result', 'BLOCKED (preflight never authorizes worker startup)');
process.exitCode = 1;
