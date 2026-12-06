# Offline scorer verification

These checks use deterministic synthetic observations only; they are not model accuracy measurements. Verification is recorded at the final pushed source head in PR #21's `## Manual verification` section.

## Exact-head local checks

- `npm run lint` — passed.
- `npm run typecheck` — passed.
- `npm test` — 14 files, 84 tests passed.
- `npm run build` — passed.
- `npm run test:e2e` — 18 tests passed.
- `node benchmarks/synthetic-v1/score.mjs benchmarks/synthetic-v1/observations.sample.json` — passed; explicitly labeled synthetic. Counts: en/api-key TP/FP/FN 1/0/0; mixed/password 1/1/0; th/token 0/0/1. One clean row, zero clean false positives; one blocked and zero failed protected outcomes across four rows.
- `node dist/cli/index.js --help` — built CLI smoke check passed.

The scorer remains a standalone fixture utility and is not wired into production inference or the CLI.
