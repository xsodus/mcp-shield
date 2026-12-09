# Directional character n-gram policy smoke

Status: historical directional evidence only; not a release gate or quality
claim. Recorded 2026-12-09 from an isolated Windows run.

## Scope and provenance

The exercise compared the shipped deterministic Rules-only response inspection
with an isolated character 3–5-gram logistic postprocessor. The inspected path
used built `dist/policy/response.js` and complete synthetic `tools/call`
responses. The worker reported that its local checkout was commit
`3357cc4ab4961ffda40f2885401c529cf16fdc33`; this records the reported checkout
identity only and does not claim that `dist` was rebuilt from that commit here.

The corpus contained 14 synthetic English, Thai, and mixed-language cases,
including 9 expected sensitive occurrences and 6 wholly benign cases. No raw
sample values, credentials, model weights, or attack content are included in
this report.

## Observed directional results

| Path | Sensitive occurrences masked | Residual | Benign incorrect masks | Benign blocks |
| --- | ---: | ---: | ---: | ---: |
| Rules-only | 3/9 | 6 | 0 | 0 |
| Rules plus isolated character 3–5-gram postprocessor | 8/9 | 1 | 0 | 0 |

The isolated postprocessor identified 10 candidate occurrences and applied 5
adapter masks. These counts are descriptive for this small synthetic smoke;
they are not model accuracy, production recall, or a qualification benchmark.

A read-only diagnostic rerun confirmed that the locator proposed the sole
remaining sensitive occurrence and the classifier voted to keep it. The
residual breakdown was zero missed by the locator and one kept by the
classifier. This does not establish production behavior.

## Material limitations

- The locator was hard-coded to synthetic fixture-specific prefixes.
- Classifier weights were re-fit from the previous training corpus with a fixed
  0.5 threshold; an exact calibrated benchmark artifact was not loaded.
- The prior 100% candidate-only result does not transfer to this experiment.
- There was no installed CLI/STDIO end-to-end run, Ollama inference, Slack
  test, production integration, or real data.
- The report does not establish safety, generalization, latency, or resource
  behavior.

## Follow-up before any product decision

Run a separate experiment with ordinary source-bound locator coverage, frozen
calibration/model artifacts, genuinely independent complete MCP response cases,
and verified end-to-end STDIO. Score false masks, missed candidates,
fail-closed behavior, and benign changes independently. Keep the candidate
postprocessor outside shipped runtime paths until that evidence and review are
complete.
