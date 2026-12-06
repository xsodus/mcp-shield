---
name: mcp-shield-development
description: Implement MCP Shield plan checkboxes in the mcp-shield repository. Use for feature or bug-fix work that follows MCP_SHIELD_ACTION_PLAN.md, with TDD, one commit per checkbox, and manual test evidence in feature pull requests.
---

# Develop MCP Shield

Use this workflow in the `mcp-shield` repository. Read the current plan and start from the latest remote `main` before implementing.

On Windows, use WSL by default for repository development, dependency installation, and verification commands so that work targets the plan's Linux-first environment. Use the existing checkout through its WSL path, and run Git and project commands consistently in WSL. If WSL is unavailable or cannot access the checkout, report the blocker and use the available environment for independent work; do not claim Linux-specific checks passed without running them on Linux.

## Start from main

1. Check `git status --short --branch` and identify the remote that tracks `main`. In a clean checkout, switch to `main` and run `git pull --ff-only origin main`. Confirm local `main` matches `origin/main`. If the checkout has local work or main has diverged, preserve it. Fetch the remote and use a separate worktree based on the fetched `origin/main`.
2. Read `AGENT.md` and `MCP_SHIELD_ACTION_PLAN.md` from the updated base. Match the request to the plan's unchecked tasks and confirm their prerequisites. For open-ended work, start with the earliest eligible checkbox. Use its acceptance criteria to define what your branch will deliver.
3. Create a branch such as `codex/f01-cli-scaffold` from the verified base. A branch may cover multiple related checkboxes that together make a coherent feature.

## Implement and commit one checkbox at a time

4. Apply TDD. Write the smallest automated test for the checkbox's observable behavior. Run it and confirm it fails because the behavior is missing or wrong. Implement the minimum needed to pass, rerun the test, then refactor with the test green. For initial scaffolding or a tooling change, use the relevant executable acceptance check as the failing-first check. Record the failure and passing command.
5. Verify the checkbox's acceptance criteria through the applicable CLI, workflow, or packaged entry point. Use synthetic credentials and disposable client profiles. Check off the task and record its evidence in the plan only after the criteria pass. Leave any blocked checkbox open and record the blocker.
6. Make exactly one commit for each completed checkbox. Include its tests, implementation, and plan update in that commit. Put the task ID in the message, for example `F01 Add the CLI package scaffold`. Review the staged diff and keep unrelated edits out.

## Verify the feature and open a PR

7. When the branch completes an independently reviewable feature or plan milestone, run the full checks documented in `README.md`. Once scaffolded, these are `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e`. Fix failures and rerun the affected checks. Report missing checks explicitly and keep any required test gate open until it passes.
8. Manually exercise the feature from its normal entry point on the branch's final commit, before preparing the PR. For a CLI feature, run the built CLI or install the tarball when the plan requires it. Use synthetic credentials and disposable state or profiles. Include a representative success path and relevant failure or fail-closed paths when available; exercise only behavior the milestone actually implements. Record the commit SHA, environment, exact reproducible commands or actions, expected and observed results, and pass, fail, or blocked status. Sanitize outputs and evidence; never include real credentials or private MCP data. Automated test executions and host capability probes are useful separate evidence, but do not describe them as manual feature verification or claim they prove end-to-end protection. If a required manual check cannot run, state why and leave its acceptance gate open.
9. Before opening or updating the PR, read the proposed body back and verify that it includes a **Manual verification** section with the actual recorded evidence from step 8, plus any unrun or blocked manual checks and their reasons. List automated checks and CI links separately. A list of test commands alone is not manual evidence; never invent a result. If no manual check is feasible, say so explicitly, record the blocker and next step, and keep the applicable gate open. Include completed plan IDs and any sanitized evidence link.
10. For a requested feature or plan milestone, push its branch and open a PR against `main` once the work is reviewable; the request authorizes the branch push and PR needed to deliver and verify it unless the user says otherwise. Do not stop after local commits when a PR or live CI run is needed to complete the request. Check credentials in the preferred environment before declaring access blocked. If a PR already exists for the branch, update it with the results. After creating or editing the PR, read its body back to confirm the manual evidence is present, and report any incomplete acceptance gate in the PR.
11. After opening any pull request, have an independent Terra subagent (`gpt-6.1-terra`) review the exact PR head. Record the reviewed commit SHA, findings, and any review limitations. The implementer’s own review and green CI do not replace this independent review. Do not wait for GitHub Copilot or substitute another model without the owner's direction.
12. Validate each finding against the current code and requirements. Fix applicable issues, add or rerun relevant checks, and record evidence. Record why stale or incorrect findings do not apply. After a material change, request a fresh Terra review of the final head. Keep the PR open while a required review is missing or a valid concern remains.
13. Verify CI for the exact latest head SHA and record review dispositions before merging. Merge only when authorized and every required automated test, CI check, and applicable manual acceptance check has passed on the latest PR commit. Use a merge method that preserves the per-checkbox commits. If the branch changes after verification, rerun the affected checks and refresh the PR evidence before merge.
