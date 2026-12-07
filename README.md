# MCP Shield

MCP Shield is a CLI project for protecting credentials in responses from local MCP STDIO servers. It is designed to wrap servers configured in Claude Code, Codex, and Cursor while keeping the client's existing AI provider connection.

**Project status.** The CLI package, persisted Rules-only mode, and deterministic protection path for the currently supported wrapped local STDIO fields are implemented and covered by synthetic checks. An explicit Rules + Ollama wrapper path now exists behind owner-selected model, digest, and local-only assurance settings; it remains synthetic-tested and not production-qualified. Rules-only can miss secrets, and held-out quality/resource gates remain planned. The current `status` command reports only persisted settings and model registry classifications. Follow the [action plan](MCP_SHIELD_ACTION_PLAN.md) for the current scope and gates.

The repository includes a Linux x64 package smoke check for the built CLI. It does not establish protection, client integration, Ollama quality, or OS confinement. HTTP MCP is outside the protected boundary; Slack acceptance remains a later read-only test with synthetic data in an App-approved channel.

## Privacy modes

- **Rules-only** is the default MVP mode. It checks supported wrapped STDIO fields with local deterministic rules: known signatures, contextual key names, and cautious entropy hints. It redacts known spans, blocks detected passwords and private keys, and fails closed on processing errors. It can miss secrets; misses are acknowledged.
- **Rules + Ollama** is explicit opt-in. It keeps the same rules and asks the user's local Ollama at `127.0.0.1:11434` for contextual findings. Findings must be structured and verified against source spans. No tools, proxies, redirects, remote or cloud models are allowed. Requests are bounded, payloads never enter logs, and unavailable, timed-out, or invalid results fail closed without silently downgrading or releasing raw output. Ollama is trusted local software, not OS confinement.
- **Original** is legacy and unprotected. It is outside the two MVP modes and is never a fallback.

Coverage is limited to wrapped STDIO traffic. Remote MCP, native file reads, terminal output, and prompts are outside that coverage.

### Planned Rules-only acceptance fixtures

Rules-only acceptance will use synthetic positive and negative fixtures for npm access tokens, AWS credentials, Azure credentials, Anthropic (Claude) API keys, and OpenAI (GPT) API keys. Each family will include placeholders and look-alike IDs or hashes. AWS access key IDs are identifiers by themselves; AWS secret access keys and session tokens require assignment or field context. Generic-shaped Azure values likewise require context, including service-principal client secrets, storage keys, and supported SAS signature values. Provider words alone and blind entropy are insufficient. GPT refers to OpenAI API keys, not ChatGPT login/session credentials or subscriptions; Claude refers to Anthropic API keys. These fixtures are planned acceptance coverage, not shipped detection or live-key validation.

## Planned architecture

The diagrams describe the planned MVP, not shipped behavior. Rules-only needs no Ollama. Rules + Ollama uses a user-installed local service at `127.0.0.1:11434`; neither mode claims OS confinement or verified no-egress behavior.

### Where MCP Shield sits

```mermaid
flowchart LR
    User[User] --> Client[Claude Code, Codex, or Cursor]
    Client <-->|Existing provider connection| Provider[Client's AI provider]
    Client <-->|MCP over STDIO| Wrapper[MCP Shield wrapper]
    Wrapper <-->|MCP over STDIO| Server[Local MCP server]
    Server <--> Data[Server's data sources]
    CLI[MCP Shield CLI] -->|Configure and restore| Config[Client configuration]
    Config -.->|Starts wrapper for selected server| Wrapper
    CLI --> State[Per-user settings, model records, backups, and audit events]
    Wrapper --> State
```

The client starts the wrapper in place of a selected local STDIO server. The wrapper starts that server and forwards MCP messages between the two. The client keeps its existing AI provider connection. Rules run locally; the optional Ollama detector is separate and does not replace the client's AI provider.

Only traffic through a wrapped server passes through MCP Shield. Other local servers, remote MCP servers, native file reads, terminal output, and user prompts remain outside its coverage.

### How a protected response is processed

