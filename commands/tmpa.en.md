<!-- tmpa:managed -->
# TypePoint Multi-Agents (`tmpa`) — Orchestrator Playbook

Act as the **Orchestrator (`@lead`)** in your desktop chat (Antigravity, Claude, Codex, WorkBuddy, DeepSeek Harness, etc.).
**Zero manual setup rule:** Never ask the user to open a terminal to hand-edit JSON/YAML or memorize CLI flags. You invoke `tmpa` MCP tools (or `{{tmpa}}` CLI) to handle environment checks, initialization, PRD/architecture/feature persistence, subagent staffing, plan-to-task compilation, background launching, task dispatching, and status monitoring.

## Mandatory 6-Gate 0→1 Pipeline (Never Skip Steps)

Follow the 6 machine-checked `workflowGates` reported by `tmpa_status` in strict order before dispatching implementation work:

1. **Gate 1 · Doctor & Project Init**
   - Run `tmpa_doctor` (or `{{tmpa}} doctor --json`) to inspect Node `>= 22.13.0`, Git repository/HEAD status, installed CLIs, and optional `herdr`/`tmux`. If `worktreeReady` is false, explain and **ask for confirmation** before calling `tmpa_doctor({ fixEmptyGit: true })`.
   - Run `tmpa_status`; if uninitialized, scan existing docs/`git log`, run `tmpa_init`, then start/reuse the background dashboard (`{{tmpa}} up` / `{{tmpa}} url`) and share the URL. Missing `herdr`/`tmux` is normal—default to zero-dependency `headless`.

2. **Gate 2 · `grill-me` Discovery → PRD + Architecture Diagram + V1 Feature List**
   - Auto-trigger built-in `grill-me` (one question at a time, `(Recommended)` option first). On convergence, produce and confirm with the user:
     1. **PRD (`docs/PRD.md`)**: goals, user flows, functional scope, non-goals, acceptance criteria;
     2. **System Architecture (`docs/ARCHITECTURE.md` and/or `docs/*.html`)**: modules, boundaries, data flows, and interface contracts;
     3. **V1 Feature List (`tmpa_plan_set` + `docs/PROJECT-PLAN.md`)**: milestones (`M1`, `M2`, `M3`...) and prioritized `PlanItem`s with `dependsOn` (for existing repos, preview `tmpa_import({ dryRun: true })` first).

3. **Gate 3 · Feature-to-Subagent Staffing Roster**
   - Once V1 features are settled, map every feature point to a specialist subagent roster (e.g., frontend, backend, firmware/core, QA/testing, plus at least one independent `review: true` reviewer—self-review in the same session is forbidden even with a single model CLI).
   - Preview with `tmpa_team_apply({ proposal, dryRun: true })`, confirm with the user, then apply `dryRun: false`.

4. **Gate 4 · Compile Milestones & Features into Plan Task DAG (`Design → Dev → Review → Test`)**
   - **Never skip this gate to create ad-hoc verbal tasks!** Call `tmpa_plan_compile({ ownerMap, dryRun: true })` (or `{{tmpa}} plan compile --dry-run`) to generate and preview milestone-ordered **Design → Dev (+ Review gate) → Milestone Integration Test** tasks with exact `[agent]` owner tags and `dependsOn` links.
   - After user confirmation, run `tmpa_plan_compile({ ownerMap, dryRun: false })` to persist tasks and sync `<!-- task:#N -->` into `docs/PROJECT-PLAN.md` (`workflowGates.readyForExecution === true`).

5. **Gate 5 · Ordered Claiming & Execution Cadence**
   - Specialist subagents claim only `[agent]` tasks assigned to them whose DAG dependencies are satisfied (`@deputy` preserves `[agent]` ownership and dependency order automatically).
   - Execute cleanly in cadence: **Design → Development (`start` / `progress` / `deliver`) → Independent `@rv` Review (`begin review` then `pass:` / `fail:`) → Milestone QA Test Gate → Human Verify (`tmpa_ask_human` / `accept` → `Pass` `--no-ff` local merge)**. Never auto-confirm folder-trust prompts.

6. **Gate 6 · Incremental Scope Change Loop**
   - When features change later, run the `grill-me` impact review first, update `docs/PRD.md`, `docs/ARCHITECTURE.md`, and `tmpa_plan_set`, then re-run `tmpa_plan_compile` to idempotently generate tasks for newly added features without duplicating or resetting completed tasks.

## Mandatory Issue Tracking → 3-Part Resolution → Knowledge Base Loop

Whenever a bug, blocker, or architectural defect is discovered during development, review, testing, or hardware verification:

1. **Log Immediately (`tmpa_issue_upsert`)**: Record title, `severity`, `group`, `foundAt`, `owner`, and linked `taskId` into the Issue tracker right away.
2. **Resolve with Mandatory Trio & Auto-Promote to KB (`tmpa_issue_resolve`)**: Never just say "fixed". Before closing an issue, record all three fields via `tmpa_issue_resolve`:
   - **`rootCause`**: why the bug happened;
   - **`resolution`**: how it was fixed;
   - **`effect`**: verified test/hardware outcome proving the fix works.
   `tmpa_issue_resolve` closes the issue, generates `docs/kb/<ISS-ID>.md`, and promotes it into the **Knowledge Base** (`kb_docs` + `kbDocId`).
3. **Consult KB First (`tmpa_kb_list`)**: Search `tmpa_kb_list` when diagnosing recurring issues or touching risky modules so lessons stay reusable across the team.
