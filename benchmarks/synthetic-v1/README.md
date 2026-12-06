# Synthetic credential benchmark, version 1

`fixtures.json` contains 90 secret-bearing cases (30 each English, Thai, and mixed) and 30 clean cases. All credentials, names, addresses and numbers are synthetic. Each response uses either MCP `content` or `structuredContent`; findings use JSON Pointer paths and zero-based UTF-16 offsets. `expectedResponse` is the complete expected payload for preserve/redact cases; `null` means the response must be blocked. Repeated values and oversized fields are included. `malformedFindings` describes detector outputs that must be rejected against the accompanying context.

`intendedBoundary` marks a position strictly inside a secret for at least 20 cases. Q02 must configure and verify actual tokenizer windows crossing these positions; this annotation alone does not prove the real chunker crosses them. The benchmark does not measure detection quality by itself. It is an input to the end-to-end and contextual scoring gates in Q02.

Regenerate with `node benchmarks/synthetic-v1/generate.mjs`. Validate suite structure, counts, offsets and expected output with `npm test`. Change the suite version and record the revision when changing test cases used for a qualification run.

## Synthetic measurement report

`report.mjs` aggregates a bounded JSON document of synthetic measurement observations; it does not run a model or infer performance. It opens one descriptor (nonblocking where supported), checks that descriptor is a regular file, and reads at most 10,000,001 bytes before rejecting an oversized document. See `measurements.sample.json` for the schema. Each successful row is one measured operation with monotonic `wallNs`, single-process `cpuUserUs` and `cpuSystemUs`, and single-process `peakRssBytes` (or `null` when unavailable). Size is input bytes. Rows must be labeled `synthetic`; phases are `cold` or `warm`; errors and timeouts carry no timing values and are counted separately. The report gives successful sample counts and nearest-rank p50/p95 per size and phase. CPU utilization is CPU microseconds divided by wall microseconds, expressed as a percentage where 100% is one logical CPU. Peak RSS is process scoped, not process-tree RSS. This report makes no Slack, local LLM, model, or production performance claim.

Run the checked-in math fixture with `node benchmarks/synthetic-v1/report.mjs benchmarks/synthetic-v1/measurements.sample.json`.

## Q02 evidence completeness contract

`evidence-contract.mjs` checks whether a proposed Q02 evidence record contains
the required provenance, separate deterministic-only and combined detector
scores, and combined mode's contextual-only scores, with per-language and
cross-boundary TP/FP/FN plus sample counts, clean and schema counts, and
per-target resource summaries. Required performance targets
are 1k, 12k, and 50k tokens, each with at least 20 successful measured requests,
a counted cold-start sample, P50/P95 latency, CPU time and utilization (with
logical-CPU denominator and sample interval), and peak RAM. The 50k record must
include both deadlines and fit the documented memory budget. Host OS/architecture/
CPU/RAM, immutable model/runtime/tokenizer/template/settings, commit, and fixture
SHA-256 are required. Include actual tokenizer crossing evidence in the scored
cross-boundary subset; fixture annotations alone do not count.

The command exits 1 and reports `NOT_QUALIFIED` when the record is incomplete.
Complete fields produce only `EVIDENCE_COMPLETE_REQUIRES_REVIEW`; this helper
does not evaluate the Q02 quality floors or qualify a model. `evidence.sample.json`
is deliberately an incomplete all-placeholder example, contains no measurements,
and must remain `NOT_QUALIFIED`. The helper performs no inference, network access,
Slack calls, or host probes. Run `npm run check:benchmark-evidence` for the
synthetic-only negative example.

For boundary acceptance, record genuine local Slack STDIO adapter results only
after the confinement and model gates pass. HTTP MCP remains an unsupported,
unwrapped boundary and must be recorded as `unsupported-unprotected`, never as
protected coverage. Do not include credentials, raw Slack content, or logs.