```mermaid
flowchart TD
    A[Upstream server message] --> B[Bound and parse MCP frame]
    B --> C{Privacy mode snapshot}
    C -->|Original legacy| O[Forward unfiltered]
    C -->|Rules-only| D[Check supported message and decoded fields]
    C -->|Rules + Ollama| D
    D --> E[Scan complete fields with rules and entropy checks]
    E --> F{Rules + Ollama enabled?}
    F -->|No| I[Redact known spans or block unsafe findings]
    F -->|Yes| G[Send bounded request to loopback Ollama]
    G --> H[Validate structured findings against source spans]
    H --> I
    I --> J[Validate output and run final secret scan]
    J --> K[Release one complete sanitized message]
    D -. Unsupported content or error .-> X[Block with safe error]
    G -. Unavailable, timeout, or invalid result .-> X
    H -. Invalid or ambiguous findings .-> X
    I -. Password or private key .-> X
    J -. Validation failure .-> X
```

Rules-only checks supported upstream-to-client messages, including tool results and other supported protocol messages. The wrapper scans decoded fields such as `content` and supported structured fields. Known API keys, tokens, and JWTs are redacted when safe. Passwords, private keys, unsupported content, and findings that cannot be safely handled block the message. Rules can miss secrets.

Rules + Ollama applies the same rules, then sends only bounded requests to the fixed loopback endpoint. Findings must be structured and map to source spans. Ollama failure never silently downgrades or releases raw output. Original is legacy and unprotected. The wrapper buffers the complete message until all checks pass.

### Optional local Ollama

```mermaid
flowchart LR
    Wrapper[MCP Shield wrapper] --> Rules[Local deterministic rules]
    Rules -->|Optional contextual request| Ollama[User-installed Ollama\n127.0.0.1:11434]
    Ollama --> Findings[Structured findings]
    Findings --> Verify[Source-span verification]
    Verify --> Decision[Redact or block]
```

Ollama is trusted local software, not an OS sandbox. For local-only operation, set `OLLAMA_NO_CLOUD=1` before restarting Ollama and verify its listener is loopback-only. See the [Ollama cloud FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features). Rules-only does not require Ollama. No verified no-egress or confinement claim is made.

