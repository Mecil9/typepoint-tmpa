import type { DatabaseSync } from 'node:sqlite';

export const SCHEMA_VERSION = '1';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  lang TEXT NOT NULL CHECK (lang IN ('en', 'zh')),
  verify_mode TEXT NOT NULL CHECK (verify_mode IN ('none', 'human')),
  runtime TEXT NOT NULL CHECK (runtime IN ('headless', 'herdr', 'tmux', 'mcp', 'orca')),
  max_concurrent_workers INTEGER NOT NULL DEFAULT 3,
  import_sources_json TEXT NOT NULL,
  notifications_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  due TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS plan_items (
  id TEXT PRIMARY KEY,
  external_id TEXT UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('feature', 'issue', 'debt', 'task')),
  title TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  source TEXT,
  acceptance_criteria TEXT,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'done')),
  task_id INTEGER
);

CREATE TABLE IF NOT EXISTS team_members (
  name TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  kind TEXT NOT NULL,
  runtime TEXT NOT NULL,
  model TEXT,
  permission TEXT NOT NULL CHECK (permission IN ('default', 'auto')),
  review INTEGER NOT NULL CHECK (review IN (0, 1)),
  pane TEXT,
  session TEXT,
  created_by TEXT NOT NULL CHECK (created_by IN ('tmpa', 'user')),
  setup TEXT,
  is_orchestrator INTEGER NOT NULL DEFAULT 0 CHECK (is_orchestrator IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  agent TEXT,
  step TEXT NOT NULL,
  since REAL NOT NULL,
  plan_item_id TEXT,
  milestone_id TEXT,
  priority TEXT NOT NULL CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
  acceptance_criteria TEXT,
  external_id TEXT UNIQUE,
  depends_on_json TEXT NOT NULL DEFAULT '[]',
  worktree_path TEXT,
  worktree_branch TEXT
);

CREATE TABLE IF NOT EXISTS task_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ts REAL NOT NULL,
  step TEXT NOT NULL,
  by_actor TEXT
);

CREATE INDEX IF NOT EXISTS idx_task_history_task_id ON task_history(task_id, id);

CREATE TABLE IF NOT EXISTS verify_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('verify', 'decision')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_agent TEXT,
  options_json TEXT NOT NULL,
  urgency TEXT NOT NULL CHECK (urgency IN ('normal', 'high')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'passed', 'rejected', 'skipped')),
  note TEXT,
  attachments_json TEXT NOT NULL,
  created_at REAL NOT NULL,
  resolved_at REAL,
  resolved_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_verify_queue_status ON verify_queue(status, urgency, id);

CREATE TABLE IF NOT EXISTS events (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  who TEXT NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  task INTEGER,
  to_actor TEXT,
  file TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts, n);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  who TEXT NOT NULL,
  to_actor TEXT,
  text TEXT NOT NULL,
  attachments_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pane_snapshots (
  name TEXT PRIMARY KEY,
  pane_id TEXT,
  runtime TEXT NOT NULL,
  kind TEXT,
  status TEXT NOT NULL,
  interrupted TEXT,
  since REAL,
  last_heartbeat_at REAL NOT NULL,
  last_activity_at REAL
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS node_plan_store (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload_json TEXT NOT NULL,
  updated_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_checks (
  row_id TEXT PRIMARY KEY,
  checked INTEGER NOT NULL,
  checked_by TEXT NOT NULL,
  checked_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  grp TEXT NOT NULL,
  owner TEXT,
  milestone TEXT,
  found_at TEXT,
  root_cause TEXT,
  resolution TEXT,
  effect TEXT,
  kb_doc_id TEXT,
  task_id INTEGER,
  refs_json TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS kb_docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  refs_json TEXT NOT NULL,
  updated_at REAL NOT NULL,
  cited_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  period TEXT NOT NULL,
  body_md TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS token_usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generated_at REAL NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS page_progress (
  id TEXT PRIMARY KEY,
  step_order INTEGER NOT NULL,
  step_name TEXT NOT NULL,
  round INTEGER NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  partners_json TEXT NOT NULL,
  status TEXT NOT NULL,
  testable TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS mailbox_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('worker_done', 'escalation', 'question')),
  from_agent TEXT NOT NULL,
  to_actor TEXT,
  task_id INTEGER,
  summary TEXT NOT NULL,
  options_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'handled', 'dismissed')),
  handled_by TEXT,
  handled_at REAL
);

CREATE INDEX IF NOT EXISTS idx_mailbox_status ON mailbox_messages(status, id);

CREATE TABLE IF NOT EXISTS orchestrator_inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts REAL NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('chat', 'issue', 'kb', 'verify_reject', 'grill', 'prototype_review', 'field_test')),
  from_actor TEXT NOT NULL,
  target_controller TEXT NOT NULL CHECK (target_controller IN ('lead', 'deputy')),
  text TEXT NOT NULL,
  context_ref TEXT,
  chat_message_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'replied', 'dismissed')),
  grill_card_json TEXT,
  reply_text TEXT,
  replied_by TEXT,
  replied_at REAL
);

CREATE INDEX IF NOT EXISTS idx_inbox_status ON orchestrator_inbox(status, id);

