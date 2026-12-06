# Linux worker confinement preflight

Run from a clean checkout on the candidate Linux x64 host:

```sh
npm run check:worker-confinement
```

The check is bounded and starts only the fixed repository-owned
`scripts/worker-confinement-toy.mjs` through the current Node interpreter. It
does not launch a worker. The toy checks that user, network, mount, and PID
namespace identities differ from the caller and that the user mapping is the
expected single-UID mapping. Under Bubblewrap it first parses mountinfo and
requires exactly one `/` mount entry with `ro` before attempting a disposable
root write. Missing, malformed, or duplicate root entries skip the write. It
also verifies `/tmp` is a writable tmpfs and checks the exact probe
environment allowlist. Probe processes start in an isolated process group with
a three-second hard `SIGKILL` deadline. On timeout the supervisor sends
`SIGKILL` to the process and its whole group, then confirms no live group member
remains within 500 ms, scanning at most 512 `/proc` entries; exceeding the cap
or any inspection error makes the proof unavailable. Bubblewrap also uses
`--die-with-parent`. The fixed helper emits readiness only after its own
entry-point initialization; the parent relays that marker to the supervisor.
A bounded regression waits for this marker before forcing timeout and checking
the helper has stopped. Another regression verifies that the `/proc` scan sees
a live toy process before cleanup. If the lifecycle check fails, the namespace
probes are skipped. The commands use no shell, discard
unexpected output, and have fixed arguments. Probes run only
when the parent already has `no_new_privs`, matching real/effective user and
group IDs, and zero effective, permitted, and ambient capabilities. Setuid/
setgid helpers are also refused. The check reads only the kernel seccomp action
list and cgroup v2 controller names. It makes no network
requests, does not process a model or request, does not modify host settings,
and never falls back to an unconfined process.

The command always exits nonzero and reports `BLOCKED`. A `PASS` records only
the specific toy assertion that ran; an `UNAVAILABLE` result can mean missing
controls, a failed assertion, or a timeout, with details intentionally
suppressed. Even passing namespace and filesystem probes do not prove seccomp
policy, child-process denial, descriptor allowlisting, authenticated
cross-process IPC, bounded memory/CPU/scratch enforcement, egress denial,
worker startup ordering, or the release launcher. `PRESENT` for seccomp/cgroup
means only that the kernel interface/controller is listed. `NOT_VERIFIED` is
intentional until the release launcher enforces and demonstrates every F03
requirement. Fixture subprocess success is not host-confinement evidence. Keep
F03, W01, and S01 open and keep protected activation disconnected.

## Bo's separate Cloud end-to-end check

On a Linux x64 Cloud host, Bo should run the single command above from the
reviewed PR head. If the host lacks the required preconfigured `no_new_privs`
context, the safety precondition prints `UNAVAILABLE` and neither behavioral
probe runs. If namespace behavior cannot be established, the corresponding
probe prints `UNAVAILABLE`. In either case the result remains `BLOCKED`, the
command exits 1, and no worker launches. Even `PASS` on both toy probes still
leaves `NOT_VERIFIED`; the owner must verify the release launcher against the
F03 checklist before any gate can close. This command alone can never pass F03.

## Remaining F03 evidence required from the owner

Using a trusted, disposable Linux x64 VM, the owner must run the intended
packaged launcher with only a repository-owned toy worker and synthetic inputs,
then capture sanitized results showing each control is actually enforced:

- confinement is active before the worker parses input;
- network namespaces plus seccomp deny IPv4/IPv6 TCP and UDP, DNS, and loopback;
- filesystem access is read-only except a bounded private scratch area;
- process creation, memory, CPU/time, and scratch are bounded;
- environment variables, inherited descriptors, and handles are explicitly
  allowlisted;
- private local IPC authenticates peers and rejects malformed/oversized frames;
- missing any required control makes launcher startup fail with a fixed,
  generic diagnostic and no unconfined retry.

Record the exact commit, host/kernel, launcher revision, commands, exit results,
and sanitized evidence. Never include host paths from unexpected errors,
credentials, customer data, or external network targets. Repeat on the packaged
real inference worker with an approved offline model for S01. The current
preflight does not close or partially check off F03, W01, or S01.
