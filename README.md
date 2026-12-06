# MCP Shield

MCP Shield is a CLI project for protecting credentials in responses from local MCP STDIO servers. It is designed to wrap servers configured in Claude Code, Codex, and Cursor while keeping the client's existing AI provider connection.

**Project status.** The CLI package and development checks are scaffolded; protection and client integration are not implemented. The current `status` command reports only persisted settings and model registry classifications. It does not inspect client configurations, observe connections, verify a model, report runtime activation, or verify production isolation. Follow the [action plan](MCP_SHIELD_ACTION_PLAN.md) for progress. Linux x64 with CPU inference is the first validation target.

The repository includes a Linux x64 package smoke check for the built CLI. It packs the build, installs the tarball into a temporary prefix using the lockfile-pinned dependencies already installed in the workspace, resolves the temporary prefix's `node_modules/.bin/mcp-shield` launcher to the installed package, and invokes that launcher for help and a synthetic STDIO tool call. The fixture call is blocked while no qualified detector is available. This smoke does not claim support or verification on other platforms, and does not verify setup, restore, native model loading, inference quality, or worker isolation. Production confinement is still unverified; no Local LLM performance has been measured. Slack STDIO acceptance is waiting for an approved sandbox channel. HTTP MCP is outside the protected boundary and is not protected.

## Privacy modes

- **Secrets Only** is the planned default. It scans wrapped responses locally, redacts detected API keys and tokens, and blocks detected passwords, private keys, or responses it cannot safely process. It can miss secrets and leaves personal information visible.
- **Original** forwards wrapped responses unfiltered after explicit confirmation. Sensitive content can reach the client and its AI provider.

Coverage is limited to wrapped STDIO traffic. Remote MCP, native file reads, terminal output, and prompts are outside that coverage.

## Planned architecture

The diagrams describe the design in the [action plan](MCP_SHIELD_ACTION_PLAN.md), not a description of fully implemented behavior. The first target is Linux x64 with CPU inference. Other platforms require their own isolation and release checks.

### Where MCP Shield sits

```mermaid
flowchart LR
    User[User] --> Client[Claude Code, Codex, or Cursor]
    Client <-->|Existing provider connection| Provider[Client's AI provider]
    Client <-->|MCP over STDIO| Wrapper[MCP Shield wrapper]
    Wrapper <-->|MCP over STDIO| Server[Local MCP server]
    Server <--> Data[Server's data sources]
    Wrapper <-->|Private local IPC| Worker[Local inference worker]
    Worker --> Model[GGUF model on disk]
    CLI[MCP Shield CLI] -->|Configure and restore| Config[Client configuration]
    Config -.->|Starts wrapper for selected server| Wrapper
    CLI --> State[Per-user settings, model records, backups, and audit events]
    Wrapper --> State
```

The client starts the wrapper in place of a selected local STDIO server. The wrapper starts that server and forwards MCP messages between the two. The client keeps its existing AI provider connection. The local model is a separate detector for server output, not a replacement for the client's AI provider.

Only traffic through a wrapped server passes through MCP Shield. Other local servers, remote MCP servers, native file reads, terminal output, and user prompts remain outside its coverage. The server and its data sources are also outside the inference worker's sandbox.

### How a protected response is processed

```mermaid
flowchart TD
    A[Upstream server message] --> B[Bound and parse MCP frame]
    B --> C{Privacy mode snapshot}
    C -->|Original| O[Forward unfiltered within transport limits]
    C -->|Secrets Only| D[Check supported message and decoded fields]
    D --> E[Scan complete fields with rules and entropy checks]
    E --> F[Split supported content into token-budgeted chunks]
    F --> G[Queue chunks for local inference]
    G --> H[Validate model findings against original fields]
    H --> I[Redact tokens or block unsafe findings]
    I --> J[Validate output and run final secret scan]
    J --> K[Release one complete sanitized message]
    D -. Unsupported content or error .-> X[Block with safe error]
    G -. Timeout, queue overflow, or worker failure .-> X
    H -. Invalid or ambiguous findings .-> X
    I -. Password or private key .-> X
    J -. Validation failure .-> X
```

