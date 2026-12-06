# Linux worker confinement preflight

## Quick start

Run this from a clean clone in WSL2 or a disposable Linux x64 VM, as a normal
unprivileged user. The repository requires Node.js 24 (`.nvmrc` is `24` and
`package.json` declares `>=24 <25`). Install Node.js 24 with npm; the repository
does not specify a separate npm version requirement. Do not use `sudo` or
change host security settings to make a probe pass.

```sh
git clone https://github.com/xsodus/mcp-shield.git
cd mcp-shield
git fetch origin main
git switch --detach origin/main
git rev-parse HEAD
node --version
npm --version
npm run check:worker-confinement
preflight_exit=$?
printf 'Preflight exit code: %s\n' "$preflight_exit"
```

Record the full commit SHA printed by `git rev-parse HEAD` in the report. Confirm `node --version` reports `v24.x`. The preflight command is expected to
exit **1** and report `result: BLOCKED` on every run. That is its fail-closed
contract; it never authorizes worker startup. Record the exact output and exit
code using the sanitized template below. Run it only on the intended disposable
Linux x64 host, since WSL2 and VM kernel capabilities can differ.

This preflight needs no npm package installation: its entry point and helper
use Node built-ins and repository-local scripts only. If
`no_new_privs_unprivileged_context` is `UNAVAILABLE`, and `setpriv` is already
installed, you may retry with the stricter per-process setting:

```sh
setpriv --no-new-privs -- npm run check:worker-confinement
preflight_exit=$?
printf 'Preflight exit code: %s\n' "$preflight_exit"
```

`setpriv --no-new-privs` applies to that command and its child processes; it
does not change a host-wide setting. This retry was exercised on the current
Linux x64 documentation host, where the ordinary shell already had
`NoNewPrivs: 1`; the preflight reported the safety context `AVAILABLE` and
still exited 1 / `BLOCKED`. If `setpriv` is absent or the retry still reports
the precondition unavailable, record the fixed output and stop. Do not install
it, use `sudo`, or change another host policy.

## PowerShell on Linux

Run the same preflight command from the repository directory:

```powershell
setpriv --no-new-privs -- npm run check:worker-confinement
$preflightExit = $LASTEXITCODE
Write-Output "Preflight exit code: $preflightExit"
```

For the optional systemd resource experiment, save and restore the previous
environment variable so the setting does not persist in your shell:

```powershell
$previousProbe = $env:MCP_SHIELD_TEST_SYSTEMD
try {
    $env:MCP_SHIELD_TEST_SYSTEMD = '1'
    node --test tests/e2e/systemd-resource-probe.e2e.mjs
    $probeExit = $LASTEXITCODE
} finally {
    if ($null -eq $previousProbe) {
        Remove-Item Env:MCP_SHIELD_TEST_SYSTEMD -ErrorAction SilentlyContinue
    } else {
        $env:MCP_SHIELD_TEST_SYSTEMD = $previousProbe
    }
}
Write-Output "Probe exit code: $probeExit"
```

## PowerShell on Windows with WSL2

Run these commands in PowerShell from a checkout on a Windows drive accessible
to your WSL2 distribution. The distribution must have Node 24, npm, Bubblewrap,
and setpriv installed. WSL runs a Linux login shell to load the distribution's
Node environment; the command remains usable directly from Windows PowerShell.
Choose a distribution explicitly with `wsl -d <distribution> --exec ...` if
the default is not the one you intend to test.

```powershell
wsl --exec bash -lc 'setpriv --no-new-privs -- npm run check:worker-confinement'
$preflightExit = $LASTEXITCODE
Write-Output "Preflight exit code: $preflightExit"
```

The optional Linux systemd experiment can also be invoked from the same
PowerShell directory, provided the distribution has an active user systemd
manager and Python 3:

```powershell
wsl --exec bash -lc 'MCP_SHIELD_TEST_SYSTEMD=1 node --test tests/e2e/systemd-resource-probe.e2e.mjs'
$probeExit = $LASTEXITCODE
Write-Output "Probe exit code: $probeExit"
```

These commands test Linux inside WSL2, not Windows-native worker isolation.
macOS isolation remains a separate S01 verification task.

## What this preflight does

The bounded check starts only the fixed repository-owned
[`scripts/worker-confinement-toy.mjs`](../scripts/worker-confinement-toy.mjs)
through the current Node interpreter. It does not launch the MCP Shield worker.
The toy checks user, network, mount, and PID namespace identities and the
expected single-UID user mapping. Under Bubblewrap it parses mountinfo and
requires exactly one `/` mount entry with `ro` before attempting a disposable
root write. Missing, malformed, or duplicate root entries skip the write. It
also checks that `/tmp` is a writable tmpfs and verifies the exact probe
environment allowlist, including a fixed `PWD=/`.

Probe processes use an isolated process group and a three-second hard `SIGKILL`
deadline. On timeout the supervisor kills the process and its group, then
confirms no live group member remains within 500 ms, scanning at most 512
`/proc` entries. Exceeding the cap or an inspection error makes the proof
unavailable. Bubblewrap uses `--die-with-parent`. The fixed helper emits
readiness only after its entry-point initialization; the parent relays that
marker to the supervisor. The lifecycle check waits for this marker before
forcing timeout and checking that the helper stopped. A separate regression
checks that the `/proc` scan sees a live toy process before cleanup.

