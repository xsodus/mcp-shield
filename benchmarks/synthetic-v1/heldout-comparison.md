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

An optional real-daemon follow-up must use the preconfigured local
`qwen2.5:1.5b` and pinned digest already documented by the guarded targeted
runner. It must not install, download, accept a remote endpoint, or use live
data. This PR does not run real inference; no real-model accuracy or timing is
claimed. The 120 rows come from 12 template families and are not independent
production scenarios.

The real-daemon comparison entry point is intentionally not exposed yet. A
future implementation must provide a dedicated Candidate-ID verdict adapter
with a system instruction and complete opaque-ID verdicts; the existing
credential-span detector is not sufficient. Until then, use only `--mock`.
