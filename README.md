# TypePoint Multi-Agents (`tmpa`)

> **Mission Control for Multi-Agent Software Delivery (`v0.1.1`)** — Zero-CLI onboarding from any AI agent chat (Antigravity, Claude Code, Codex, Cursor, WorkBuddy) with `tmpa doctor`, auto-triggered `grill-me` requirements discovery, bidirectional `docs/PROJECT-PLAN.md ↔ .tmpa/hub.db` sync + Task DAG, cross-platform `headless` CLI orchestration, deterministic `@deputy` watcher + structured Mailbox, bidirectional 60fps Obsidian Web HUD, and per-task Git Worktree isolation with safe `--no-ff` local merge.

[中文文档](README.zh.md) · Apache-2.0 License · **Zero Runtime Dependencies** (`dependencies: {}`) · Node `>= 22.13.0`

---

## 0→1 Quick Start (Paste to Your AI Agent)

**No manual terminal setup or config editing required.** Open any project folder in Antigravity, Claude Code, Codex, Cursor, or WorkBuddy and paste this prompt:

```text
Please set up and launch TypePoint Multi-Agents (github:Mecil9/typepoint-tmpa) for the current workspace:
1. Run `npx -y github:Mecil9/typepoint-tmpa doctor --json` first (ask me before `--fix-empty-git` if no Git HEAD exists; missing tmux/herdr is fine and defaults to `headless`).
2. Run `npx -y github:Mecil9/typepoint-tmpa install --lang en --mcp` to configure MCP plus managed `tmpa` and built-in auto-triggered `grill-me` skills.
3. Initialize `.tmpa/hub.db` (`--runtime headless --max-workers 3`), start the Web dashboard in the background (`up`, automatically picks a non-colliding random 5-digit port across projects), and share the URL.
4. Immediately start the built-in `grill-me` interview (one question at a time with recommended options) to align goals, milestones, task dependencies, and team roles into `docs/` before dispatching workers.
```

See reusable templates in [`plugins/universal/bootstrap.en.md`](plugins/universal/bootstrap.en.md).

---

## 30-Second Interactive Demo

Experience the 60fps Obsidian Halo HUD, multi-agent workflow, Human Focus Queue, and Time-Travel Replay immediately without installing any external agents:

```sh
npx -y github:Mecil9/typepoint-tmpa demo
```

---

## 5-Layer Architecture

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  L1 · Desktop Orchestrator Plugins          L1' · Web Mission Control HUD    │
│  [Antigravity] [Claude] [Codex]             [HaloCoreCanvas] [Verify 1/N]    │
│  [DeepSeek Harness] [Cursor]                [Matrix] [Team] [Replay / TV]    │
└──────────────────────┬───────────────────────────────────────▲───────────────┘
                       │ MCP (tmpa mcp)                        │ REST + SSE (/api/stream)
                       ▼                                       │
┌──────────────────────────────────────────────────────────────────────────────┐
│  L2 · Core Server: typepoint-tmpa (Node >= 22 · Zero Runtime Dependencies)   │
│  ├── Built-in MCP Server (init / plan / import / team / dispatch / ask_human)│
│  ├── Deterministic Delivery State Machine (no self-review, busy guard)       │
│  ├── Runtime Orchestrator (auto-spawn herdr / tmux panes + resume sessions)  │
│  ├── Human Focus Gate (ordered Verify Now 1/N queue + command chat)          │
│  └── Honest Watchdog + Replay Engine (freshness bucket, 45/90m quiet alerts) │
└──────────────┬───────────────────────────────────────────────┬───────────────┘
               │ Repository Interface                          │ Adapter Interface
               ▼                                               ▼
┌───────────────────────────────────────────┐  ┌───────────────────────────────┐
│  L3 · Data Layer (.tmpa/hub.db)           │  │  L4 · Workers & Notifications │
│  · Node built-in node:sqlite (WAL mode)   │  │  ├── Runtime: herdr / tmux    │
│  · Single-file transactional state        │  │  ├── CLIs: Claude, Codex,     │
│  · Read-only links to repo Markdown docs  │  │  │   DeepSeek, Gemini, pi...  │
│  · Export to ROADMAP.md / REPORT.md       │  │  └── Sinks: Desktop / Webhook │
└───────────────────────────────────────────┘  │      / TypePoint Hardware     │
                                               └───────────────────────────────┘