Probes run only when the caller already has `no_new_privs`, matching
real/effective user and group IDs, zero effective, permitted, and ambient
capabilities, and no setuid/setgid interpreter or helper. If the safe
precondition fails, behavioral probes do not run. The script reads only the
kernel seccomp action list and cgroup v2 controller names. It makes no network
requests, does not process a model or request, does not modify host settings,
and never falls back to an unconfined process.

## Read the result

| Output | Meaning |
| --- | --- |
| `probe_lifetime_binding: PASS` | The bounded toy lifecycle and cleanup assertion passed. |
| `namespace_behavior_probe: PASS` | The toy observed the expected namespace behavior on this host. This is not launcher evidence. |
| `bubblewrap_behavior_probe: PASS` | The Bubblewrap toy assertions passed. This is not launcher evidence. |
| Either behavior probe is `UNAVAILABLE` | The assertion could not be established, the safe precondition was missing, or a probe failed/timed out. Details are intentionally suppressed. |
| `seccomp_kernel_interface_present: PRESENT/ABSENT` | The named kernel interface is listed or unavailable; no worker seccomp policy was installed or tested. |
| `cgroup_v2_memory_controller_present: PRESENT/ABSENT` | The memory controller name is listed or absent; no worker memory limit was configured or tested. |
| `worker_launcher_and_required_controls: NOT_VERIFIED` | The release launcher and required controls remain unverified. This is intentional. |
| `result: BLOCKED` and exit 1 | Expected on every run. The preflight never permits startup. |

Even if both toy behavior probes say `PASS`, the overall result remains
`BLOCKED` and the launcher remains `NOT_VERIFIED`. `PRESENT` for seccomp or
cgroup means only that the kernel interface/controller is listed; it does not
show that a worker is restricted. Keep F03, W01, and S01 open and protected
activation disconnected.

### Sanitized report template

Copy this block into the run notes. Include only the command's fixed output;
omit credentials, customer data, host paths from errors, and unrelated
environment details.

```text
Commit: <full SHA>
Host: <WSL2 or disposable Linux x64 VM; kernel version if known>
Node: <v24.x>
npm: <version>
Command: npm run check:worker-confinement
Exit: <numeric exit code>
host_linux_x64: <value>
no_new_privs_unprivileged_context: <value>
probe_lifetime_binding: <value>
namespace_behavior_probe: <value>
bubblewrap_behavior_probe: <value>
seccomp_kernel_interface_present: <value>
cgroup_v2_memory_controller_present: <value>
worker_launcher_and_required_controls: <value>
result: <value>
Worker started: no
```

## Recorded Bo Cloud run

Exact reviewed commit: `89745de23595600ae2a21312d0d423c5f0492a46` (PR #19
merge). Bo ran `npm run check:worker-confinement` on Linux x64 Cloud. The
recorded outcome was lifecycle and namespace **PASS**, Bubblewrap
**UNAVAILABLE**, cgroup v2 memory controller **ABSENT**, launcher
**NOT_VERIFIED**, overall exit **1 / BLOCKED**, and **no worker started**. This
is a capability preflight result, not release-launcher isolation proof.

## What remains for release evidence

The owner must use a trusted, disposable Linux x64 VM to run the intended
packaged launcher with a repository-owned toy worker and synthetic inputs, then
capture sanitized results proving each required control is enforced:

- confinement is active before the worker parses input;
- network namespaces and seccomp deny IPv4/IPv6 TCP and UDP, DNS, and loopback;
- filesystem access is read-only except a bounded private scratch area;
- process creation, memory, CPU/time, and scratch are bounded;
- environment variables, inherited descriptors, and handles are allowlisted;
- private local IPC authenticates peers and rejects malformed or oversized
  frames; and
- missing a required control makes startup fail with a fixed generic diagnostic
  and no unconfined retry.

Record the exact commit, host/kernel, launcher revision, commands, exit results,
and sanitized evidence. Do not include host paths from unexpected errors,
credentials, customer data, or external network targets. Repeat on the packaged
real inference worker with an approved offline model for S01. This preflight
does not close or partially check off F03, W01, or S01.

Later qualification also needs a **synthetic/protected Local LLM benchmark**
that records accuracy, latency, CPU, and RAM. Slack acceptance is a separate
later check: use a real Slack STDIO adapter read-only against an approved test
channel populated only with synthetic data. Official Slack HTTP MCP is an
unsupported, unwrapped boundary case and must not be described as protected.
The current preflight needs no Slack token, customer data, or real inference.

## Manual documentation verification

This section records documentation checks separately from host capability
evidence. On the documentation PR head, verify that the clone/check commands,
Node prerequisite, and relative links above match `package.json`, `.nvmrc`,
the script, and repository paths. Re-run only the documented command on a
permitted unprivileged Linux x64 host; record that host's actual output with the
sanitized template. The result is expected to exit 1 / `BLOCKED`; do not treat
that as a documentation failure or a successful launcher proof.

## Optional Linux resource-control experiment

On a disposable Linux host with a working systemd user manager and Python 3,
run `MCP_SHIELD_TEST_SYSTEMD=1 node --test tests/e2e/systemd-resource-probe.e2e.mjs`.
This creates a temporary user scope with 64 MiB RAM, zero swap, and 32 tasks.
A synthetic child intentionally exceeds the memory limit; the test verifies
that the kernel kills it, the limit is inherited, invalid configuration does
not start the child, and the scope is removed. It does not run a model or a
worker. It reads the task limit but does not prove task-limit enforcement.
Only run this opt-in experiment where such a controlled OOM is
acceptable. macOS and hosts without systemd skip this opt-in test by default.
A passing result is not evidence of worker isolation or a release gate.
