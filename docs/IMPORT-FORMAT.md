# Universal JSON Import Bundle Format (`ImportBundleV1`)

`tmpa` accepts a project-agnostic JSON bundle so any existing repository or custom R&D tracking workflow can onboard into `tmpa` without hardcoding project-specific paths inside `tmpa` core.

## CLI Usage

```bash
# Preview changes without modifying hub.db
tmpa import ./bundle.json --dry-run

# Apply idempotently into .tmpa/hub.db (autoDispatch defaults to false for imported projects)
tmpa import ./bundle.json
```

## Safety & Idempotency Rules

- **Non-destructive re-imports**: Milestones, plan items (matched by `externalId`), issues, KB docs, reports, field test cards, and prototype reviews are upserted idempotently.
- **User progress is preserved**: Re-importing `fieldTestCards` preserves user step checkmarks and verdicts; re-importing `prototypeReviews` preserves user approvals/comments unless `resetReview: true` is passed.
- **Event deduplication**: Re-importing events deduplicates automatically by `(ts, who, kind, text prefix)` so periodic syncs never create duplicate rows.
- **Safe default (`autoDispatch: false`)**: Importing an external bundle automatically sets `autoDispatch: false` in `.tmpa/config.json` (unless you explicitly enabled it), ensuring `tmpa` observes without unsolicited task dispatching.

## Schema Reference (`version: 1`)

```json
{
  "version": 1,
  "source": "my-project-importer",
  "goal": "Ship v1.0 desktop and web release",
  "currentMilestone": "m2",
  "sources": {
    "gitRepos": [
      { "id": "main", "name": "App Repo", "path": "/abs/path/to/repo" }
    ],
    "diagramDirs": [
      { "id": "arch", "label": "Architecture", "path": "/abs/path/to/diagrams" }
    ],
    "prototypeDirs": [
      { "id": "ui", "label": "UI Prototypes", "path": "/abs/path/to/prototypes" }
    ],
    "kbRoots": [
      { "id": "docs", "label": "Docs", "path": "/abs/path/to/docs" }
    ],
    "testCardDirs": [
      { "id": "cards", "label": "Test Cards", "path": "docs/test-cards" }
    ],
    "workflowGates": {
      "prdPaths": ["docs/PRD.md"],
      "archPaths": ["docs/ARCHITECTURE.md", "diagrams"]
    }
  },
  "plan": {
    "goal": "Optional alias for top-level goal",
    "currentMilestone": "m2",
    "milestones": [
      { "id": "m1", "title": "Milestone 1: Core", "due": "2026-11-30" },
      { "id": "m2", "title": "Milestone 2: Release", "due": "2026-12-31" }
    ],
    "items": [
      {
        "externalId": "FEAT-001",
        "kind": "feature",
        "title": "Settings page",
        "priority": "P0",
        "milestone": "m2",
        "status": "in_progress",
        "dependsOn": []
      }
    ]
  },
  "tasks": [
    {
      "externalId": "task:FEAT-001",
      "title": "Implement Settings page",
      "step": "working",
      "assignee": "frontend-dev",
      "priority": "P0",
      "milestoneId": "m2",
      "planItemExternalId": "FEAT-001",
      "ts": 1765200000
    }
  ],
  "issues": [
    {
      "id": "ISS-001",
      "title": "Crash on empty config",
      "severity": "high",
      "status": "open",
      "group": "core",
      "owner": "backend-dev",
      "milestone": "m2",
      "foundAt": "2026-12-01",
      "rootCause": null,
      "resolution": null,
      "effect": null,
      "kbDocId": null,
      "taskId": null,
      "refs": [],
      "closed": false
    }
  ],
  "events": [
    {
      "ts": 1765200100,
      "who": "lead",
      "kind": "dispatch",
      "to": "frontend-dev",
      "text": "Assigned FEAT-001 Settings page"
    }
  ],
  "kb": [
    {
      "id": "kb-arch-01",
      "title": "Architecture Overview",
      "kind": "spec",
      "path": "docs/arch.md",
      "summary": "Core modules and data boundaries",
      "tags": ["architecture"],
      "refs": [],
      "updatedAt": 1765200000,
      "citedCount": 12
    }
  ],
  "reports": [
    {
      "id": "daily:2026-12-09",
      "kind": "daily",
      "title": "Daily Report 2026-12-09",
      "period": "2026-12-09",
      "bodyMd": "# Daily Summary\n- Shipped settings page.",
      "createdAt": 1765200000
    }
  ],
  "tokenUsage": {
    "generatedAt": 1765200000,
    "total": {
      "name": "total",
      "sessions": 12,
      "inferred": 0,
      "input": 1200000,
      "cacheRead": 8500000,
      "cacheWrite": 400000,
      "output": 300000
    },
    "byDay": [],
    "byModel": [],
    "byTool": [],
    "byAgent": []
  },
  "pageProgress": [
    {
      "id": "p-home",
      "stepOrder": 1,
      "stepName": "Core Screens",
      "round": 1,
      "name": "Home",
      "owner": "frontend-dev",
      "partners": [{ "pane": "designer", "role": "design" }],
      "status": "dev",
      "testable": "2026-12-12",
      "note": null
    }
  ],
  "fieldTestCards": [
    {
      "id": "card-v1",
      "title": "v1.0 Smoke Checklist",
      "version": "1.0.0",
      "steps": [
        { "group": "Startup", "action": "Launch app", "expected": "Main window opens cleanly" }
      ]
    }
  ],
  "prototypeReviews": [
    {
      "id": "proto-settings",
      "title": "Settings Page Confirmation Draft",
      "author": "designer",
      "filePath": "/abs/path/to/prototypes/settings-confirm.html"
    }
  ]
}
```