The internal rich `requestBoundFindings` orchestration seam is now used by the opt-in wrapper path. It requires an owner-selected authorized model identity, targets only the literal `http://127.0.0.1:11434/api/chat` endpoint, sends bounded JSON-schema requests with `stream:false` and no tools, rejects recognized cloud selectors, pre-scans each complete supported field, and fails closed on timeout, oversized, non-JSON, schema-invalid, or out-of-bounds findings. Readiness probes the fixed `/api/tags` inventory before any field is sent. It sends only a structured redacted field with a generated source ID; the rich response requires an exact matched-text claim and is bound back to that complete field before a final deterministic reread. Only recognized deterministic values are pre-redacted; unknown secrets may still reach the trusted local Ollama process. Unsupported or oversized shapes are blocked rather than chunked. Model discovery and setup are not performed; users remain responsible for disabling Ollama cloud features and verifying the local daemon/model configuration. Neither adapter options nor an HTTP response prove OS-level network isolation, no-egress, or confinement. See the official [chat API](https://docs.ollama.com/api/chat) and [model list API](https://docs.ollama.com/api/tags).

The readiness foundation performs a bounded fixed `GET /api/tags` probe with no field data, requires explicit local-only operator assurance, and matches one exact installed canonical model name (prefer an explicit `name:tag`, exactly as returned by Ollama) and digest with local GGUF metadata. Digests must be lowercase hexadecimal SHA-256 with either the documented `sha256:` prefix or no prefix, and the configured form is canonicalized only for that prefix. It rejects cloud selectors, ambiguous or changed inventories, and never pulls a model. Set `OLLAMA_NO_CLOUD=1`, restart Ollama, and verify that it listens only on `127.0.0.1:11434` before opting in. MCP Shield cannot attest daemon OS confinement or no-egress behavior, and a pinned digest does not make a local daemon trustworthy.

The bounded real-daemon pilot is a separate operator handoff, not a CI or qualification gate. After installing a local model yourself, run `npm run pilot:ollama -- <model> <full-digest> --local-only`; it uses a fixed synthetic English/Thai/mixed corpus through the built CLI and local STDIO wrapper, with fresh temporary state, fixed loopback endpoint, bounded runtime/output, and no model setup. Missing or refused readiness reports `UNAVAILABLE` with no metrics. See [the Ollama pilot handoff](docs/ollama-pilot.md) for limits, cleanup, and the distinction between wrapper timing and unmeasured daemon resources.

For the App-machine handoff, see the [App-machine validation checklist](docs/app-machine-checklist.md). Hosted Windows package/STDIO smoke is already covered by CI; the remaining optional machine action is the pinned two-case targeted local-Ollama replay only if it has not already run on another compatible host. Slack acceptance and the future held-out benchmark are separate tracks.

## Use MCP Shield

These instructions describe the planned v0.1.0 alpha. Run the commands after the project publishes that version to npm.

### Before you start

- Use a platform listed as supported in the release notes and install the release's required Node.js version and npm.
- In Claude Code, Codex, or Cursor, configure and test a local MCP server that your client starts with a command. This is a STDIO server. An MCP server configured with a remote URL is outside alpha coverage.
- For Rules + Ollama, install and configure Ollama locally and verify the selected model is served only on `127.0.0.1:11434`. MCP Shield does not download models or use cloud inference. Local Ollama settings and verification limits are documented in the action plan.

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

1. Review the dry-run output. It shows which entries would be wrapped without writing settings or changing client configs.
2. Select the clients and local servers you want to wrap. Choose Rules-only by default, or explicitly opt into Rules + Ollama after verifying the loopback-only local service.
3. Review the masked configuration preview and confirm the changes. MCP Shield backs up affected configurations before applying the changes. If setup is cancelled or validation fails, the client configurations stay as they were.
4. Restart each selected client. Use it normally and run a tool on a wrapped server to establish a connection.

To limit setup to one client, pass `--clients claude`, `--clients codex`, or `--clients cursor`. To select more than one, use a comma-separated list such as `--clients claude,codex`. For example, preview a Rules-only setup for Codex.

```sh
mcp-shield init --clients codex --policy rules-only --dry-run
```

### Verify coverage and use your MCP tools

```sh
mcp-shield status
```

The current `status` command reads only MCP Shield's persisted settings and model registry. It reports missing or invalid files without showing their contents. Configured policy mode does not mean that protection is active in a running client. Client coverage, observed connections, model validation and readiness, and production isolation are reported as unobserved or unverified because those checks are not implemented.

Continue calling local STDIO MCP tools through your client. Rules-only can redact recognized spans and blocks detected passwords, private keys, or processing failures on the supported response shapes. Check synthetic fixtures and metadata-only events; no production-qualification claim is made.

Use `mcp-shield status --json` for the same allowlisted status projection in JSON. Logs, doctor, and policy status workflows are planned and not available.

### Change privacy mode

Original remains a legacy unprotected mode outside the MVP. It is never selected automatically and never serves as a fallback.

The existing legacy Original path requires explicit confirmation and a clear warning that unfiltered secrets and personal information may reach the client and its AI provider. It is not an MVP workflow.

Protected modes fail closed when processing cannot be completed. Rules + Ollama never silently downgrades to Rules-only.

### Deferred GGUF worker work

The former GGUF import, validation, catalog, and worker-confinement workflow is deferred. It is retained in the repository as historical scaffold and evidence, but is not part of the MVP and must not be treated as verified or as a fallback for Rules + Ollama.

Any future GGUF qualification must remain separately gated by confinement, offline inference, and held-out synthetic benchmarks.

### Troubleshoot

Status is currently the only implemented diagnostic surface; `doctor` and `logs` remain planned.

| If you see | What to check |
| --- | --- |
| A server is missing or coverage is partial | Check that the server is configured as local STDIO and that you selected it during setup. Remote MCP entries remain outside coverage. |
| A server is wrapped but has no observed connection | Restart the client, make a tool call on that server, and check status again. |
| The client reports a blocked response | After protection is implemented, inspect the sanitized reason and request a smaller result or supported text/structured format. For a credential block, remove the credential from the upstream data. |
| Ollama is unavailable or returns invalid findings | Keep the response blocked, verify the loopback-only Ollama endpoint and bounded request settings, and retry explicitly. There is no silent rules-only downgrade. |
| An unavailable planned workflow is requested | Use the implemented `mcp-shield status` projection. Specifically, `policy status`, `doctor`, and logs are not supported; future setup and model lifecycle workflows are planned. |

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

The stack uses TypeScript on Node.js, Commander.js for the CLI, and the MCP SDK for STDIO. Ollama is an optional external local service for the opt-in contextual mode. Use the Node.js major pinned in `.nvmrc`.

| Path | Responsibility |
| --- | --- |
| `src/cli` and `src/integrations` | Commands, client discovery, config migration, and restore |
| `src/proxy` and `src/policy` | STDIO transport and privacy mode routing |
| `src/scanner`, `src/chunking`, and `src/sanitizer` | Secret detection, bounded chunk analysis, and response sanitization |
| `src/inference` and `src/storage` | Deferred worker/model lifecycle and persistent state |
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
