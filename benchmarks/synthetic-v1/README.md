# Synthetic credential benchmark, version 1

`fixtures.json` contains 90 secret-bearing cases (30 each English, Thai, and mixed) and 30 clean cases. All credentials, names, addresses and numbers are synthetic. Each response uses either MCP `content` or `structuredContent`; findings use JSON Pointer paths and zero-based UTF-16 offsets. `expectedResponse` is the complete expected payload for preserve/redact cases; `null` means the response must be blocked. Repeated values and oversized fields are included. `malformedFindings` describes detector outputs that must be rejected against the accompanying context.

`intendedBoundary` marks a position strictly inside a secret for at least 20 cases. Q02 must configure and verify actual tokenizer windows crossing these positions; this annotation alone does not prove the real chunker crosses them. The benchmark does not measure detection quality by itself. It is an input to the end-to-end and contextual scoring gates in Q02.

Regenerate with `node benchmarks/synthetic-v1/generate.mjs`. Validate suite structure, counts, offsets and expected output with `npm test`. Change the suite version and record the revision when changing test cases used for a qualification run.

## Synthetic measurement report

`report.mjs` aggregates a bounded JSON document of synthetic measurement observations; it does not run a model or infer performance. It opens one descriptor (nonblocking where supported), checks that descriptor is a regular file, and reads at most 10,000,001 bytes before rejecting an oversized document. See `measurements.sample.json` for the schema. Each successful row is one measured operation with monotonic `wallNs`, single-process `cpuUserUs` and `cpuSystemUs`, and single-process `peakRssBytes` (or `null` when unavailable). Size is input bytes. Rows must be labeled `synthetic`; phases are `cold` or `warm`; errors and timeouts carry no timing values and are counted separately. The report gives successful sample counts and nearest-rank p50/p95 per size and phase. CPU utilization is CPU microseconds divided by wall microseconds, expressed as a percentage where 100% is one logical CPU. Peak RSS is process scoped, not process-tree RSS. This report makes no Slack, local LLM, model, or production performance claim.

Run the checked-in math fixture with `node benchmarks/synthetic-v1/report.mjs benchmarks/synthetic-v1/measurements.sample.json`.

## Partial Q02 evidence schema check

`evidence-contract.mjs` performs a bounded schema check only. It reads at most
1,000,001 bytes from one no-follow, nonblocking regular-file descriptor, requires
UTF-8 JSON, and emits fixed diagnostics without echoing input. Version 1 requires
Linux x64 host metadata, explicit commit/model/fixture SHA-256 strings, separate
deterministic-only, combined-output, and contextual-only score groups, integer
per-language and cross-boundary TP/FP/FN/sample counts, clean/schema counts, and
1k/12k/50k summaries. Summaries require at least 20 successful requests, integer
cold-start sample counts, P50/P95 latency and CPU time, peak RAM, and CPU average
and peak with a logical-CPU denominator and sample interval. Inconsistent
percentiles or CPU average/peak values are rejected.

An incomplete schema returns `NOT_QUALIFIED`. A document that passes these
limited field and consistency checks returns `PARTIAL_SCHEMA_VALID`. That status
never means Q02 is complete or a model is qualified. The checker explicitly
lists missing Q02 gate evidence: actual token sizes and demonstrated tokenizer
crossings without byte-cap truncation; per-type recall and quality floors;
preserved PII/non-secret context and full schema compliance; fault, block, and
unsafe-forward outcomes; and observed 50k per-chunk/whole-response maximums
against deadlines and memory budget. It also does not validate actual inference,
held-out scoring, or confinement. `evidence.sample.json` contains only placeholder
values and no measurements; it must remain `NOT_QUALIFIED`. The helper performs
no inference or network access.

Slack acceptance is a separate later track and is not part of this schema check
or a Q02 requirement. No credentials, raw Slack content, or logs belong in an
evidence record.

## Paired built-policy harness