CREATE TABLE IF NOT EXISTS field_test_cards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  version TEXT,
  intro TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'passed', 'failed', 'paused')),
  hidden INTEGER NOT NULL DEFAULT 0,
  steps_json TEXT NOT NULL,
  pass_criteria TEXT,
  stop_hint TEXT,
  note TEXT,
  ref_path TEXT,
  result_note TEXT,
  result_by TEXT,
  result_at REAL,
  updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_field_test_cards_status ON field_test_cards(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS prototype_reviews (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  delivered_at REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changes_requested')),
  overall_note TEXT NOT NULL DEFAULT '',
  block_notes_json TEXT NOT NULL DEFAULT '[]',
  sections_json TEXT NOT NULL DEFAULT '[]',
  reviewed_by TEXT,
  reviewed_at REAL,
  inbox_id INTEGER,
  delivery_status TEXT NOT NULL DEFAULT 'none',
  delivered_to TEXT,
  delivery_by TEXT,
  delivery_note TEXT NOT NULL DEFAULT '',
  delivery_at REAL,
  updated_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_prototype_reviews_status ON prototype_reviews(status, delivered_at DESC);
`;

function ensureColumn(db: DatabaseSync, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl};`);
  }
}

function migrateProjectsRuntimeConstraint(db: DatabaseSync): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'projects'`)
    .get() as { sql?: string } | undefined;
  if (!row?.sql || row.sql.includes("'headless'")) {
    return;
  }
  const cols = db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name: string }>;
  const hasMaxWorkers = cols.some((c) => c.name === 'max_concurrent_workers');

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE projects_migrated (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lang TEXT NOT NULL CHECK (lang IN ('en', 'zh')),
        verify_mode TEXT NOT NULL CHECK (verify_mode IN ('none', 'human')),
        runtime TEXT NOT NULL CHECK (runtime IN ('headless', 'herdr', 'tmux', 'mcp', 'orca')),
        max_concurrent_workers INTEGER NOT NULL DEFAULT 3,
        import_sources_json TEXT NOT NULL,
        notifications_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const maxWorkersSelect = hasMaxWorkers ? 'COALESCE(max_concurrent_workers, 3)' : '3';
    db.exec(`
      INSERT INTO projects_migrated (id, name, lang, verify_mode, runtime, max_concurrent_workers, import_sources_json, notifications_json, created_at, updated_at)
      SELECT id, name, lang, verify_mode, runtime, ${maxWorkersSelect}, import_sources_json, notifications_json, created_at, updated_at FROM projects;
    `);
    db.exec('DROP TABLE projects;');
    db.exec('ALTER TABLE projects_migrated RENAME TO projects;');
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function migrateOrchestratorInboxSourceConstraint(db: DatabaseSync): void {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'orchestrator_inbox'`)
    .get() as { sql?: string } | undefined;
  if (!row?.sql || (row.sql.includes("'prototype_review'") && row.sql.includes("'field_test'"))) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE orchestrator_inbox_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts REAL NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('chat', 'issue', 'kb', 'verify_reject', 'grill', 'prototype_review', 'field_test')),
        from_actor TEXT NOT NULL,
        target_controller TEXT NOT NULL CHECK (target_controller IN ('lead', 'deputy')),
        text TEXT NOT NULL,
        context_ref TEXT,
        chat_message_id INTEGER,
        status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'replied', 'dismissed')),
        grill_card_json TEXT,
        reply_text TEXT,
        replied_by TEXT,
        replied_at REAL
      );
    `);
    db.exec(`
      INSERT INTO orchestrator_inbox_migrated (id, ts, source, from_actor, target_controller, text, context_ref, chat_message_id, status, grill_card_json, reply_text, replied_by, replied_at)
      SELECT id, ts, source, from_actor, target_controller, text, context_ref, chat_message_id, status, grill_card_json, reply_text, replied_by, replied_at FROM orchestrator_inbox;
    `);
    db.exec('DROP TABLE orchestrator_inbox;');
    db.exec('ALTER TABLE orchestrator_inbox_migrated RENAME TO orchestrator_inbox;');
    db.exec('CREATE INDEX IF NOT EXISTS idx_inbox_status ON orchestrator_inbox(status, id);');
    db.exec('COMMIT;');
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function applySchema(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  migrateProjectsRuntimeConstraint(db);
  migrateOrchestratorInboxSourceConstraint(db);
  ensureColumn(db, 'projects', 'max_concurrent_workers', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn(db, 'plan_items', 'depends_on_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'tasks', 'depends_on_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, 'tasks', 'worktree_path', 'TEXT');
  ensureColumn(db, 'tasks', 'worktree_branch', 'TEXT');
  ensureColumn(db, 'issues', 'effect', 'TEXT');
  ensureColumn(db, 'issues', 'kb_doc_id', 'TEXT');
  ensureColumn(db, 'issues', 'task_id', 'INTEGER');
  ensureColumn(db, 'pane_snapshots', 'last_activity_at', 'REAL');
  ensureColumn(db, 'prototype_reviews', 'inbox_id', 'INTEGER');
  ensureColumn(db, 'prototype_reviews', 'delivery_status', "TEXT NOT NULL DEFAULT 'none'");
  ensureColumn(db, 'prototype_reviews', 'delivered_to', 'TEXT');
  ensureColumn(db, 'prototype_reviews', 'delivery_by', 'TEXT');
  ensureColumn(db, 'prototype_reviews', 'delivery_note', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'prototype_reviews', 'delivery_at', 'REAL');
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('schema_version', SCHEMA_VERSION);
  db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)').run('next_task_id', '1');
}
