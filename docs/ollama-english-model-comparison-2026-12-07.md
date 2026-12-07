# English-only local Ollama comparison — 2026-12-07

## Pilot gate and results

Both newly tested models **failed the English-only pilot**: in Rules + Ollama mode, a known synthetic credential that should have been redacted was blocked, and a clean hash-like placeholder that should have been preserved was also blocked. Rules-only returned the expected result for both cases on both runs. A blocked response does not identify whether inference, timeout, output validation, or another pipeline step caused the block. These are pipeline outcomes, not proof of model quality.

| Model | English-only pilot | Rules-only known / near-miss | Rules + Ollama known / near-miss | 23-fixture benchmark |
| --- | --- | --- | --- | --- |
| `qwen2.5:1.5b` | COMPLETE (prior run) | redacted / preserved | redacted / preserved | completed (prior run; not an acceptance pass) |
| `llama3.2:1b` | INCOMPLETE | redacted / preserved | blocked / blocked | **BLOCKED; not run** |
| `scb10x/typhoon2.1-gemma3-4b:latest` | INCOMPLETE | redacted / preserved | blocked / blocked | **BLOCKED; not run** |

The known case expects redaction and the near-miss expects preservation. The new pilots used the original `scripts/ollama-pilot.mjs` execution and scoring logic with only the fixed case list filtered to `english-known` and `english-near-miss`, in both modes, via the built CLI, real STDIO wrapper and real Ollama inference. Runner process exit 0 is not a pass: both structured reports say `INCOMPLETE`, `unexpected-case-outcome`. No benchmark was run for either failed pilot. The filtered temporary script was removed after use.

Evidence: [`ollama-english-pilot-llama3.2-1b-2026-12-07.json`](ollama-english-pilot-llama3.2-1b-2026-12-07.json), [`ollama-english-pilot-typhoon-2026-12-07.json`](ollama-english-pilot-typhoon-2026-12-07.json). Previous Qwen pilot is described in [`ollama-pilot-windows-2026-12-07.md`](ollama-pilot-windows-2026-12-07.md); its benchmark evidence and methodology are in [`ollama-english-benchmark-2026-12-07.md`](ollama-english-benchmark-2026-12-07.md) and its accompanying JSON.

## Comparison to prior Qwen benchmark

On the prior 23-case English-only benchmark Qwen Rules + Ollama had sample-level TP/FP/FN 15/0/3 and three full-secret leaks in each of first and warm passes. p50/p95 were 1926.238/2331.958 ms first and 1887.017/2492.535 ms warm. These figures include blocking and are not token-generation latency; first is not a verified cold start. The baseline Rules-only also had TP/FP/FN 15/0/3 and three leaks each pass. See the prior report for extra blocks, scoring limitations, and all phase results. For llama and Typhoon benchmark precision, recall, leakage, blocks, p50/p95, CPU and RAM are **N/A**, not zero. The incomplete pilot intentionally omits timing, and resources were not measured.

## Identity, setup and limitations

- Local `/api/tags` inventory: `llama3.2:1b` = `baf6a787fdffd633537aa2eb51cfd54cb93ff08e28040095462bb63daf552878`; `scb10x/typhoon2.1-gemma3-4b:latest` = `8cfab9097c9d142fa16c7556826c9a7874f4642ac6d575e2d66a4f4979c48b76`; `qwen2.5:1.5b` = `65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b`.
- Typhoon's namespaced selector is rejected by the application validator. A uniquely named temporary local alias `mcp-shield-eval-255cce113df44805:latest` was copied from the exact source; `/api/tags` verified identical full digest before inference. The alias was removed afterward; the original digest and all prior inventory entries were verified intact, and the alias was absent.
- `npm.cmd run build` passed on the current working tree, based on commit `c08c26e55fca493748dd4eb2f8b46cce045acc12` with existing uncommitted changes. The listener was observed on `127.0.0.1:11434`. Pilot processes were launched with `OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1`; the operator's assertion that the already-running daemon has cloud disabled was not independently verified. Loopback is not proof of OS-level egress isolation.
- Two cases are not a qualification sample. English-only results do not pass the original multilingual pilot or M04; M02 and M04 remain open. No deployed rules or original models were altered and no push was performed.
