<!-- tmpa:managed -->
# Built-in `grill-me` Requirements Interview & Change Review (Auto-Triggered)

This workflow is natively built into TypePoint Multi-Agents (`tmpa`)—**users never need to install external skills**. Whenever a user **proposes a new requirement** or **changes an existing requirement** (via desktop chat or dashboard hub chat), the Orchestrator (`@lead`) must automatically enter this workflow before creating or mutating tasks.

## Auto-Trigger Rules

1. **Trigger A — New Requirement / 0→1 Kickoff / New Feature**
   - Automatically start a **full design-tree interview** when `workflowGates.readyForExecution` is `false` (missing PRD, architecture diagram, V1 features, staffing roster, or compiled task DAG), or when the user asks for a new feature/module whose goals, boundaries, milestones, and acceptance criteria are not yet disambiguated.
   - For an existing repository, inspect code layout, `README*`, `docs/`, and recent `git log` first. Never ask questions that the codebase already answers; only interview on open gaps and design tradeoffs.
2. **Trigger B — Requirement Change / Scope Pivot / Design Override**
   - Automatically start an **incremental impact review** when the user revises an existing feature spec, swaps technical approaches, drops/reschedules milestones, or alters acceptance criteria:
     1. Run `tmpa_status` first to compare in-flight tasks (`working` / `delivered` / `in_review` / `verify`), active worktrees, and current `docs/`.
     2. Present the affected task list, then ask one question at a time covering:
        - (a) Disposition of affected in-flight tasks/branches (keep finishing / pause / discard & redo);
        - (b) Updated milestone schedule and acceptance criteria;
        - (c) PRD, architecture, and knowledge-base contract revisions.
     3. Atomically update `docs/PRD.md`, `docs/ARCHITECTURE.md`, and `tmpa_plan_set`, then run `tmpa_plan_compile` to incrementally generate tasks for newly added features.
3. **Lightweight Escape Hatch**
   - If the change is a trivial typo/local tweak, or the user explicitly says *"skip questions / proceed with your recommendation"*, collapse questions into a single concise decision summary or proceed directly with documented defaults.

## Core Rules

- **Explore Code First**: Always check the repo and `tmpa_status` before asking; never ask about facts directly observable in files.
- **One Question at a Time**: Walk down dependency branches sequentially—do not dump a wall of 10 questions at once.
- **Lead With a Recommendation**: Present clear options with your recommended choice first marked `(Recommended)`.
- **Persist via 6-Gate Sequence (Never Skip)**: Upon convergence, complete in strict order with user sign-off before dispatching:
  1. Write `docs/PRD.md` and `docs/ARCHITECTURE.md` (system architecture diagram);
  2. Persist Milestones (`M1`, `M2`, ...) and V1 Feature List via `tmpa_plan_set`;
  3. Staff the Feature-to-Subagent roster via `tmpa_team_apply`;
  4. Compile confirmed features & milestones into ordered `Design → Dev (+ Review) → Milestone Test` DAG tasks via `tmpa_plan_compile` (`dryRun: true` preview → `dryRun: false`) so subagents claim tasks in sequence and cadence.
