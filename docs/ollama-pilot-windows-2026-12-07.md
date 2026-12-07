# Windows local Ollama pilot — 2026-12-07

## Scope and setup

- Repository base commit: `c08c26e55fca493748dd4eb2f8b46cce045acc12`, with uncommitted changes to `src/inference/ollama-readiness.ts`, `src/inference/ollama.ts`, `tests/ollama-readiness.test.ts`, and untracked `tests/ollama-chat-metadata.test.ts`. Results apply to this working tree, not the base commit alone.
- Windows host; real local Ollama. TCP listener observed at `127.0.0.1:11434` (PID 24592). The operator asserted the daemon was started with `OLLAMA_NO_CLOUD=1`; this was not independently verified, and loopback binding is not proof of OS-level no-egress.
- `llama3.2:1b` was downloaded from the model registry at the user's request, then verified in local `/api/tags`: digest `baf6a787fdffd633537aa2eb51cfd54cb93ff08e28040095462bb63daf552878`, 1,321,098,329 bytes, GGUF, Q8_0. Download requires external network access; pilot inference used the fixed loopback endpoint.
- `npm.cmd run build`: PASS. Pilot uses the built CLI/STDIO wrapper and fixed synthetic corpus, not mock inference. No credential values are recorded here.

## Command

```sh
OLLAMA_NO_CLOUD=1 npm.cmd run pilot:ollama -- llama3.2:1b baf6a787fdffd633537aa2eb51cfd54cb93ff08e28040095462bb63daf552878 --local-only
```

This is Git Bash syntax on Windows. Setting the environment variable for the pilot process does not independently verify the already-running daemon's environment.

## Result

**Pilot: FAIL / runner status INCOMPLETE** (`unexpected-case-outcome`; process exit code 0). Rules-only matched 4/4 expected outcomes. Rules + Ollama matched 0/4: all four were blocked.

| Case | Rules-only expected / observed | Rules + Ollama expected / observed |
| --- | --- | --- |
| english-known | redacted / redacted | redacted / blocked |
| thai-unknown | raw-release / raw-release | redacted / blocked |
| mixed-benign | preserved / preserved | preserved / blocked |
| english-near-miss | preserved / preserved | preserved / blocked |

The blocked outcomes do not establish whether the model output, timeout, validation, or another pipeline step caused the failure. No leakage was observed in these four combined-mode outcomes, but blocking benign messages is not the expected behavior. The `thai-unknown` fixture labels an opaque marker as secret without explicit credential context, so its expected classification is questionable; this small pilot is not a model-quality benchmark.

**Benchmark: BLOCKED / not run**, per the pilot prerequisite. Precision, recall, misses/overblocking by language, latency distributions, CPU and peak RAM: N/A. The runner does not report timings on an incomplete pilot, and daemon resources were not measured. No mock results substituted.

## Previous pilot observations on the same working tree

- `qwen2.5:1.5b`: Rules-only 4/4; Rules + Ollama 3/4. `thai-unknown` was blocked rather than redacted.
- `scb10x/typhoon2.1-gemma3-4b:latest`: Rules-only 4/4; Rules + Ollama 0/4, all blocked. The selector validator rejected its slash, so the test used a temporary local alias with the same verified full digest `8cfab9097c9d142fa16c7556826c9a7874f4642ac6d575e2d66a4f4979c48b76`. The alias was removed and the original's presence verified afterward.

## English-only pilot follow-up

The operator approved deferring Thai support for an English-only evaluation. A temporary copy of `scripts/ollama-pilot.mjs` filtered the original fixed corpus to `english-known` and `english-near-miss`; all other execution and expectations remained unchanged. The temporary runner was deleted after execution. After rebuilding, the real `qwen2.5:1.5b` daemon pipeline returned `COMPLETE`: both Rules-only and Rules + Ollama matched 2/2 cases. The observed wrapper wall times for the whole two-case process were 187.991 ms and 5711.720 ms respectively; these are single pilot runs, not per-request latency distributions or verified cold starts.

This English-only smoke check does not pass the original multilingual pilot and does not establish benchmark quality. An English-only real-daemon benchmark remains blocked on a suitable supported STDIO harness: the checked-in `benchmarks/synthetic-v1/paired-wrapper.mjs` calls built policy functions with a canned transport, not the real daemon or CLI/STDIO. It must not be reported as real inference. Precision/recall, false positives, false negatives, per-request p50/p95, CPU, and peak RAM remain N/A. M02 and M04 remain open.

These observations are pipeline smoke tests, not a controlled model comparison or production qualification. Diagnose blocked outcomes without logging payloads or credentials before drawing conclusions.
