# Held-out mode comparison

This benchmark-only entry point compares the frozen `heldout-v1` corpus across
Rules-only, the existing Ollama path, and the experimental Candidate-ID path.
It does not change production policy, shipped modes, or the corpus.

Run the hermetic fixture path after building:

```sh
npm run build
node benchmarks/synthetic-v1/heldout-comparison.mjs --mock /tmp/heldout-comparison.json
```

The mock report uses a label-independent canned in-process oracle that returns
preserve/no-findings verdicts (including the valid no-candidate case) and is
explicitly `fixtureOnly`; it is not model accuracy. Each arm receives the same
two seeded shuffled phases and each case runs independently. The Ollama
boundary receives bounded preprocessed field data and a generated source ID;
it is not a claim that raw source values never reach the trusted local model.
The Candidate-ID boundary receives only an opaque field ID, masked text, and
opaque candidate IDs. No labels, gold spans, fixture IDs, prompts, or source
values cross the Candidate-ID classifier boundary. Reports contain aggregate
fixed outcomes only: exact action, synthetic exposure, policy blocks,
false-policy blocks, operational blocks, harness failures, and wrapper/harness
wall-time percentiles. Daemon CPU and peak RAM are not measured.

An opt-in real run uses the same corpus and fixed local preflight:

```sh
node benchmarks/synthetic-v1/heldout-comparison.mjs --real --local-only /tmp/heldout-real.json
```

It requires an already-installed `qwen2.5:1.5b` with pinned digest
`65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b`, explicit
local-only assurance (the explicit `--local-only` opt-in), and literal `127.0.0.1:11434`; it never downloads or
accepts a remote endpoint. Readiness failure yields `UNAVAILABLE` with
`metrics: null`; malformed, timed-out, or incomplete arms yield `INCOMPLETE`
with comparison metrics suppressed. Timing is in-process wrapper plus local
adapter/model elapsed time, not STDIO round-trip; daemon CPU/RAM are not
measured. No real run was performed in this change. The 120 rows come from 12
template families and are not independent production scenarios.
