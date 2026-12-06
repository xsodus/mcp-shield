# Offline scorer evidence

All observations below are deterministic synthetic fixtures. They are not model accuracy measurements.

## Exact-head local evidence

At exact source head `33e8c5536abfd9ef56ec0c1f46fccbbd51403474`:

- `npm test -- --run tests/benchmark-score.test.ts` — passed, 3 tests.
- `npm run typecheck` — passed.
- `npm run lint` — passed.
- The same manual scorer command ran successfully at that head; it reported synthetic counts: en/api-key 1/0/0 TP/FP/FN, mixed/password 1/1/0, th/token 0/0/1; one clean row, zero clean false positives; one protected blocked outcome among four rows.

## Built artifact evidence

- `npm run build` — passed.
- `node dist/cli/index.js --help` — passed and printed CLI help. The scorer is a standalone `.mjs` benchmark utility and is not wired into the production CLI. This smoke check says nothing about inference, containment, or model quality.
