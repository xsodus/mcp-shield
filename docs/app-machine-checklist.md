# App-machine validation checklist

This is the short list for a local App-machine handoff. It records what still
needs a compatible host; it is not a release or qualification gate.

## Already covered

- The hosted `windows-latest` package/STDIO smoke has passed in CI. Do not
  repeat that install-and-protocol check on the App machine unless a separate
  Windows-specific regression is being investigated.
- The checked-in 10-case candidate-ID experiment is synthetic research
  evidence, not an App-machine task. The proposed 100–200-case held-out
  benchmark is future work and is not a checklist step.

## Optional local Ollama replay

Run this only if the pinned local-daemon replay has not already been completed
on another compatible host. It uses the current built CLI, local STDIO wrapper,
fixed synthetic cases, and the literal loopback endpoint. The runner does not
download or configure a model and does not accept URLs, input files, or raw
payloads.

1. Build with the repository's supported Node version:

   ```sh
   npm ci
   npm run build
   ```

   On Windows use `npm.cmd` for these commands.

2. Install and start Ollama yourself with the selected model already present.
   Set `OLLAMA_NO_CLOUD=1`, restart Ollama, and verify that it listens only on
   `127.0.0.1:11434`. This is operator-supplied assurance; MCP Shield cannot
   attest OS confinement or no-egress behavior.

3. Copy the canonical model name and full lowercase SHA-256 digest from the
   local `/api/tags` inventory, then run:

   ```sh
   npm run pilot:ollama -- <canonical-model-name> <full-digest> --local-only
   ```

   On Windows:

   ```powershell
   npm.cmd run pilot:ollama -- <canonical-model-name> <full-digest> --local-only
   ```

4. Share only the resulting synthetic JSON (case IDs, fixed statuses, and
   bounded timing fields). Never share model prompts, response text, secrets,
   credentials, or local configuration. `UNAVAILABLE` or `INCOMPLETE` is a
   valid result; it must not be converted into quality or latency metrics.

If this replay has already run successfully elsewhere, no App-machine action
is required. See the [pilot handoff](ollama-pilot.md) for the full limits and
cleanup behavior.

## Separate Slack acceptance

Real Slack STDIO is a separate pending acceptance track. It requires an
approved read-only test channel populated only with synthetic data and is not
an App-machine-specific requirement. Do not run it from this checklist or use
customer Slack data.

## What remains unverified

The optional replay does not establish model quality, production readiness,
OS isolation, no-egress behavior, or a held-out benchmark. A successful run
only documents the observed synthetic pilot on that host.
