#!/usr/bin/env node

// Capability preflight only. Never starts a worker or runs an unconfined fallback.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { platform, arch } from 'node:os';

const timeout = 3000;
const maxBuffer = 1024;
const env = { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' };

function available(executable) {
  for (const directory of ['/usr/bin', '/bin']) {
    try {
      accessSync(`${directory}/${executable}`, constants.X_OK);
      return `${directory}/${executable}`;
    } catch {
      // Continue through this fixed, bounded search list.
    }
  }
  return undefined;
}

function run(executable, args) {
  try {
    const result = spawnSync(executable, args, {
      env,
      stdio: 'ignore',
      timeout,
      maxBuffer,
      shell: false,
    });
    return result.status === 0 && !result.error;
  } catch {
    return false;
  }
}

function report(name, ok) {
  process.stdout.write(`${name}: ${ok ? 'AVAILABLE' : 'UNAVAILABLE'}\n`);
}

const linuxX64 = platform() === 'linux' && arch() === 'x64';
report('host_linux_x64', linuxX64);

const unshare = available('unshare');
report(
  'user_net_mount_pid_namespaces',
  linuxX64 && unshare !== undefined && run(unshare, [
    '--user', '--map-root-user', '--net', '--mount', '--pid', '--fork',
    '--mount-proc', '/usr/bin/true',
  ]),
);

const bwrap = available('bwrap');
report(
  'bubblewrap_readonly_root_private_scratch_namespaces',
  linuxX64 && bwrap !== undefined && run(bwrap, [
    '--unshare-user', '--unshare-net', '--unshare-pid', '--unshare-uts',
    '--unshare-ipc', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/tmp', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    '--', '/usr/bin/true',
  ]),
);

let seccomp = false;
try {
  seccomp = readFileSync('/proc/sys/kernel/seccomp/actions_avail', 'utf8')
    .trim().split(/\s+/).includes('kill_process');
} catch {
  // A missing or unreadable kernel interface is an unavailable capability.
}
report('seccomp_kernel_interface', linuxX64 && seccomp);

let cgroupMemory = false;
try {
  const controllers = readFileSync('/sys/fs/cgroup/cgroup.controllers', 'utf8')
    .trim().split(/\s+/);
  cgroupMemory = controllers.includes('memory');
} catch {
  // A missing or unreadable controller list is an unavailable capability.
}
report('cgroup_v2_memory_controller', linuxX64 && cgroupMemory);

process.stdout.write('worker_launcher_and_required_controls: NOT_VERIFIED\n');
process.stdout.write('result: BLOCKED (preflight never authorizes worker startup)\n');
process.exitCode = 1;
