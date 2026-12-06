#!/usr/bin/env python3
# Synthetic Linux resource test; never starts an MCP Shield worker.
import json
from pathlib import Path
import subprocess
import sys
import uuid

CGROUP_ROOT = Path('/sys/fs/cgroup')
MEMORY = 64 * 1024 * 1024
TASKS = 32

def current_cgroup():
    for line in Path('/proc/self/cgroup').read_text().splitlines():
        if line.startswith('0::'):
            return CGROUP_ROOT / line[3:].lstrip('/')
    raise RuntimeError('cgroup v2 unavailable')

def events(path):
    return dict(line.split() for line in (path / 'memory.events').read_text().splitlines())

def inside_scope():
    group = current_cgroup()
    before = int(events(group)['oom_kill'])
    child = subprocess.run(
        [sys.executable, __file__, '--allocate'], capture_output=True, text=True, timeout=8, check=False
    )
    after = int(events(group)['oom_kill'])
    return {
        'group': str(group.relative_to(CGROUP_ROOT)),
        'memory_limit': int((group / 'memory.max').read_text()),
        'swap_limit': int((group / 'memory.swap.max').read_text()),
        'task_limit': int((group / 'pids.max').read_text()),
        'inherited': child.stdout.strip() == str(group.relative_to(CGROUP_ROOT)),
        'oom_kill': child.returncode == -9 and after > before,
    }

def manager(*args):
    return subprocess.run(['systemctl', '--user', *args], capture_output=True, text=True, timeout=5, check=False)

def main():
    if sys.platform != 'linux':
        raise RuntimeError('Linux systemd is required')
    unit = 'mcp-shield-resource-' + uuid.uuid4().hex
    try:
        result = subprocess.run([
            'systemd-run', '--user', '--scope', '--quiet', '--no-ask-password',
            '--unit', unit, '-p', 'MemoryMax=64M', '-p', 'MemorySwapMax=0',
            '-p', 'TasksMax=32', '-p', 'OOMPolicy=continue', sys.executable, __file__, '--inside',
        ], capture_output=True, text=True, timeout=10, check=False)
        if result.returncode != 0:
            raise RuntimeError('resource scope unavailable')
        output = json.loads(result.stdout)
        group = output.pop('group')
        invalid = subprocess.run([
            'systemd-run', '--user', '--scope', '--quiet', '--no-ask-password',
            '-p', 'MemoryMax=invalid', sys.executable, '-c', 'print("WORKER_STARTED")',
        ], capture_output=True, text=True, timeout=5, check=False)
        output['invalid_limit_rejected'] = invalid.returncode != 0 and 'WORKER_STARTED' not in invalid.stdout
    finally:
        manager('stop', unit + '.scope')
        manager('reset-failed', unit + '.scope')
    status = manager('is-active', unit + '.scope')
    output['cleaned_up'] = status.returncode != 0 and status.stdout.strip() in ('inactive', 'unknown', 'failed') and not (CGROUP_ROOT / group).exists()
    print(json.dumps(output))

if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--allocate']:
            print(current_cgroup().relative_to(CGROUP_ROOT), flush=True)
            data = bytearray(128 * 1024 * 1024)
        elif sys.argv[1:] == ['--inside']:
            print(json.dumps(inside_scope()))
        elif not sys.argv[1:]:
            main()
        else:
            raise RuntimeError('unsupported arguments')
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        print('resource probe failed safely', file=sys.stderr)
        sys.exit(1)
