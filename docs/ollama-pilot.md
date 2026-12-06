# Optional local Ollama pilot

This pilot is an operator-run, bounded smoke test for a real local Ollama daemon. It is not a qualification benchmark, production readiness check, security attestation, or model-quality result. It uses only the fixed synthetic corpus embedded in the runner and the built local STDIO wrapper.

## Preconditions

1. Build MCP Shield with the repository's supported Node version:

   ```sh
   npm ci
   npm run build
   ```

2. Install Ollama using the official instructions and install a local model yourself. MCP Shield does not download, pull, or configure models. Use the official [Ollama installation](https://ollama.com/download) and [Qwen 2.5 1.5B model page](https://ollama.com/library/qwen2.5:1.5b) as applicable.
3. Configure Ollama for local-only operation, restart it, and verify that it listens only on `127.0.0.1:11434`. Set `OLLAMA_NO_CLOUD=1`; this is an operator assertion, not proof of OS-level confinement or no egress. See the official [cloud FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features).
4. Copy the exact canonical installed model name and full digest from the local `/api/tags` inventory. The runner accepts only a model selector, a 64-hex digest (with optional `sha256:` prefix), and the literal `--local-only` assurance flag. It accepts no URLs, paths, input files, credentials, or arbitrary corpus.

## Run

```sh
npm run pilot:ollama -- qwen2.5:1.5b sha256:<full-installed-digest> --local-only
```

The endpoint is fixed to `http://127.0.0.1:11434`; there is no host, port, proxy, redirect, download, or cloud fallback option. The runner creates a fresh ephemeral state directory for each mode, configures Rules-only and Rules + Ollama through the built CLI, sends the same small English/Thai/mixed synthetic corpus through the built local STDIO wrapper, caps runtime and output, and removes temporary state. It reports only case IDs, fixed statuses, timings, and whether a known synthetic marker was released; it never prints corpus text or credentials.

If model readiness fails, the result is `UNAVAILABLE` with no quality or timing metrics. If the run completes, wrapper wall time is reported separately from daemon CPU/RAM, which are `not measured` unless a future runner adds a safe measurement. “First” is not a model cold start unless model eviction is independently verified. The pilot does not claim precision, recall, F1, confinement, no-egress, or production qualification from its tiny corpus.

Linux x64 is the currently validated operator scope. Windows native behavior is not yet proven. Slack, remote MCP, cloud models, and real user data are outside this pilot.
