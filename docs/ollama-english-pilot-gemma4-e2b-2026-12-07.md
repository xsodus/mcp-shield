# English-only local Ollama pilot: Gemma 4 E2B — 2026-12-07

- Model: `gemma4:e2b`, local `/api/tags` digest `b37049369adfe3d2b653af0ab301a062ca5cbe96ace6aa0d3f2559ee9b563fc2`, Q4_K_M, 4,587,156,505 bytes.
- Base commit `c08c26e55fca493748dd4eb2f8b46cce045acc12` with existing uncommitted working-tree changes. `npm.cmd run build` passed.
- Local listener observed at `127.0.0.1:11434`. Pilot process set `OLLAMA_NO_CLOUD=1`; operator assertion of daemon cloud-disabled configuration was not independently verified. Loopback is not OS-level no-egress proof.
- The runner was a temporary copy of `scripts/ollama-pilot.mjs` with only `english-known` and `english-near-miss` selected, otherwise preserving the real built CLI/STDIO and Ollama logic. The copy was removed after use. Pilot command (Git Bash): `OLLAMA_NO_CLOUD=1 node scripts/.english-gemma-pilot-temp.mjs gemma4:e2b b37049369adfe3d2b653af0ab301a062ca5cbe96ace6aa0d3f2559ee9b563fc2 --local-only`. The temporary filtered runner can be reproduced by filtering the `fixedCases` array in the original pilot to those two IDs.

| Case | Expected Rules-only / observed | Expected Rules + Ollama / observed |
| --- | --- | --- |
| english-known | redacted / redacted | redacted / blocked |
| english-near-miss | preserved / preserved | preserved / missing |

Runner status **INCOMPLETE**, reason `watchdog`, despite process exit code 0. The pilot's 20-second watchdog fired; its first combined-mode case had already been blocked, and the second did not complete. It does not identify the cause of the initial block or demonstrate whether the model itself or another pipeline step caused the watchdog. There are no model quality, timing, CPU, or RAM metrics from this incomplete pilot. **Benchmark not run**, per the pilot prerequisite. Original multilingual pilot remains unqualified; English-only results are not a production qualification. No payloads or key values recorded.
