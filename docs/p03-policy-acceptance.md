# P03 policy acceptance snapshot

This is a bounded acceptance map for the currently implemented policy guard. It is fixture evidence, not completion of P03 or client acceptance.

| Behavior | Current evidence | Remaining acceptance |
| --- | --- | --- |
| Settings are validated before an upstream starts; malformed settings fail closed with a recovery diagnostic. | `tests/e2e/cli.e2e.mjs` (“wrapper refuses corrupt settings before starting the upstream server”); `npm run manual:p03`. | Recoverable invalid settings must still prevent every protected release path as the pipeline grows. |
| An Original transition without an interactive terminal fails and does not create settings. | `tests/e2e/cli.e2e.mjs` (“compiled wrapper routes the same tool result under both policies”); `npm run manual:p03`. | Exercise the informed confirmation prompt and refusal path on a real interactive terminal. |
| Persisted Original without its confirmation marker fails before forwarding; confirmed Original passes its response through. | `tests/e2e/cli.e2e.mjs`; `npm run manual:p03` checks the unconfirmed fail-closed case. | Preserve the final confirmation and settings-lock guard as more response paths are added. |
| A response is blocked when the current mode differs from its accepted request mode, in either transition direction. | The two `pending <mode> request blocks when policy changes` cases in `tests/e2e/cli.e2e.mjs`. | Add a built-wrapper multi-request concurrency fixture that proves per-request snapshots while requests overlap; current transition tests each hold one request. |
| Switching back to Secrets Only clears the persisted Original confirmation. | `tests/e2e/cli.e2e.mjs` Original-to-Secrets-Only pending case. | Verify a successful Secrets Only activation only after the selected model passes live activation checks. |
| Original status and bypass accounting. | Not covered by this slice. | Verify the `UNFILTERED` status display and separate bypassed-response count. |

P03 remains open. Live model qualification, interactive prompt acceptance, concurrent request snapshots under configuration change, status and bypass accounting, and the remaining protected-failure cases still require evidence. No live model, client profile, Slack data, or credentials are used here.
