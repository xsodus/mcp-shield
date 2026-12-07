# Windows targeted Ollama replay

This is a two-case synthetic replay, not a model-quality benchmark or a release qualification. The tested source commit was `76996a08300d75717ee44b8b868edabcce00a30f` on main. The recorded output is [ollama-targeted-replay-windows.json](ollama-targeted-replay-windows.json).

## Setup and execution

- Windows, Node `v24.22.1`; `npm.cmd ci` and `npm.cmd run build` completed successfully.
- Model: `qwen2.5:1.5b`, digest `65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b`.
- The Ollama daemon was restarted with `OLLAMA_NO_CLOUD=1`; its process environment, model inventory, and listening address `127.0.0.1:11434` were checked. This is not proof of OS isolation or no egress.
- From the tested worktree root: `node benchmarks/synthetic-v1/ollama-english-stdio.mjs --local-only --targeted --diagnostics ollama-replay-diag.json` exited successfully. Only fixed synthetic fixtures were used; no real Slack or credentials were involved.

## Results

Status: `completed`. Expected action for both `en-jwt-4` and `en-api-key-4` was `redact`.

| Mode | First pass | Warm pass | Timing p50 / p95 (ms) |
| --- | --- | --- | --- |
| rules-only | Both exact | Both exact | 3.398 / 5.921 |
| rules+ollama | Both exact | Both operationally blocked, not exact | 1562.631 / 3377.522 |

Both warm blocks in rules+ollama have the trusted reason `source-verification-mismatch`; the fixed reason alone does not identify the exact mismatched field or establish the underlying cause. There were no harness failures. First is not a verified cold start. The reported timing values are per-mode aggregates over four samples, not per-case timings.

No prompt change or prompt comparison was performed. This small run cannot establish accuracy, general model quality, production readiness, confinement, no egress, or held-out acceptance. M02 and M04 remain open. Follow-up should investigate the mismatch with synthetic fixtures and retain fail-closed source verification.
