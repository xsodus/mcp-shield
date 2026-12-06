# Synthetic credential benchmark, version 1

`fixtures.json` contains 90 secret-bearing cases (30 each English, Thai, and mixed) and 30 clean cases. All credentials, names, addresses and numbers are synthetic. Each response uses either MCP `content` or `structuredContent`; findings use JSON Pointer paths and zero-based UTF-16 offsets. `expectedResponse` is the complete expected payload for preserve/redact cases; `null` means the response must be blocked. Repeated values and oversized fields are included. `malformedFindings` describes detector outputs that must be rejected against the accompanying context.

`intendedBoundary` marks a position strictly inside a secret for at least 20 cases. Q02 must configure and verify actual tokenizer windows crossing these positions; this annotation alone does not prove the real chunker crosses them. The benchmark does not measure detection quality by itself. It is an input to the end-to-end and contextual scoring gates in Q02.

Regenerate with `node benchmarks/synthetic-v1/generate.mjs`. Validate suite structure, counts, offsets and expected output with `npm test`. Change the suite version and record the revision when changing test cases used for a qualification run.

## Synthetic measurement report

`report.mjs` aggregates a bounded JSON document of synthetic measurement observations; it does not run a model or infer performance. It opens one descriptor (nonblocking where supported), checks that descriptor is a regular file, and reads at most 10,000,001 bytes before rejecting an oversized document. See `measurements.sample.json` for the schema. Each successful row is one measured operation with monotonic `wallNs`, single-process `cpuUserUs` and `cpuSystemUs`, and single-process `peakRssBytes` (or `null` when unavailable). Size is input bytes. Rows must be labeled `synthetic`; phases are `cold` or `warm`; errors and timeouts carry no timing values and are counted separately. The report gives successful sample counts and nearest-rank p50/p95 per size and phase. CPU utilization is CPU microseconds divided by wall microseconds, expressed as a percentage where 100% is one logical CPU. Peak RSS is process scoped, not process-tree RSS. This report makes no Slack, local LLM, model, or production performance claim.

Run the checked-in math fixture with `node benchmarks/synthetic-v1/report.mjs benchmarks/synthetic-v1/measurements.sample.json`.
