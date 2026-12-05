# Agent instructions

## Check project progress first

Before editing code, running setup, or choosing a task, open [MCP_SHIELD_ACTION_PLAN.md](MCP_SHIELD_ACTION_PLAN.md). Read the execution decisions, find the relevant task IDs, and check their prerequisites and completion criteria. Compare the checkboxes with the current files and Git status. Treat checked tasks as recorded progress and verify the relevant behavior when later work depends on it.

## Work through the checklist

- Follow the user's current request. For open-ended implementation work, take the earliest eligible unchecked task whose prerequisites are complete. The plan identifies work that can proceed independently.
- Read the task's acceptance criteria before editing. Preserve existing work and use the normal CLI entry point or packaged build to verify user-facing behavior.
- Use synthetic credentials and disposable profiles for tests. Run the available lint, type, test, and build checks listed in [README.md](README.md) when the task calls for them.
- Check off a task only after its acceptance criteria pass. Record the exact command, result, and evidence path or CI run link in the plan. For blocked or partially complete work, leave the box open and record the blocker, the evidence, and the next step.
- If the plan and implementation disagree, identify the affected task in your handoff and state which behavior you verified.
