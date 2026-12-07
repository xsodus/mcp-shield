# Held-out mode comparison

This benchmark-only entry point compares the frozen `heldout-v1` corpus across
Rules-only, the existing Ollama path, and the experimental Candidate-ID path.
It does not change production policy, shipped modes, or the corpus.

Run the hermetic fixture path after building:

```sh
npm run build
node benchmarks/synthetic-v1/heldout-comparison.mjs --mock /tmp/heldout-comparison.json
```

The mock report uses a canned in-process oracle and is explicitly
`fixtureOnly`; it is not model accuracy. Each arm receives the same two seeded
shuffled phases and each case runs independently. The Ollama boundary receives
only the bounded supported field and generated source ID. The Candidate-ID
boundary receives only an opaque field ID, masked text, and opaque candidate
IDs. No labels, gold spans, fixture IDs, prompts, or source values cross either
boundary. Reports contain aggregate fixed outcomes only: exact action,
synthetic exposure, false blocks, operational blocks, harness failures, and
wrapper/harness wall-time percentiles. Daemon CPU and peak RAM are not measured.

An optional real-daemon follow-up must use the preconfigured local
`qwen2.5:1.5b` and pinned digest already documented by the guarded targeted
runner. It must not install, download, accept a remote endpoint, or use live
data. This PR does not run real inference; no real-model accuracy or timing is
claimed. The 120 rows come from 12 template families and are not independent
production scenarios.
