# TypePoint Legacy Importer (`examples/importers/typepoint-legacy/`)

Reference importers showing how an existing multi-agent project converts its own legacy Markdown/JSON files into `tmpa`'s universal [`ImportBundleV1`](../../../docs/IMPORT-FORMAT.md) format without putting project-specific paths inside `tmpa` core.

## Scripts

1. **`convert-to-bundle.mjs`** — Full converter from `reviews-v3/` to `ImportBundleV1`:
   - Reads `规划/功能点计划.json` (`总览.node` → `currentMilestone`, milestones, features, tasks with proven working status & assignees)
   - Reads `规划/D97-页面进度.json` + `规划/tools/agent-aliases.json` → `pageProgress`
   - Reads `报告/{日报,周报,月报,项目进度,事件日报}` (skipping `.data/` and `自用/`) → `reports`
   - Reads `token用量.json` → `tokenUsage`
   - Reads `现场.json` (+ optional `--md` checklist cards) → `fieldTestCards`
   - Reads `事件.jsonl` → `events`
   - Emits `sources` (`gitRepos`, `diagramDirs`, `prototypeDirs`, `kbRoots`, `workflowGates`)

   ```bash
   # Emit standard ImportBundleV1 JSON
   node examples/importers/typepoint-legacy/convert-to-bundle.mjs \
     --src /path/to/TypePoint/typepoint-app/reviews-v3 \
     --repo /path/to/TypePoint \
     --out /tmp/typepoint-bundle.json

   # Dry-run directly against a tmpa project copy
   node examples/importers/typepoint-legacy/convert-to-bundle.mjs \
     --src /path/to/TypePoint/typepoint-app/reviews-v3 \
     --repo /path/to/TypePoint \
     --dst /path/to/tmpa-project-copy \
     --dry-run
   ```

2. **`import-reports-tokens.mjs`** — Fast incremental importer for the 5 report categories + `token用量.json` (tracks mtime/size in `.tmpa/import-reports-state.json`, suitable for periodic sync).
3. **`import-field-cards.mjs`** — Incremental importer for `现场.json` + Markdown field test cards (preserves user checkmarks and verdicts on re-import).
