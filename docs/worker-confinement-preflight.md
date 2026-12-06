# Linux worker confinement preflight

Run from a clean checkout on the candidate Linux x64 host:

```sh
npm run check:worker-confinement
```

The check is bounded to four fixed capability observations. It attempts the
user, network, mount, and PID namespace setup using `unshare`, then asks
Bubblewrap to start only `/usr/bin/true` with a read-only root, private `/tmp`,
and private namespaces. Both commands have a three-second timeout, no shell,
discarded child output, and fixed arguments. It reads only the kernel seccomp
action list and cgroup v2 controller names. It makes no network requests and
does not start the MCP Shield worker, process a model or request, modify host
settings, or fall back to an unconfined process.

The command always exits nonzero and reports `BLOCKED`: these observations are
only a preliminary capability screen. Even all `AVAILABLE` results do not
prove seccomp policy, child-process denial, descriptor allowlisting, authenticated
cross-process IPC, bounded memory/scratch enforcement, egress denial, worker
startup ordering, or the release launcher. `NOT_VERIFIED` is intentional until
the release launcher enforces and demonstrates every F03 requirement. Fixture
subprocess success is not host-confinement evidence. Keep F03, W01, and S01
open and keep protected activation disconnected.

## Bo's separate Cloud end-to-end check

On a Linux x64 Cloud host that reports all four capabilities as `AVAILABLE`,
Bo should run the single command above from the reviewed PR head. Expected
result on a host that lacks a required namespace or kernel capability: that
capability prints `UNAVAILABLE`, the final result remains `BLOCKED`, and the
command exits 1 without launching any worker. If all four are available, this
preflight still remains `BLOCKED`; the owner must then supply a capable isolated
host and verify the release launcher against the F03 checklist before any gate
can close. This command alone can never pass F03.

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
