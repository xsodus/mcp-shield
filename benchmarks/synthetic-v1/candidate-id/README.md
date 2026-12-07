# Candidate-ID experiment

This is a hermetic research harness, not a shipped policy or CLI mode. After a
build, run:

```sh
node benchmarks/synthetic-v1/candidate-id-experiment.mjs
node benchmarks/synthetic-v1/candidate-id-experiment.mjs /tmp/candidate-id-report.json
```

The trial is frozen to ten checked-in synthetic cases spanning English, Thai,
mixed text, clean forms, redaction, and deterministic blocking. It compares:

- the existing built Rules-only policy;
- a comparable fixture-span oracle after deterministic preflight; and
- deterministic candidate enumeration followed by a strict canned classifier
  that sees only bounded text with candidate values replaced by per-field opaque
  IDs.

Candidate IDs are stable only within one field. The classifier receives no
coordinates or source values. Its fixed schema requires exactly one
`redact`/`preserve` verdict for every generated ID. Missing, duplicate,
unknown, malformed, conflicting, or capped results become an operational
`blocked-by-error` outcome and are never counted as a clean release or correct
detection. Deterministic Rules-only redactions and blocks happen first and
cannot be weakened by candidate results.

The report contains IDs, counts, actions, candidate counts, candidate-recall
ceiling, and harness-process timing only. It contains no fixture text, source
values, prompts, or model claims. Candidate recall ceiling is the reachable
annotated gold span count divided by all annotated gold spans under exact
UTF-16 start/end equality; the report breaks this down by language and
expected-action stratum, and separately reports spans still unresolved after
Rules-only preflight. The pinned `en-custom-credential-2` case is an existing
checked-in coverage-only case where Rules-only releases the annotated custom
credential; it is not a newly invented payload. A candidate-free secret cannot
be recovered by the classifier.

The current frozen `fixtures.json` byte SHA-256 is
`41bb28285e52e9986c184507cfca4ca155c3cb3ce3ddc4bf2ce506455b42c1e8`. On that
set, Rules-only and the candidate-ID canned path each have 8/10 exact actions;
Rules-only exposes the one coverage-only custom credential, while the
candidate path prevents that synthetic exposure but still does not claim the
expected block action. The gold-span comparator is an omniscient upper bound,
not an existing model algorithm, and scores 10/10. The password fixture's
scanner exception has no typed owned signal, so it is reported as an
operational unknown rather than a confirmed policy block.

The canned paths are not model accuracy, Ollama latency, production isolation,
or a qualification result. A later real-model follow-up must use an approved
local Ollama daemon, preserve this frozen case set, keep a held-out set that is
not used to tune enumeration or prompts, and report real transport/model
failures separately. It must not overwrite historical evidence; use a new
versioned output path. No model, network, Slack, or external setup is used by
this experiment.
