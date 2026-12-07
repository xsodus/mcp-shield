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

## Optional targeted local Ollama replay

Run this only if the pinned two-case targeted replay has not already been
completed on another compatible host. If the non-diagnostic targeted replay was
already completed, share its existing synthetic JSON and do not repeat it just
to enable diagnostics. This runner uses the current built CLI, local STDIO
wrapper, the fixed `en-jwt-4` and `en-api-key-4` synthetic cases, and the
literal loopback endpoint. It does not download or configure a model and does
not accept URLs, input files, or raw payloads.

1. Build with the repository's supported Node version:

   ```powershell
   npm.cmd ci
   npm.cmd run build
   ```

   On Windows use `npm.cmd` for these commands.

2. Install and start Ollama yourself with `qwen2.5:1.5b` already present. Set
   `OLLAMA_NO_CLOUD=1`, restart Ollama, and verify that it listens only on
   `127.0.0.1:11434`. This is operator-supplied assurance; MCP Shield cannot
   attest OS confinement or no-egress behavior. The pinned digest used by the
   targeted runner is
   `65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b`.

3. From the repository root, use a fresh output path and run the actual
   targeted diagnostic entry point:

   ```sh
   node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only --targeted --diagnostics ollama-replay-diag.json
   ```

   On Windows:

   ```powershell
   node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only --targeted --diagnostics ollama-replay-diag.json
   ```

4. Share only the resulting synthetic JSON (the two case IDs, fixed statuses,
   and bounded timing fields). Use a fresh output path; the runner refuses to
   overwrite historical evidence. Never share model prompts, response text, secrets,
   credentials, or local configuration. `UNAVAILABLE` or `INCOMPLETE` is a
   valid result; it must not be converted into quality or latency metrics.

The diagnostic report is operator-only and contains only fixed reason enums
when the trusted private channel can correlate them to the exact generic Shield
blocked response. Missing or ambiguous attribution is reported as unknown.

If this replay has already run successfully elsewhere, no App-machine action
is required. Share the existing synthetic JSON only. See the [pilot handoff](ollama-pilot.md)
for general limits; this checklist does not require the general four-case
pilot or the corpus experiment.

## Separate Slack acceptance

Real Slack STDIO is a separate pending acceptance track. It requires an
approved read-only test channel populated only with synthetic data and is not
an App-machine-specific requirement. Do not run it from this checklist or use
customer Slack data.

## What remains unverified

The optional replay does not establish model quality, production readiness,
OS isolation, no-egress behavior, or a held-out benchmark. A successful run
only documents the observed synthetic pilot on that host.