## Field Summary

| Top-level Field | Required | Description |
|---|---|---|
| `version` | Yes | Must be `1`. |
| `source` | Yes | Importer identifier recorded in `projects.import_sources_json`. |
| `goal` | No | Project goal displayed on the Plan page (also accepted inside `plan.goal`). |
| `currentMilestone` | No | Active milestone ID displayed in TopBar KPI (also accepted inside `plan.currentMilestone`). |
| `sources` | No | Persisted to `.tmpa/config.json` (`gitRepos`, `diagramDirs`, `prototypeDirs`, `kbRoots`, `testCardDirs`, `workflowGates`). |
| `plan` / `milestones` / `items` | No | Milestones and feature/task plan items (`items` matched idempotently by `externalId`). |
| `tasks` | No | Task queue entries (`assignee` or `agent`, `step`, `planItemExternalId`, `milestoneId`). |
| `issues` | No | Open/closed issues and technical debt records. |
| `events` | No | Chronological event stream (auto-deduplicated on re-import). |
| `kb` (or `kbDocs`) | No | Knowledge base index records (with `refs` & `citedCount` for the KB graph). |
| `reports` | No | Periodic reports (`daily`, `weekly`, `monthly`, `progress`, `event_daily`), incrementally upserted. |
| `tokenUsage` | No | Reported session token usage breakdown (supports BigInt-safe 100B+ numbers). |
| `pageProgress` | No | Screen/page delivery tracking matrix (`prep`, `dev`, `rev`, `merge`, `done`, `test`, `ok`). |
| `fieldTestCards` | No | Interactive manual test cards displayed in Homepage Cell 4 (`人类聚焦验收`). |
| `prototypeReviews` | No | Interactive HTML prototype confirmation drafts displayed in the Prototypes tab & Homepage Cell 4. |

## Writing a Custom Importer

See the reference converter in [`examples/importers/typepoint-legacy/`](../examples/importers/typepoint-legacy/) for a real-world example that converts legacy Markdown/JSON artifacts into `ImportBundleV1`.
