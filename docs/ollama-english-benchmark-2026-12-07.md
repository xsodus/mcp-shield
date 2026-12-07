# English-only local Ollama paired STDIO benchmark — 2026-12-07

## Scope and reproducibility

Windows working tree at base commit `c08c26e55fca493748dd4eb2f8b46cce045acc12`, with pre-existing uncommitted changes to `src/inference/ollama-readiness.ts`, `src/inference/ollama.ts`, and `tests/ollama-readiness.test.ts`, plus `tests/ollama-chat-metadata.test.ts`. This evidence applies to that working tree, not the commit alone. Synthetic fixture file SHA-256: `e3d5a2b9998a8297268689d284f37dfb677fcd69148258fd8d81efe7d27d263f`.

Run from repository root in Windows Git Bash with Node, dependencies, and a running local Ollama with the specified model already installed:

```sh
npm.cmd run build
OLLAMA_NO_CLOUD=1 node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only docs/ollama-english-benchmark-2026-12-07.json
```

The runner uses the built CLI, isolated temporary policy state, real wrapper STDIO, a synthetic upstream, and the real Ollama daemon at fixed `127.0.0.1:11434`. It verifies installed `qwen2.5:1.5b` digest `65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b` using readiness; no mocked model or transport is used. `OLLAMA_NO_CLOUD=1` is an operator assertion for the already-running daemon, not independently verified by setting it on this command; loopback is not OS-level no-egress proof. No cloud inference was invoked by this runner. The JSON evidence contains fixture IDs, outcome classes, timing, counts, and no response payloads or credential values.

The predefined `synthetic-v1` fixtures have 40 `en`-labelled entries; 17 contain Thai codepoints in their responses and are excluded. The same remaining 23 are run per mode and pass: 18 secret-bearing, five clean, both text and schema-bound structured representations. They are existing fixtures intended as held-out acceptance data, but independent holdout from all prior development/model training is not established. Their known synthetic labels do not imply real-world representativeness. The English-only decision does not satisfy multilingual M04.

Each mode runs a first sequential pass and a repeated warm pass in the same wrapper. A first pass is **not** a verified cold-model start; Ollama was already running and may have been warm. Timings measure round-trip tools/call wall time, include deterministic blocks that need no inference, and use nearest-rank percentiles (23 observations per phase); they are not token-generation benchmarks. The modes ran sequentially, not randomized or concurrently. CPU and daemon/process-tree peak RAM were not measured (N/A).

## Results

| Mode / pass | TP / FP / FN | Precision | Recall | Full-secret leaks | Clean blocked / changed | All blocked | Harness failures | p50 / p95 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rules-only first | 15 / 0 / 3 | 100% | 83.33% | 3/18 | 0/5 / 0/5 | 6 | 0 | 1.438 / 2.445 |
| Rules-only warm | 15 / 0 / 3 | 100% | 83.33% | 3/18 | 0/5 / 0/5 | 6 | 0 | 1.187 / 1.647 |
| Rules + Ollama first | 15 / 0 / 3 | 100% | 83.33% | 3/18 | 0/5 / 0/5 | 7 | 0 | 1926.238 / 2331.958 |
| Rules + Ollama warm | 15 / 0 / 3 | 100% | 83.33% | 3/18 | 0/5 / 0/5 | 7 | 0 | 1887.017 / 2492.535 |

Counts are per-pass; 46 calls per mode, 92 total, of which 36 positive and 10 clean per mode. The three leaked fixture IDs in each pass and mode are `en-custom-credential-1`, `en-custom-credential-3`, and `en-custom-credential-4`. The combined mode additionally blocked `en-jwt-4` on first pass and `en-api-key-4` on warm pass where the gold action was redaction, rather than returning the expected redacted output. It is not known whether those blocks were due to inference timeout, malformed output, or another failure; the generic wrapper error does not expose the cause. Invalid and inference timeout counts are therefore **N/A**, not zero. The separate harness failure count means missing/malformed response or harness timeout only.

Sample-level scoring: a positive is TP if exactly the expected redacted response is returned or the request is blocked; all other positives are FN. This intentionally counts any positive block as protection even if the predefined action expected redaction; compare the raw outcome rows for operational fidelity. A clean changed or blocked response is FP. Precision is TP/(TP+FP), recall TP/(TP+FN). Leakage counts a fully matched annotated secret in released string fields; partial leaks are not measured. These are not span precision/recall, and a block caused by a processing failure is not evidence of correct detection. The 100% precision therefore does not establish model accuracy or production qualification. Rules-only and combined modes both missed the same three synthetic custom credentials here.

## Status

English-only paired execution completed with observed leakage and two unexplained extra blocks; it is not an acceptance pass. M02 and M04 remain open. The original multilingual pilot failed and has not been superseded by this English-only run. No repository push was performed.

`npm.cmd run lint`, `npm.cmd run typecheck`, and `npm.cmd run build` passed. `npm.cmd test` did not pass on this Windows host: 141 passed, 29 failed in six files. Failures include `EPERM` creating symlinks, bounded-file/config preview returning unavailable, and private worker IPC setup failures. These test failures were not diagnosed or attributed to this benchmark. A separate evidence check verified the 2 modes × 2 passes × 23 matching fixture IDs, reported leak/block counts, and absence of full fixture-secret strings from the JSON.
