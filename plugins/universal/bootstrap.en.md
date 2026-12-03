# TypePoint Multi-Agents (`tmpa`) Universal Zero-CLI Bootstrap Prompt

Paste the prompt below directly into whichever AI coding agent chat you already have open (Claude Code, Antigravity, Codex, WorkBuddy, etc.)—no manual terminal setup or config editing needed:

---

Please use your tools to set up and launch **TypePoint Multi-Agents (`tmpa`)** for the current workspace end-to-end without asking me to manually edit JSON or run setup commands:

1. **Environment check**: run `npx -y github:Mecil9/typepoint-tmpa doctor --json` (or `tmpa doctor --json` if globally installed). If `worktreeReady` is false, ask my confirmation before creating an empty baseline commit; missing `herdr`/`tmux` defaults cleanly to `headless`.
2. **Install capabilities**: run `npx -y github:Mecil9/typepoint-tmpa install --lang en --mcp` to configure MCP and install the managed 6-gate orchestrator playbook and built-in `grill-me` interview skill.
3. **Initialize & launch HUD**: inspect existing docs/code if uninitialized, initialize `.tmpa/hub.db` (`runtime=headless`, `maxConcurrentWorkers=3`), start the background Web HUD server, and share the URL.
4. **Enforce the 6-gate 0→1 pipeline (no skipping)**:
   - Run `grill-me` one focused question at a time (`(Recommended)` option first) to disambiguate scope;
   - Produce and confirm **`docs/PRD.md` (PRD) + `docs/ARCHITECTURE.md` (System Architecture) + V1 Feature List (`tmpa_plan_set`)**;
   - Lay out the **Feature-to-Subagent staffing roster** (including independent reviewer + QA/testing) and apply via `tmpa_team_apply`;
   - Run `tmpa_plan_compile` (`dryRun: true` preview → `dryRun: false`) to generate ordered **Design → Dev (+ Review) → Milestone Integration Test** DAG tasks across milestones so subagents claim and execute tasks in order and cadence.
5. **Mandatory Bug → Knowledge Base Loop**:
   - Log every discovered bug or regression via `tmpa_issue_upsert`;
   - On fix verification, close it via `tmpa_issue_resolve` with **rootCause, resolution, and effect**, automatically generating `docs/kb/<ISS-ID>.md` and promoting it into the **Knowledge Base** (`tmpa_kb_list`).