Secrets Only checks supported upstream-to-client messages, including tool results and other supported protocol messages. The wrapper scans decoded fields such as `content` and `structuredContent` before chunking. Each chunk keeps a source path and offsets so findings can be checked against the original text. API keys, tokens, and JWTs are redacted when safe. Passwords, private keys, unsupported content, and findings that cannot be safely handled block the message.

The wrapper buffers the complete message until all checks pass. A failure must not release partial content or switch to Original. Original requires explicit confirmation and skips scanning and inference. See [proxy and deterministic protection](MCP_SHIELD_ACTION_PLAN.md#2-build-the-proxy-and-deterministic-protection) and [large response processing](MCP_SHIELD_ACTION_PLAN.md#3-process-large-responses-within-fixed-limits).

### Local LLM sandbox

```mermaid
flowchart LR
    subgraph Host[User's machine]
        W1[Wrapper for server A]
        W2[Wrapper for server B]
        Launcher[Sandbox launcher]
        File[Verified GGUF model]
        subgraph Sandbox[OS-confined worker process]
            IPC[Authenticated, bounded local IPC]
            Runtime[node-llama-cpp runtime]
            LLM[One loaded local model]
            IPC --> Runtime --> LLM
        end
        W1 <-->|Chunks and structured findings| IPC
        W2 <-->|Chunks and structured findings| IPC
        Launcher -->|Confine before model load| Sandbox
        File -->|Controlled model access| Runtime
    end
    Download[Separate model downloader] -->|Explicitly approved provisioning| File
    Internet[Network] -.-|Worker network access denied| Sandbox
```

The planned sandbox confines the inference worker at the operating-system level before it parses or loads a GGUF file. The worker receives response chunks over authenticated private local IPC and returns structured findings. The wrapper validates those findings before using them. Multiple wrappers share one worker per user, with one active inference and up to eight waiting responses. Each chunk gets a fresh inference context.

The isolation target includes denied network access, restricted filesystem access and process creation, bounded memory and scratch space, an allowlisted environment, and explicitly inherited file descriptors. Linux namespaces and seccomp are starting points; the exact controls must be proven on a supported host. The worker must not execute model-generated tools. Model downloads use a separate, endpoint-restricted provisioner and require user approval; offline inference itself does not need network access.

Before Secrets Only can use a model, the exact artifact must pass runtime and sandbox validation and a separate synthetic detection benchmark. If the sandbox is unavailable, the model changes, or the worker fails, protected traffic is blocked until the applicable checks pass again. These are planned guarantees, not current verified properties. See [worker isolation](MCP_SHIELD_ACTION_PLAN.md#1-establish-the-package-and-prove-the-worker-can-be-isolated), [model operations](MCP_SHIELD_ACTION_PLAN.md#4-add-the-gguf-worker-and-model-operations), and [security verification](MCP_SHIELD_ACTION_PLAN.md#7-verify-the-release-and-package-it).

## Use MCP Shield

These instructions describe the planned v0.1.0 alpha. Run the commands after the project publishes that version to npm.

### Before you start

- Use a platform listed as supported in the release notes and install the release's required Node.js version and npm.
- In Claude Code, Codex, or Cursor, configure and test a local MCP server that your client starts with a command. This is a STDIO server. An MCP server configured with a remote URL is outside alpha coverage.
- Have an internet connection if you will download a model from Hugging Face, or have a single local `.gguf` file ready. Setup checks whether your machine has enough memory and disk space. The detection model runs locally after provisioning.

### Install and set up your client

Install the CLI and confirm that it opens.

```sh
npm install -g mcp-shield@0.1.0
mcp-shield --help
```

Preview setup, then run it interactively.

```sh
mcp-shield init --dry-run
mcp-shield init
```

1. Review the dry-run output. It shows which entries would be wrapped without downloading a model, writing settings, or changing client configs.
2. Choose a verified model from the Hugging Face catalog. Review its license and resource requirements before approving the download. If you already have a GGUF file, follow the local model steps below.
3. Select the clients and local servers you want to wrap. Choose **Secrets Only** to enable credential filtering. The selected privacy mode applies to all wrapped servers.
4. Review the masked configuration preview and confirm the changes. MCP Shield backs up affected configurations before applying the changes. If setup is cancelled or validation fails, the client configurations stay as they were.
5. Restart each selected client. Use it normally and run a tool on a wrapped server to establish a connection.

To limit setup to one client, pass `--clients claude`, `--clients codex`, or `--clients cursor`. To select more than one, use a comma-separated list such as `--clients claude,codex`. For example, preview a Secrets Only setup for Codex.

```sh
mcp-shield init --clients codex --policy secrets-only --dry-run
```

### Verify coverage and use your MCP tools

```sh
mcp-shield status
mcp-shield policy status
mcp-shield logs --tail 10
```

The current `status` command reads only MCP Shield's persisted settings and model registry. It reports missing or invalid files without showing their contents. Configured policy mode does not mean that protection is active in a running client. Client coverage, observed connections, model validation and readiness, and production isolation are reported as unobserved or unverified because those checks are not implemented.

Continue calling MCP tools through your client. In Secrets Only, a recognized API token can appear as `[REDACTED]` in the result. A detected password or private key blocks the response. MCP Shield checks large responses in chunks and releases a result only after checking the complete response. To try this safely, call a test server that returns a synthetic credential and check the redaction or block event in the metadata-only log.

Use `mcp-shield status --json` for the same allowlisted status projection in JSON. Logs and policy status commands are not implemented yet.

### Change privacy mode

Choose Original only when you intend to send wrapped MCP responses through unfiltered. Read the warning and confirm in the terminal. The setting persists across restarts, applies to all wrapped servers, and is shown as `UNFILTERED`.

```sh
mcp-shield policy use original
```

To revoke Original immediately, switch back to Secrets Only. This command works without interactive confirmation. Protected responses stay blocked while a qualified detector is unavailable.

```sh
mcp-shield policy use secrets-only
mcp-shield policy status
```

### Use your own GGUF model

Supply your local file during setup. Replace the example path with the path to your file.

```sh
mcp-shield init --model-path "$HOME/models/local-model.gguf" --clients codex --policy secrets-only
```

To qualify a model before setup or a switch, import it under a name, validate it, and run the built-in synthetic benchmark.

```sh
mcp-shield models import "$HOME/models/local-model.gguf" --name local-model
mcp-shield models validate local-model
mcp-shield models benchmark local-model
```

Import references the existing file by default. Add `--copy` to the import command if you want MCP Shield to manage a separate cache copy. Validation checks whether the artifact can run in the isolated worker. The benchmark checks whether it detects credentials on synthetic test cases. Both must pass for Secrets Only. If setup stopped because the model needed qualification, run setup again after both checks pass. If your clients are already wrapped, activate the qualified model with `mcp-shield models use local-model`.

### Install, switch, or remove a catalog model

Run `mcp-shield models list` to see the available catalog IDs and locally registered models. Replace `MODEL_ID` with an eligible catalog ID from that list.

```sh
mcp-shield models install MODEL_ID
mcp-shield models validate MODEL_ID
mcp-shield models benchmark MODEL_ID
mcp-shield models use MODEL_ID
```

The install command downloads and verifies the model. The use command activates it after the required checks pass. To remove an unused model, run `mcp-shield models remove MODEL_ID`. Switch away from the model first if it is active. Removing a model that references a local file preserves the original file.

### Troubleshoot

Start with `mcp-shield doctor` and `mcp-shield logs --tail 10`.

| If you see | What to check |
| --- | --- |
| A server is missing or coverage is partial | Check that the server is configured as local STDIO and that you selected it during setup. Remote MCP entries remain outside coverage. |
| A server is wrapped but has no observed connection | Restart the client, make a tool call on that server, and check status again. |
| The client reports a blocked response | Check the reason in the log. For an unsupported or oversized response, request a smaller result or a supported text or structured format from the tool. For a credential block, remove the credential from the upstream data. |
| Model validation fails | Run `mcp-shield models validate` for the active model and read the reported runtime, fingerprint, or sandbox issue. Revalidate a changed file and rerun its benchmark before activation. |
| Status shows `UNFILTERED` | Original mode is active. To resume filtering, use `mcp-shield policy use secrets-only` with a qualified model. |

### Restore client settings and uninstall

Transactional setup and restore are not implemented yet. The current restore work includes a read-only, in-memory planner and recovery decision helper for synthetic JSON only. The recovery helper can classify an interrupted batch from a supplied synthetic journal snapshot and current in-memory entries; it does not persist or load journals, discover or read client configs, write files, create backups, or apply changes. Its `planned` result means only that a candidate was computed; conflicts may remain, and it is not approval to apply. The full candidate is private in-memory config data and must never be logged, serialized, displayed, or included in diagnostics. Use the safe projection, which contains only ordinals, statuses, counts, or fixed refusal codes. Run the fixtures with `npm run build && npm run manual:restore-preview && npm run manual:recovery-decision`. I02 remains open.

```sh
# Planned interface; not currently available
mcp-shield restore --clients claude,codex,cursor
```

The command above documents the intended interface only. Do not use it as an available workflow. Durable batch journaling, file replacement, user confirmation, client selection and live acceptance remain outstanding. The synthetic in-memory recovery decision is not durable backup, atomic replacement, or real recovery.

```sh
npm uninstall -g mcp-shield
```

## Develop

### Preview one JSON MCP config file

The read-only preview accepts one explicit local JSON file path:

```sh
mcp-shield preview ./project/.mcp.json
```

It reads only a regular file of at most 1 MiB, refuses a final-component symlink, and emits only a JSON array of one-based ordinals and transport classes. It does not discover config files, expand globs, read stdin, follow URLs, connect to servers, or write/migrate configuration. Quote shell metacharacters when you intend them to be literal path characters. The recognized layout is a top-level `mcpServers` object; entries with a command and no URL are classified `local-stdio`, documented remote types are `remote-unsupported`, and unknown or conflicting entries are `unsupported`. Unknown layouts fail with one fixed generic error.

The loader depends on runtime `O_NOFOLLOW` and `O_NONBLOCK` filesystem flags. The documented and tested target for this slice is Linux x64 with Node 24; platforms without those flags fail closed. The path is opened once and read through that handle, capped at 1 MiB plus one detection byte. This is a preview only: it does not establish client version, scope, precedence, approvals, or effective server availability. In particular, Claude Code's project-nested entries in `~/.claude.json` need an explicit project-selection design and are unsupported here.

Read the [action plan](MCP_SHIELD_ACTION_PLAN.md) for task order and acceptance criteria. Agents should start with [AGENT.md](AGENT.md).

For the bounded Linux x64 worker capability check and its fail-closed result, see the [worker confinement preflight runbook](docs/worker-confinement-preflight.md).

Clone the repository to work on the project today.

```sh
git clone https://github.com/xsodus/mcp-shield.git
cd mcp-shield
```

The stack uses TypeScript on Node.js, Commander.js for the CLI, and the MCP SDK for STDIO; `node-llama-cpp` is planned for local GGUF inference. Use the Node.js major pinned in `.nvmrc`. The table shows where the implementation will live.

| Path | Responsibility |
| --- | --- |
| `src/cli` and `src/integrations` | Commands, client discovery, config migration, and restore |
| `src/proxy` and `src/policy` | STDIO transport and privacy mode routing |
| `src/scanner`, `src/chunking`, and `src/sanitizer` | Secret detection, bounded chunk analysis, and response sanitization |
| `src/inference` and `src/storage` | Sandboxed inference, model lifecycle, and persistent state |
| `tests` and `benchmarks` | Automated checks and synthetic Thai and English fixtures |

Once the package scaffold and test scripts land, run the same checks used by pull request CI.

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run test:pack-smoke
```

Build before running end-to-end tests and the package smoke check because they invoke the compiled CLI. `npm run test:pack-smoke` packs the current build, installs it in a disposable prefix, and exercises the installed CLI with a synthetic STDIO fixture. It uses no client accounts, model downloads, or credentials. This smoke check is narrower than the release checklist, which also requires setup/restore checks, live client acceptance, real worker isolation, and model benchmarks on a supported Linux host.