```

---

## Key Capabilities (`v0.1.1`)

1. **Agent-First Zero-Config & `tmpa doctor`**: Detects Node `>= 22.13`, Git worktree readiness, installed CLIs, and multiplexers automatically; falls back cleanly to zero-dependency `headless` execution when `herdr`/`tmux` are absent.
2. **Built-in Auto-Triggered `grill-me` Gate & Bidirectional Sync**: Automatically intercepts new requirements and scope changes into structured discovery (`--skip-grill` escape hatch available) and syncs bidirectionally between `docs/PROJECT-PLAN.md` (`docs/ARCHITECTURE.md`) and `.tmpa/hub.db` without touching user prose or active task state.
3. **Task DAG + `headless` Concurrency & Single-Model Isolation**: Enforces `dependsOn` dependencies, caps parallel slots (`maxConcurrentWorkers=3` default), isolates roles when only one model CLI is available, immediately marks interactive trust/login prompts as `blocked`, and supports `--runtime orca`: workers open as Orca agent tabs (`orca agent launch`), receive dispatches as Orca mail (`orca orchestration send`), and report live status through the local `orca` CLI.
4. **Hybrid Zero-Token `@deputy` Watcher & Structured Mailbox**: Drives `queued` bubble scheduling, processes `worker_done` / `escalation` / `question` mailbox events, assigns independent `review: true` reviewers (anti-self-review enforced), and runs honest 45m/90m quiet patrol + on-demand triage.
5. **Bidirectional Web Control Plane & Safe Git Worktrees**: Enqueues browser chat, reject notes, and clickable `grill-me` answers into `orchestratorInbox`; isolates every dispatched task in `.tmpa/worktrees/t-<id>` (`tmpa/t-<id>`) and runs safe local `--no-ff` merge + cleanup on Pass (clean `merge --abort` on conflict, **never auto-pushes**), plus `tmpa continue` session recovery and [TypePoint](https://typepoint.app) hardware webhook support.

---

## Quick Start

### Requirements
- **Node.js >= 22.13.0** (uses native `node:sqlite`)
- **Git** (for per-task isolated worktrees & safe local merges; `herdr`, `tmux` or Orca optional)

### Running inside Orca (`--runtime orca`)

`tmpa doctor` detects Orca (and recommends it when run from an Orca terminal or chat). After `tmpa init --runtime orca`:

- `team apply` registers the project root with `orca repo add` if needed, then starts each member with `orca agent launch --surface terminal`, passing its role brief as `--prompt`; the stored pane id is the Orca terminal handle (`term_…`).
- `dispatch` / `tmpa_dispatch` deliver the task as Orca mail (`orca orchestration send`; chats use `orca agent send`).
- Status comes from `orca terminal show|list` + `orca agent list`; rename uses `orca terminal rename`; `team remove` closes only terminals tmpa opened (`orca terminal close --terminal`); notifications mark the workspace card (`orca worktree set --comment --unread`).
- Limits: Orca starts agents with its own Settings → Agents config, so only `--model` is forwarded and other CLI flags (e.g. `permission: auto`) are reported as warnings; chat agents cannot be closed from the CLI; terminal handles do not survive an Orca restart (`tmpa continue` reports them as missing).

### Install & Register Desktop Plugins from GitHub

```sh
npm install -g github:Mecil9/typepoint-tmpa#v0.1.1
tmpa install --mcp
```

`tmpa install` safely writes managed playbooks (`tmpa:managed`) for Claude Code, Codex, Antigravity, DeepSeek, Gemini, pi, and OpenCode without overwriting existing user files, and merges `typepoint-tmpa` into detected MCP configs with `.bak` backups. Pre-built config templates are also available under [`plugins/`](plugins/).

### Onboarding an Existing Project

`tmpa` core is completely project-agnostic. Any existing codebase or multi-agent workflow can connect safely in 4 steps with **`autoDispatch: false`** by default (observe-only until you opt in):

1. **Initialize a hub directory** (inside your repo or in a separate hub workspace):

   ```sh
   mkdir my-project-hub && cd my-project-hub
   tmpa init --name my-project --runtime mcp
   ```

2. **Configure `.tmpa/config.json`** (multi-repo Git, diagram & prototype folders, KB roots, test cards, and custom gate paths):

   ```json
   {
     "goal": "Ship v1.0 release",
     "currentMilestone": "m2",
     "autoDispatch": false,
     "gitRepos": [{ "id": "main", "name": "App Repo", "path": "/abs/path/to/repo" }],
     "diagramDirs": [{ "id": "arch", "label": "Architecture", "path": "/abs/path/to/diagrams" }],
     "prototypeDirs": [{ "id": "ui", "label": "UI Prototypes", "path": "/abs/path/to/prototypes" }],
     "kbRoots": [{ "id": "docs", "label": "Docs", "path": "/abs/path/to/docs" }],
     "testCardDirs": [{ "id": "cards", "label": "Test Cards", "path": "docs/test-cards" }],
     "workflowGates": {
       "prdPaths": ["docs/PRD.md"],
       "archPaths": ["docs/ARCHITECTURE.md", "/abs/path/to/diagrams"]
     }
   }
   ```

3. **Import existing project data via the Universal JSON Bundle** (`plan`, `milestones`, `tasks`, `issues`, `events`, `kb`, `reports`, `tokenUsage`, `pageProgress`, `fieldTestCards`, `prototypeReviews`, `sources`):

   ```sh
   # Preview and apply a universal ImportBundleV1 JSON idempotently
   tmpa import ./bundle.json --dry-run
   tmpa import ./bundle.json

   # Or import directly from Markdown checklists, GitHub issues, or legacy .tpma
   tmpa import TODO.md --dry-run
   tmpa import github --dry-run
   tmpa import .tpma --type legacy
   ```

   - Full bundle specification: [`docs/IMPORT-FORMAT.md`](docs/IMPORT-FORMAT.md)
   - Reference converters: [`examples/importers/typepoint-legacy/`](examples/importers/typepoint-legacy/) and [`examples/importers/markdown-board-migrator.mjs`](examples/importers/markdown-board-migrator.mjs)

4. **Serve & review in-hub**:

   ```sh
   tmpa serve --port 38546
   # Register an HTML prototype for in-hub review (supports #/pages/proto/<filename> deep links)
   tmpa prototype register --title "Settings Confirm" --author design --file /abs/path/to/confirm.html
   # Export readable Markdown anytime
   tmpa export md
   ```

---

## Development & Verification

```sh
npm install
npm run build
npm test
npm run demo
```

Licensed under the [Apache License 2.0](LICENSE).