After `npm run build`, `node benchmarks/synthetic-v1/paired-wrapper.mjs [OUTPUT.json]` runs a small curated paired set through the built Rules-only policy and built Rules + Ollama orchestration path using an injected canned transport. Each oracle span is asserted against the exact expected post-preflight field text; known tokens already removed produce an empty oracle finding set, while model-only and shifted mixed cases use explicit bounded echoes. It calls the built inspect policy functions directly: it is not a network, Ollama-daemon, STDIO-wrapper, or held-out inference run. The report separates exact block/no-release and expected-response counts from block-classification precision/recall/F1; credential-span metrics are explicitly not computed. First/repeat p50/p95 timings are sequential runs in one Node process, not cold starts, and RAM is process-scoped `resourceUsage().maxRSS`. Unsupported structured representations and unsupported fixture finding types are counted with bounded per-language sample IDs, and a malformed oracle fixture is listed separately from quality totals. Contextual rows are fixture-oracle-only, not model accuracy or local-daemon qualification; timeouts are not exercised. Structured and true-daemon acceptance remain open for M04.

## Candidate-ID experiment

`candidate-id-experiment.mjs` is a separate hermetic research harness for a
deterministic candidate-enumeration design. It compares Rules-only, the
existing fixture-span oracle, and a strict canned candidate-ID classifier on a
frozen English/Thai/mixed trial. Candidate values are replaced by bounded
per-field opaque IDs before the classifier sees the context. The report is
fixture-only: it includes candidate-recall ceiling, exact actions,
false-negative/false-positive case outcomes, operational/no-result blocks, and
harness timing, but no source text or model-quality claim.

The frozen trial includes the existing `en-custom-credential-2` coverage-only
case, where Rules-only releases the annotated custom credential. It separately
reports raw-all reachability and reachability for spans unresolved after
Rules-only; it does not tune enumeration on that case.
The current fixture-byte SHA-256 is
`41bb28285e52e9986c184507cfca4ca155c3cb3ce3ddc4bf2ce506455b42c1e8`.
The experiment does not infer a confirmed policy block from an untyped scanner
exception; such a case is reported as operational unknown.

Run it only after building, writing a new output path when saving evidence:

```sh
node benchmarks/synthetic-v1/candidate-id-experiment.mjs
node benchmarks/synthetic-v1/candidate-id-experiment.mjs /tmp/candidate-id-v1.json
```

The full limitations and the approved real-local-Ollama follow-up are in
[`candidate-id/README.md`](candidate-id/README.md). This experiment does not
call Ollama, use network or Slack, or overwrite historical evidence.

## Paired real-STDIO targeted run

After `npm run build`, an operator with the pinned local Ollama model may run `node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only --targeted OUTPUT.json`. Targeted mode selects exactly `en-jwt-4` and `en-api-key-4`, validates unique corpus selection, and sends both modes through the existing built CLI/STDIO path for first and repeat passes. Output contains only fixed IDs and outcomes: strict gold-action match, observed operational block, and `cause: "unknown"` because no private causal channel is inferred. It does not report detection precision/recall. The normal command and its historical output remain unchanged. No daemon, model, Slack, or live data is used by CI.
Shutdown is best-effort and bounded; the runner does not independently attest a close acknowledgment.

## Opt-in private reason replay

The existing real-STDIO targeted runner accepts an explicit diagnostics opt-in:
`node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only --targeted --diagnostics OUTPUT.json`.
It retains the pinned `qwen2.5:1.5b` model, full digest, fixed loopback readiness
probe, both persisted modes, both first/repeat passes, and the built CLI/wrapper
path. If readiness refuses, it writes an `UNAVAILABLE` report without metrics.

With diagnostics enabled, the runner creates a nonce-validated private
parent-child IPC channel for the wrapper process. The synthetic upstream receives
no IPC channel. The report contains only fixture IDs, phase, action, and a trusted
internal enum reason for a corresponding generic blocked response; if the event is
missing, malformed, duplicate, late, unmatched, untrusted, over the bounded cap,
or the channel disconnects, the cause is `unknown`. No expected reason is inferred
from fixture identity, and no scripted transport is reachable from this command.
The default targeted command and historical report remain unchanged. This is
operator recurrence evidence only, not a production causal report or model-quality
measurement.
