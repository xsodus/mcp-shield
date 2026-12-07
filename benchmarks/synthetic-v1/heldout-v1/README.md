# Held-out synthetic corpus v1

This directory is a versioned, fixture-only evaluation corpus for a future
comparison of Rules-only, the existing Ollama path, and candidate-ID + Ollama.
It is intentionally separate from the frozen ten-case synthetic suite and does
not change runtime policy, prompts, or detector patterns.

The corpus contains 120 deterministic rows generated from 12 neutral template
groups (five redaction families, two block families, and five preserve-control
families), with three languages and several contextual phrasings. It has 40
English, 40 Thai, and 40 mixed-language rows; each language has 15 expected
redactions, 10 expected blocks, and 15 preserve controls. Families include
clearly synthetic npm, AWS secret, Azure secret, Anthropic/Claude, OpenAI/GPT,
password, private-key, AWS access key-ID, look-alike hash, placeholder, clean,
and near-miss controls. All values are synthetic markers; none are live
credentials.

`generate.mjs` is the sole deterministic generator and refuses to overwrite an
existing output (`wx`). `validate.mjs` verifies the frozen metadata, counts,
unique IDs, label-free raw text, whole UTF-16 spans, policy-exact value spans,
the checked-in raw JSON SHA-256, and byte-for-byte reproducibility. Run:

```sh
node benchmarks/synthetic-v1/heldout-v1/validate.mjs
```

Labels and text are frozen before any comparison runner is implemented. Case
IDs, family names, expected actions, fixture announcements, and gold labels do
not occur in candidate-visible text. No
case is tuned from model output. A future runner must keep this corpus held out
from discovery/prompt tuning, report exact actions separately from operational
blocks or harness failures, and avoid claiming model accuracy from canned
responses. No external model call, Slack data, or real-user content is part of
this corpus PR.
