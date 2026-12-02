# TypePoint Multi-Agents (`tmpa`) Universal Zero-CLI Bootstrap Prompt

Paste the prompt below directly into whichever AI coding agent chat you already have open (Claude Code, Antigravity, Codex, WorkBuddy, etc.)—no manual terminal setup or config editing needed:

---

Please use your tools to set up and launch **TypePoint Multi-Agents (`tmpa`)** for the current workspace end-to-end without asking me to manually edit JSON or run setup commands:

1. Run environment diagnostics first: `npx -y github:Mecil9/typepoint-tmpa doctor --json` (or `tmpa doctor --json` if already installed; `npx -y typepoint-tmpa` once published on npm). If `worktreeReady` is false because the directory has no Git repository or initial commit, ask for my confirmation before creating an empty baseline commit. Missing `herdr`/`tmux` is totally fine—use the zero-dependency `headless` default.
2. Install built-in orchestration capabilities: run `npx -y github:Mecil9/typepoint-tmpa install --lang en --mcp` to configure MCP and install the managed `tmpa` orchestrator playbook plus the built-in auto-triggered `grill-me` interview skill.
3. Initialize & launch dashboard: inspect existing repository docs/code first if not yet initialized, initialize `.tmpa/hub.db` (`runtime=headless`, `maxConcurrentWorkers=3`), start the local background server, and share the Web dashboard URL with me.
4. Start built-in `grill-me`: immediately begin the step-by-step `grill-me` interview (one focused question at a time with a `(Recommended)` option first) to converge on project goals, milestones, task DAG dependencies, and team roles, then sync into `docs/` and `.tmpa/hub.db` before dispatching workers.
