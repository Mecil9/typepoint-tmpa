import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureDefaultAutoDispatchDisabled,
  readProjectConfig,
  resolveAutoDispatch,
  resolveConfiguredDiagramSources,
  resolveConfiguredTestCardDirs,
  resolveMemberRoutingFile,
  writeProjectConfig,
  type ProjectConfig,
} from '../core/config.js';
import { parseMemberRoutingJson, type MemberRoutingEntry } from '../core/memberRouting.js';
import { listDiagrams } from '../server/diagrams.js';
import { normalizeEvent } from '../core/events.js';
import {
  mergeFieldTestCardPreservingProgress,
  parseFieldTestCardMarkdown,
  type ParsedFieldTestCardInput,
} from '../core/fieldTestCards.js';
import { inferTaskClaimsFromEvents, resolveControllerMemberNames } from '../core/homeMetrics.js';
import { t, type MessageKey } from '../core/i18n.js';
import { dbPath, ensureGitignoreEntry, stateDir } from '../core/paths.js';
import { addTaskToState, applyTaskEvent, validatePlanDag } from '../core/tasks.js';
import type {
  Agent,
  AgentKind,
  AgentStatus,
  ChatAttachment,
  ChatMessage,
  Event,
  EventBatch,
  FieldTestCard,
  FieldTestCardStatus,
  FieldTestStep,
  GrillQuestionCard,
  ImportBundleV1,
  InboxSource,
  InboxStatus,
  IssueRecord,
  KbDocRecord,
  Language,
  MailboxKind,
  MailboxMessage,
  MailboxStatus,
  Milestone,
  NodePlanOverview,
  NotificationSinkConfig,
  OrchestratorInboxItem,
  PageProgressRecord,
  PaneSnapshot,
  Plan,
  PlanCheckRecord,
  PlanItem,
  PlanItemKind,
  Priority,
  Project,
  ProjectState,
  PrototypeBlockFeedback,
  PrototypeDeliveryStatus,
  PrototypeReview,
  PrototypeReviewStatus,
  PrototypeSectionRef,
  ReportListResponse,
  ReportRecord,
  ReportSummary,
  RuntimeKind,
  Step,
  Task,
  TaskError,
  TaskHistory,
  TaskState,
  TeamState,
  TokenUsageBucket,
  TokenUsageReport,
  VerifyItem,
  VerifyKind,
  VerifyMode,
  VerifyStatus,
} from '../types.js';
import { applySchema } from './schema.js';

export class RepositoryError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly rule: TaskError | null = null,
  ) {
    super(message);
    this.name = 'RepositoryError';
  }
}

export interface InitProjectOptions {
  name?: string;
  lang?: Language;
  verifyMode?: VerifyMode;
  runtime?: RuntimeKind;
  maxConcurrentWorkers?: number;
  goal?: string;
  autoDispatch?: boolean;
  notifications?: NotificationSinkConfig;
  gitignore?: boolean;
}

export const MAX_CONCURRENT_WORKERS = 32;

export function normalizeMaxConcurrentWorkers(value: number | undefined, fallback = 3): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(MAX_CONCURRENT_WORKERS, Math.trunc(value)));
}

/**
 * D2: Member names may use ASCII letters/digits/underscore/hyphen or CJK Chinese characters (1..32 chars).
 */
export const AGENT_NAME_RE = /^[a-zA-Z\u4e00-\u9fff\u3400-\u4dbf][a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]{0,31}$/;

export function isValidAgentName(name: string): boolean {
  return AGENT_NAME_RE.test(name);
}

export interface ImportSummary {
  dryRun: boolean;
  source: string;
  milestonesAdded: number;
  milestonesUpdated: number;
  itemsAdded: number;
  itemsUpdated: number;
  itemsSkipped: number;
  tasksAdded: number;
  tasksSkipped: number;
  verifyAdded: number;
  eventsAdded: number;
  issuesUpserted?: number;
  kbUpserted?: number;
  reportsUpserted?: number;
  pageProgressUpserted?: number;
  fieldTestCardsUpserted?: number;
  prototypeReviewsUpserted?: number;
  tokenUsageUpdated?: boolean;
  sourcesUpdated?: boolean;
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class HubRepository {
  readonly root: string;
  readonly dbFile: string;
  readonly db: DatabaseSync;

  private constructor(root: string, dbFile: string, db: DatabaseSync) {
    this.root = root;
    this.dbFile = dbFile;
    this.db = db;
  }

  static open(root: string): HubRepository {
    const absRoot = resolve(root);
    const file = dbPath(absRoot);
    mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    applySchema(db);
    const repo = new HubRepository(absRoot, file, db);
    repo.syncProjectConfig();
    return repo;
  }

  static init(root: string, options: InitProjectOptions = {}): HubRepository {
    const absRoot = resolve(root);
    mkdirSync(stateDir(absRoot), { recursive: true });
    if (options.gitignore !== false) {
      ensureGitignoreEntry(absRoot);
    }
    const repo = HubRepository.open(absRoot);
    repo.ensureProject(options);
    return repo;
  }

  private txDepth = 0;
  private memberRoutingCache: { sig: string; entries: MemberRoutingEntry[] } | null = null;

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      return fn();
    }
    this.db.exec('BEGIN IMMEDIATE;');
    this.txDepth += 1;
    try {
      const out = fn();
      this.db.exec('COMMIT;');
      return out;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if connection already rolled back.
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  ensureProject(options: InitProjectOptions = {}): Project {
    return this.transaction(() => {
      const existing = this.readProjectRow();
      const now = new Date().toISOString();
      if (existing) {
        const nextLang = options.lang ?? existing.lang;
        const nextVerify = options.verifyMode ?? existing.verifyMode;
        const nextRuntime = options.runtime ?? existing.runtime;
        const nextMaxWorkers =
          options.maxConcurrentWorkers !== undefined
            ? normalizeMaxConcurrentWorkers(options.maxConcurrentWorkers, existing.maxConcurrentWorkers ?? 3)
            : existing.maxConcurrentWorkers ?? 3;
        const nextNotif = options.notifications ?? existing.notifications;
        if (
          options.name !== undefined ||
          options.lang !== undefined ||
          options.verifyMode !== undefined ||
          options.runtime !== undefined ||
          options.maxConcurrentWorkers !== undefined ||
          options.notifications !== undefined
        ) {
          this.db
            .prepare(
              `UPDATE projects SET name = ?, lang = ?, verify_mode = ?, runtime = ?, max_concurrent_workers = ?, notifications_json = ?, updated_at = ? WHERE id = ?`,
            )
            .run(
              options.name ?? existing.name,
              nextLang,
              nextVerify,
              nextRuntime,
              nextMaxWorkers,
              JSON.stringify(nextNotif),
              now,
              existing.id,
            );
        }
        if (options.goal !== undefined) {
          this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(options.goal);
        }
        if (typeof options.autoDispatch === 'boolean') {
          writeProjectConfig(this.root, { autoDispatch: options.autoDispatch });
        }
        return this.readProjectRow()!;
      }

      const project: Project = {
        id: 'default',
        name: options.name?.trim() || basename(this.root) || 'tmpa-project',
        lang: options.lang ?? 'en',
        verifyMode: options.verifyMode ?? 'human',
        runtime: options.runtime ?? 'mcp',
        maxConcurrentWorkers: normalizeMaxConcurrentWorkers(options.maxConcurrentWorkers, 3),
        importSources: [],
        notifications: options.notifications ?? { desktop: false, runtime: true, webhookUrl: null, webhookToken: null },
        createdAt: now,
        updatedAt: now,
      };
      this.db
        .prepare(
          `INSERT INTO projects (id, name, lang, verify_mode, runtime, max_concurrent_workers, import_sources_json, notifications_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          project.id,
          project.name,
          project.lang,
          project.verifyMode,
          project.runtime,
          project.maxConcurrentWorkers ?? 3,
          JSON.stringify(project.importSources),
          JSON.stringify(project.notifications),
          project.createdAt,
          project.updatedAt,
        );
      const configGoal = readProjectConfig(this.root).goal?.trim();
      const effectiveInitGoal = options.goal !== undefined ? options.goal : configGoal ?? '';
      this.db
        .prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('plan_goal', ?)`)
        .run(effectiveInitGoal);
      if (effectiveInitGoal && options.goal === undefined && configGoal) {
        this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_goal_synced', ?)`).run(configGoal);
      }
      if (typeof options.autoDispatch === 'boolean') {
        writeProjectConfig(this.root, { autoDispatch: options.autoDispatch });
      }
      return project;
    });
  }

  private readProjectRow(): Project | null {
    const row = this.db.prepare(`SELECT * FROM projects WHERE id = 'default'`).get() as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      name: String(row.name),
      lang: row.lang as Language,
      verifyMode: row.verify_mode as VerifyMode,
      runtime: row.runtime as RuntimeKind,
      maxConcurrentWorkers: normalizeMaxConcurrentWorkers(
        row.max_concurrent_workers == null ? undefined : Number(row.max_concurrent_workers),
        3,
      ),
      importSources: parseJson<string[]>(String(row.import_sources_json), []),
      notifications: parseJson<NotificationSinkConfig>(String(row.notifications_json), {}),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  getProject(): Project {
    const project = this.readProjectRow();
    if (!project) {
      throw new RepositoryError('not_initialized', 'Project is not initialized in this directory');
    }
    return project;
  }

  updateProjectSettings(
    patch: Partial<Pick<Project, 'name' | 'lang' | 'verifyMode' | 'runtime' | 'maxConcurrentWorkers' | 'notifications'>>,
  ): Project {
    return this.transaction(() => {
      const current = this.getProject();
      const updated: Project = {
        ...current,
        ...patch,
        maxConcurrentWorkers:
          patch.maxConcurrentWorkers !== undefined
            ? normalizeMaxConcurrentWorkers(patch.maxConcurrentWorkers, current.maxConcurrentWorkers ?? 3)
            : current.maxConcurrentWorkers ?? 3,
        notifications: patch.notifications ? { ...current.notifications, ...patch.notifications } : current.notifications,
        updatedAt: new Date().toISOString(),
      };
      this.db
        .prepare(
          `UPDATE projects SET name = ?, lang = ?, verify_mode = ?, runtime = ?, max_concurrent_workers = ?, notifications_json = ?, updated_at = ? WHERE id = 'default'`,
        )
        .run(
          updated.name,
          updated.lang,
          updated.verifyMode,
          updated.runtime,
          updated.maxConcurrentWorkers ?? 3,
          JSON.stringify(updated.notifications),
          updated.updatedAt,
        );
      return updated;
    });
  }

  getProjectConfig(): ProjectConfig {
    return readProjectConfig(this.root);
  }

  /**
   * Resolve live `autoDispatch` setting from project config + project/team origin.
   * Re-reads `.tmpa/config.json` dynamically so config changes take effect without restart.
   */
  isAutoDispatchEnabled(): boolean {
    const config = this.getProjectConfig();
    let project: Project | null = null;
    let team: TeamState | null = null;
    try {
      project = this.readProjectRow();
      team = this.getTeam();
    } catch {
      // Fail safe if DB is not yet initialized.
    }
    return resolveAutoDispatch({ config, project, team });
  }

  /**
   * Sync declarative `.tmpa/config.json` (or `tmpa.config.json`) fields such as `goal`
   * into hub.db without overwriting unrelated user state. Safe on read-only DBs.
   */
  syncProjectConfig(): ProjectConfig {
    const cfg = readProjectConfig(this.root);
    const configGoal = typeof cfg.goal === 'string' ? cfg.goal.trim() : '';
    const configMilestone = typeof cfg.currentMilestone === 'string' ? cfg.currentMilestone.trim() : '';
    if (!configGoal && !configMilestone) return cfg;

    try {
      if (configGoal) {
        const currentRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'plan_goal'`).get() as
          | { value: string }
          | undefined;
        const syncedRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'config_goal_synced'`).get() as
          | { value: string }
          | undefined;
        const currentGoal = currentRow?.value?.trim() ?? '';
        const lastSynced = syncedRow?.value?.trim() ?? '';
        if (!currentGoal || configGoal !== lastSynced) {
          this.transaction(() => {
            this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(configGoal);
            this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_goal_synced', ?)`).run(configGoal);
          });
        }
      }
      if (configMilestone) {
        const curMsRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'current_milestone'`).get() as
          | { value: string }
          | undefined;
        const syncedMsRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'config_milestone_synced'`).get() as
          | { value: string }
          | undefined;
        const currentMs = curMsRow?.value?.trim() ?? '';
        const lastSyncedMs = syncedMsRow?.value?.trim() ?? '';
        if (!currentMs || configMilestone !== lastSyncedMs) {
          this.transaction(() => {
            this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('current_milestone', ?)`).run(configMilestone);
            this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_milestone_synced', ?)`).run(configMilestone);
          });
        }
      }
    } catch {
      // Safe fallback if DB is read-only or not yet initialized
    }
    return cfg;
  }

  /**
   * Persist project configuration patch to `.tmpa/config.json` and sync `goal`/`currentMilestone` into hub.db.
   */
  updateProjectConfig(patch: Partial<ProjectConfig>): ProjectConfig {
    const next = writeProjectConfig(this.root, patch);
    if (typeof patch.goal === 'string' || typeof patch.currentMilestone === 'string') {
      this.transaction(() => {
        this.getProject();
        if (typeof patch.goal === 'string') {
          const trimmed = patch.goal.trim();
          this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(trimmed);
          this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_goal_synced', ?)`).run(trimmed);
        }
        if (typeof patch.currentMilestone === 'string') {
          const trimmedMs = patch.currentMilestone.trim();
          this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('current_milestone', ?)`).run(trimmedMs);
          this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_milestone_synced', ?)`).run(trimmedMs);
        }
      });
    }
    return next;
  }

  /**
   * Update project plan goal in hub.db (without wiping milestones or plan items)
   * and persist to `.tmpa/config.json`.
   */
  setPlanGoal(goal: string, options: { writeConfig?: boolean } = {}): Plan {
    const trimmed = goal.trim();
    this.transaction(() => {
      this.getProject();
      this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(trimmed);
      if (options.writeConfig !== false) {
        this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('config_goal_synced', ?)`).run(trimmed);
      }
    });
    if (options.writeConfig !== false) {
      writeProjectConfig(this.root, { goal: trimmed });
    }
    return this.getPlan();
  }

  getPlan(): Plan {
    const cfg = readProjectConfig(this.root);
    const goalRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'plan_goal'`).get() as
      | { value: string }
      | undefined;
    const dbGoal = goalRow?.value?.trim() ?? '';
    const resolvedGoal = dbGoal || (typeof cfg.goal === 'string' ? cfg.goal.trim() : '');
    const curMsRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'current_milestone'`).get() as
      | { value: string }
      | undefined;
    const cfgMs = typeof cfg.currentMilestone === 'string' ? cfg.currentMilestone.trim() : '';
    const dbMs = curMsRow?.value?.trim() ?? '';
    const resolvedCurrentMilestone = cfgMs || dbMs || null;
    const msRows = this.db
      .prepare(`SELECT id, title, due, sort_order FROM milestones ORDER BY sort_order ASC, id ASC`)
      .all() as Array<Record<string, unknown>>;
    const itemRows = this.db
      .prepare(
        `SELECT id, external_id, kind, title, priority, milestone_id, source, acceptance_criteria, depends_on_json, status, task_id FROM plan_items ORDER BY rowid ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return {
      goal: resolvedGoal,
      ...(resolvedCurrentMilestone ? { currentMilestone: resolvedCurrentMilestone } : {}),
      milestones: msRows.map((r) => ({
        id: String(r.id),
        title: String(r.title),
        due: r.due == null ? null : String(r.due),
        order: Number(r.sort_order),
      })),
      items: itemRows.map((r) => ({
        id: String(r.id),
        externalId: r.external_id == null ? null : String(r.external_id),
        kind: r.kind as PlanItemKind,
        title: String(r.title),
        priority: r.priority as Priority,
        milestone: r.milestone_id == null ? null : String(r.milestone_id),
        source: r.source == null ? null : String(r.source),
        acceptanceCriteria: r.acceptance_criteria == null ? null : String(r.acceptance_criteria),
        dependsOn: parseJson<string[]>(String(r.depends_on_json ?? '[]'), []),
        status: r.status as PlanItem['status'],
        taskId: r.task_id == null ? null : Number(r.task_id),
      })),
    };
  }

  setPlan(plan: {
    goal: string;
    milestones: Array<{ id: string; title: string; due?: string | null }>;
    items: Array<{
      id: string;
      externalId?: string | null;
      kind?: PlanItemKind;
      title: string;
      priority?: Priority;
      milestone?: string | null;
      source?: string | null;
      acceptanceCriteria?: string | null;
      dependsOn?: string[];
      status?: PlanItem['status'];
      taskId?: number | null;
    }>;
  }): Plan {
    return this.transaction(() => {
      this.getProject();
      const dagCheck = validatePlanDag(plan.items);
      if (!dagCheck.ok) {
        throw new RepositoryError('invalid_plan_dag', dagCheck.detail);
      }

      this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(plan.goal);
      this.db.exec(`DELETE FROM plan_items; DELETE FROM milestones;`);

      const insertMs = this.db.prepare(
        `INSERT INTO milestones (id, title, due, sort_order) VALUES (?, ?, ?, ?)`,
      );
      const msIds = new Set<string>();
      plan.milestones.forEach((m, index) => {
        if (!m.id.trim() || !m.title.trim()) {
          throw new RepositoryError('invalid_plan', 'Milestone requires non-empty id and title');
        }
        if (msIds.has(m.id)) {
          throw new RepositoryError('invalid_plan', `Duplicate milestone id: ${m.id}`);
        }
        msIds.add(m.id);
        insertMs.run(m.id, m.title.trim(), m.due ?? null, index);
      });

      const insertItem = this.db.prepare(
        `INSERT INTO plan_items (id, external_id, kind, title, priority, milestone_id, source, acceptance_criteria, depends_on_json, status, task_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const itemIds = new Set<string>();
      for (const item of plan.items) {
        if (!item.id.trim() || !item.title.trim()) {
          throw new RepositoryError('invalid_plan', 'Plan item requires non-empty id and title');
        }
        if (itemIds.has(item.id)) {
          throw new RepositoryError('invalid_plan', `Duplicate plan item id: ${item.id}`);
        }
        if (item.milestone && !msIds.has(item.milestone)) {
          throw new RepositoryError('invalid_plan', `Unknown milestone ${item.milestone} on item ${item.id}`);
        }
        itemIds.add(item.id);
        insertItem.run(
          item.id,
          item.externalId ?? null,
          item.kind ?? 'feature',
          item.title.trim(),
          item.priority ?? 'P1',
          item.milestone ?? null,
          item.source ?? null,
          item.acceptanceCriteria ?? null,
          JSON.stringify(item.dependsOn ?? []),
          item.status ?? 'open',
          item.taskId ?? null,
        );
      }
      return this.getPlan();
    });
  }

  getTeam(): TeamState {
    const rows = this.db
      .prepare(`SELECT * FROM team_members ORDER BY is_orchestrator DESC, sort_order ASC, name ASC`)
      .all() as Array<Record<string, unknown>>;
    if (rows.length === 0) return { orchestrator: null, agents: [] };

    const metaRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'team_member_meta'`).get() as
      | { value: string }
      | undefined;
    type TeamMemberExtra = {
      groupName?: string | null;
      groupColor?: string | null;
      deliverable?: string | null;
      worktree?: string | null;
      pid?: number | null;
      cwd?: string | null;
      estimatedTokens?: number | null;
      lastExitCode?: number | null;
      lastError?: string | null;
    };
    const memberMeta = metaRow
      ? parseJson<Record<string, TeamMemberExtra>>(metaRow.value, {})
      : {};

    const toAgent = (r: Record<string, unknown>): Agent => {
      const name = String(r.name);
      const extra = memberMeta[name];
      return {
        name,
        role: String(r.role),
        kind: r.kind as AgentKind,
        runtime: r.runtime as RuntimeKind,
        model: r.model == null ? null : String(r.model),
        permission: r.permission as 'default' | 'auto',
        review: Number(r.review) === 1,
        pane: r.pane == null ? null : String(r.pane),
        session: r.session == null ? null : String(r.session),
        createdBy: r.created_by as 'tmpa' | 'user',
        ...(r.setup === 'brief' ? { setup: 'brief' as const } : {}),
        ...(extra?.groupName !== undefined ? { groupName: extra.groupName } : {}),
        ...(extra?.groupColor !== undefined ? { groupColor: extra.groupColor } : {}),
        ...(extra?.deliverable !== undefined ? { deliverable: extra.deliverable } : {}),
        ...(extra?.worktree !== undefined ? { worktree: extra.worktree } : {}),
        ...(extra?.pid !== undefined ? { pid: extra.pid } : {}),
        ...(extra?.cwd !== undefined ? { cwd: extra.cwd } : {}),
        ...(extra?.estimatedTokens !== undefined ? { estimatedTokens: extra.estimatedTokens } : {}),
        ...(extra?.lastExitCode !== undefined ? { lastExitCode: extra.lastExitCode } : {}),
        ...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
      };
    };

    const orchRow = rows.find((r) => Number(r.is_orchestrator) === 1);
    if (!orchRow) return { orchestrator: null, agents: [] };
    return {
      orchestrator: toAgent(orchRow),
      agents: rows.filter((r) => Number(r.is_orchestrator) !== 1).map(toAgent),
    };
  }

  upsertTeam(team: TeamState): TeamState {
    return this.transaction(() => {
      this.getProject();
      this.db.exec(`DELETE FROM team_members;`);
      if (team.orchestrator === null) {
        this.db.prepare(`DELETE FROM meta WHERE key = 'team_member_meta'`).run();
        return { orchestrator: null, agents: [] };
      }

      const all = [team.orchestrator, ...team.agents];
      const names = new Set<string>();
      const panes = new Set<string>();
      const extraMeta: Record<
        string,
        {
          groupName?: string | null;
          groupColor?: string | null;
          deliverable?: string | null;
          worktree?: string | null;
          pid?: number | null;
          cwd?: string | null;
          estimatedTokens?: number | null;
          lastExitCode?: number | null;
          lastError?: string | null;
        }
      > = {};
      for (const a of all) {
        if (!isValidAgentName(a.name)) {
          throw new RepositoryError('invalid_team', `Invalid agent name: ${a.name}`);
        }
        if (names.has(a.name)) {
          throw new RepositoryError('invalid_team', `Duplicate agent name: ${a.name}`);
        }
        names.add(a.name);
        if (a.pane) {
          if (panes.has(a.pane)) {
            throw new RepositoryError('invalid_team', `Duplicate pane id: ${a.pane}`);
          }
          panes.add(a.pane);
        }
        if (
          a.groupName !== undefined ||
          a.groupColor !== undefined ||
          a.deliverable !== undefined ||
          a.worktree !== undefined ||
          a.pid !== undefined ||
          a.cwd !== undefined ||
          a.estimatedTokens !== undefined ||
          a.lastExitCode !== undefined ||
          a.lastError !== undefined
        ) {
          extraMeta[a.name] = {
            ...(a.groupName !== undefined ? { groupName: a.groupName } : {}),
            ...(a.groupColor !== undefined ? { groupColor: a.groupColor } : {}),
            ...(a.deliverable !== undefined ? { deliverable: a.deliverable } : {}),
            ...(a.worktree !== undefined ? { worktree: a.worktree } : {}),
            ...(a.pid !== undefined ? { pid: a.pid } : {}),
            ...(a.cwd !== undefined ? { cwd: a.cwd } : {}),
            ...(a.estimatedTokens !== undefined ? { estimatedTokens: a.estimatedTokens } : {}),
            ...(a.lastExitCode !== undefined ? { lastExitCode: a.lastExitCode } : {}),
            ...(a.lastError !== undefined ? { lastError: a.lastError } : {}),
          };
        }
      }

      this.db
        .prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('team_member_meta', ?)`)
        .run(JSON.stringify(extraMeta));

      const stmt = this.db.prepare(
        `INSERT INTO team_members (name, role, kind, runtime, model, permission, review, pane, session, created_by, setup, is_orchestrator, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      all.forEach((a, idx) => {
        stmt.run(
          a.name,
          a.role,
          a.kind,
          a.runtime,
          a.model,
          a.permission,
          a.review ? 1 : 0,
          a.pane,
          a.session,
          a.createdBy,
          a.setup ?? null,
          idx === 0 ? 1 : 0,
          idx,
        );
      });
      return this.getTeam();
    });
  }

  updateTeamMemberRuntimeMeta(
    name: string,
    patch: Partial<Pick<Agent, 'pid' | 'cwd' | 'estimatedTokens' | 'lastExitCode' | 'lastError' | 'worktree'>>,
  ): void {
    this.transaction(() => {
      const metaRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'team_member_meta'`).get() as
        | { value: string }
        | undefined;
      const meta = metaRow ? parseJson<Record<string, Record<string, unknown>>>(metaRow.value, {}) : {};
      meta[name] = { ...(meta[name] ?? {}), ...patch };
      this.db
        .prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('team_member_meta', ?)`)
        .run(JSON.stringify(meta));
    });
  }

  getTasks(): TaskState {
    const nextRow = this.db.prepare(`SELECT value FROM meta WHERE key = 'next_task_id'`).get() as
      | { value: string }
      | undefined;
    const taskRows = this.db.prepare(`SELECT * FROM tasks ORDER BY id ASC`).all() as Array<Record<string, unknown>>;
    const histRows = this.db
      .prepare(`SELECT task_id, ts, step, by_actor FROM task_history ORDER BY id ASC`)
      .all() as Array<Record<string, unknown>>;

    const histMap = new Map<number, TaskHistory[]>();
    for (const h of histRows) {
      const tid = Number(h.task_id);
      const list = histMap.get(tid) ?? [];
      list.push({
        ts: Number(h.ts),
        step: h.step as Step,
        by: h.by_actor == null ? null : String(h.by_actor),
      });
      histMap.set(tid, list);
    }

    const tasks: Task[] = taskRows.map((r) => {
      const id = Number(r.id);
      return {
        id,
        title: String(r.title),
        agent: r.agent == null ? null : String(r.agent),
        step: r.step as Step,
        since: Number(r.since),
        planItemId: r.plan_item_id == null ? null : String(r.plan_item_id),
        milestoneId: r.milestone_id == null ? null : String(r.milestone_id),
        priority: r.priority as Priority,
        acceptanceCriteria: r.acceptance_criteria == null ? null : String(r.acceptance_criteria),
        externalId: r.external_id == null ? null : String(r.external_id),
        dependsOn: parseJson<number[]>(String(r.depends_on_json ?? '[]'), []),
        worktreePath: r.worktree_path == null ? null : String(r.worktree_path),
        worktreeBranch: r.worktree_branch == null ? null : String(r.worktree_branch),
        history: histMap.get(id) ?? [],
      };
    });

    const maxId = tasks.reduce((max, t) => Math.max(max, t.id), 0);
    const metaNext = Number(nextRow?.value ?? '1');
    return {
      next: Math.max(maxId + 1, Number.isSafeInteger(metaNext) ? metaNext : 1),
      tasks,
    };
  }

  private saveTasksState(state: TaskState): void {
    this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('next_task_id', ?)`).run(String(state.next));
    const upsertTask = this.db.prepare(
      `INSERT INTO tasks (id, title, agent, step, since, plan_item_id, milestone_id, priority, acceptance_criteria, external_id, depends_on_json, worktree_path, worktree_branch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         agent = excluded.agent,
         step = excluded.step,
         since = excluded.since,
         plan_item_id = excluded.plan_item_id,
         milestone_id = excluded.milestone_id,
         priority = excluded.priority,
         acceptance_criteria = excluded.acceptance_criteria,
         external_id = excluded.external_id,
         depends_on_json = excluded.depends_on_json,
         worktree_path = excluded.worktree_path,
         worktree_branch = excluded.worktree_branch`,
    );
    const countHist = this.db.prepare(`SELECT COUNT(*) AS c FROM task_history WHERE task_id = ?`);
    const insertHist = this.db.prepare(
      `INSERT INTO task_history (task_id, ts, step, by_actor) VALUES (?, ?, ?, ?)`,
    );

    for (const task of state.tasks) {
      upsertTask.run(
        task.id,
        task.title,
        task.agent,
        task.step,
        task.since,
        task.planItemId,
        task.milestoneId,
        task.priority,
        task.acceptanceCriteria,
        task.externalId,
        JSON.stringify(task.dependsOn ?? []),
        task.worktreePath ?? null,
        task.worktreeBranch ?? null,
      );
      const existingCount = Number((countHist.get(task.id) as { c: number }).c);
      for (let i = existingCount; i < task.history.length; i += 1) {
        const h = task.history[i];
        insertHist.run(task.id, h.ts, h.step, h.by);
      }
    }
  }

  addTask(
    title: string,
    options: {
      ts?: number;
      planItemId?: string | null;
      milestoneId?: string | null;
      priority?: Priority;
      acceptanceCriteria?: string | null;
      externalId?: string | null;
      dependsOn?: number[];
    } = {},
  ): Task {
    return this.transaction(() => {
      this.getProject();
      const ts = Math.round((options.ts ?? Date.now() / 1000) * 10) / 10;
      const current = this.getTasks();
      const next = addTaskToState(current, title, ts, options);
      this.saveTasksState(next);
      const created = next.tasks.at(-1)!;
      if (created.planItemId) {
        this.db
          .prepare(`UPDATE plan_items SET task_id = ?, status = 'in_progress' WHERE id = ?`)
          .run(created.id, created.planItemId);
      }
      return created;
    });
  }

  setTaskWorktree(taskId: number, worktreePath: string | null, worktreeBranch: string | null): void {
    this.db
      .prepare(`UPDATE tasks SET worktree_path = ?, worktree_branch = ? WHERE id = ?`)
      .run(worktreePath, worktreeBranch, taskId);
  }

  updateQueuedTask(
    taskId: number,
    patch: {
      title?: string;
      milestoneId?: string | null;
      priority?: Priority;
      dependsOn?: number[];
      acceptanceCriteria?: string | null;
    },
  ): Task | null {
    return this.transaction(() => {
      const existing = this.getTasks().tasks.find((t) => t.id === taskId);
      if (!existing || existing.step !== 'queued') {
        return null;
      }
      const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
      const nextMilestoneId = patch.milestoneId !== undefined ? patch.milestoneId : existing.milestoneId;
      const nextPriority = patch.priority !== undefined ? patch.priority : existing.priority;
      const nextCriteria =
        patch.acceptanceCriteria !== undefined ? patch.acceptanceCriteria : existing.acceptanceCriteria;
      const nextDeps =
        patch.dependsOn !== undefined
          ? Array.from(
              new Set(
                patch.dependsOn.filter(
                  (id) => Number.isSafeInteger(id) && id > 0 && id !== taskId,
                ),
              ),
            )
          : (existing.dependsOn ?? []);

      this.db
        .prepare(
          `UPDATE tasks SET title = ?, milestone_id = ?, priority = ?, acceptance_criteria = ?, depends_on_json = ? WHERE id = ? AND step = 'queued'`,
        )
        .run(
          nextTitle,
          nextMilestoneId ?? null,
          nextPriority,
          nextCriteria ?? null,
          JSON.stringify(nextDeps),
          taskId,
        );

      if (existing.planItemId) {
        this.db
          .prepare(`UPDATE plan_items SET task_id = ?, status = 'in_progress' WHERE id = ?`)
          .run(taskId, existing.planItemId);
      }
      return this.getTasks().tasks.find((t) => t.id === taskId) ?? null;
    });
  }

  private appendEventRow(rec: ReturnType<typeof normalizeEvent>): Event {
    const info = this.db
      .prepare(
        `INSERT INTO events (ts, who, kind, text, task, to_actor, file) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(rec.ts, rec.who, rec.kind, rec.text, rec.task, rec.to, rec.file);
    return { ...rec, n: Number(info.lastInsertRowid) };
  }

  recordEvent(input: unknown): { state: TaskState; events: Event[]; verifyItem?: VerifyItem } {
    return this.transaction(() => {
      const project = this.getProject();
      const team = this.getTeam();
      const taskState = this.getTasks();
      const event = normalizeEvent(input);

      const applied = applyTaskEvent(taskState, event, team, project.verifyMode);
      if (applied.error) {
        throw new RepositoryError(
          `rule.${applied.error}`,
          t(`rule.${applied.error}` as MessageKey, {}, project.lang),
          applied.error,
        );
      }

      let nextState = applied.state;
      const recorded: Event[] = [this.appendEventRow(event)];
      let createdVerify: VerifyItem | undefined;

      if (event.kind === 'accept' && project.verifyMode === 'none') {
        const doneEvt = normalizeEvent({
          ts: event.ts,
          who: event.who,
          kind: 'done',
          text: t('event.autoDone', {}, project.lang),
          task: event.task,
          file: null,
        });
        const doneRes = applyTaskEvent(nextState, doneEvt, team, project.verifyMode);
        if (doneRes.error) {
          throw new RepositoryError(
            `rule.${doneRes.error}`,
            t(`rule.${doneRes.error}` as MessageKey, {}, project.lang),
            doneRes.error,
          );
        }
        nextState = doneRes.state;
        recorded.push(this.appendEventRow(doneEvt));
      } else if (event.kind === 'accept' && project.verifyMode === 'human' && event.task !== null) {
        const targetTask = nextState.tasks.find((item) => item.id === event.task)!;
        createdVerify = this.insertVerifyRow({
          taskId: targetTask.id,
          kind: 'verify',
          title: `Task #${targetTask.id}: ${targetTask.title}`,
          summary: targetTask.acceptanceCriteria
            ? `${event.text}\nCriteria: ${targetTask.acceptanceCriteria}`
            : event.text || 'Ready for human verification',
          sourceAgent: targetTask.agent ?? event.who,
          options: ['Pass', 'Reject'],
          urgency: targetTask.priority === 'P0' ? 'high' : 'normal',
          createdAt: event.ts,
        });
      }

      this.saveTasksState(nextState);

      if (event.task !== null) {
        const updatedTask = nextState.tasks.find((item) => item.id === event.task);
        if (updatedTask?.planItemId) {
          const itemStatus = updatedTask.step === 'done' ? 'done' : 'in_progress';
          this.db.prepare(`UPDATE plan_items SET status = ? WHERE id = ?`).run(itemStatus, updatedTask.planItemId);
        }
      }

      return { state: nextState, events: recorded, verifyItem: createdVerify };
    });
  }

  private insertVerifyRow(input: {
    taskId: number | null;
    kind: VerifyKind;
    title: string;
    summary: string;
    sourceAgent: string | null;
    options: string[];
    urgency: 'normal' | 'high';
    createdAt: number;
  }): VerifyItem {
    const info = this.db
      .prepare(
        `INSERT INTO verify_queue (task_id, kind, title, summary, source_agent, options_json, urgency, status, note, attachments_json, created_at, resolved_at, resolved_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, '[]', ?, NULL, NULL)`,
      )
      .run(
        input.taskId,
        input.kind,
        input.title,
        input.summary,
        input.sourceAgent,
        JSON.stringify(input.options),
        input.urgency,
        input.createdAt,
      );
    return this.getVerifyItem(Number(info.lastInsertRowid))!;
  }

  getVerifyItem(id: number): VerifyItem | null {
    const r = this.db.prepare(`SELECT * FROM verify_queue WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: Number(r.id),
      taskId: r.task_id == null ? null : Number(r.task_id),
      kind: r.kind as VerifyKind,
      title: String(r.title),
      summary: String(r.summary),
      sourceAgent: r.source_agent == null ? null : String(r.source_agent),
      options: parseJson<string[]>(String(r.options_json), []),
      urgency: r.urgency as 'normal' | 'high',
      status: r.status as VerifyStatus,
      note: r.note == null ? null : String(r.note),
      attachments: parseJson<string[]>(String(r.attachments_json), []),
      createdAt: Number(r.created_at),
      resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
      resolvedBy: r.resolved_by == null ? null : String(r.resolved_by),
    };
  }

  listVerifyQueue(status?: VerifyStatus): VerifyItem[] {
    const rows = status
      ? (this.db
          .prepare(
            `SELECT * FROM verify_queue WHERE status = ? ORDER BY CASE urgency WHEN 'high' THEN 0 ELSE 1 END, id ASC`,
          )
          .all(status) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM verify_queue ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, CASE urgency WHEN 'high' THEN 0 ELSE 1 END, id ASC`,
          )
          .all() as Array<Record<string, unknown>>);

    return rows.map((r) => ({
      id: Number(r.id),
      taskId: r.task_id == null ? null : Number(r.task_id),
      kind: r.kind as VerifyKind,
      title: String(r.title),
      summary: String(r.summary),
      sourceAgent: r.source_agent == null ? null : String(r.source_agent),
      options: parseJson<string[]>(String(r.options_json), []),
      urgency: r.urgency as 'normal' | 'high',
      status: r.status as VerifyStatus,
      note: r.note == null ? null : String(r.note),
      attachments: parseJson<string[]>(String(r.attachments_json), []),
      createdAt: Number(r.created_at),
      resolvedAt: r.resolved_at == null ? null : Number(r.resolved_at),
      resolvedBy: r.resolved_by == null ? null : String(r.resolved_by),
    }));
  }

  askHuman(input: {
    title: string;
    summary: string;
    taskId?: number | null;
    sourceAgent?: string | null;
    options?: string[];
    urgency?: 'normal' | 'high';
  }): { item: VerifyItem; event: Event } {
    return this.transaction(() => {
      this.getProject();
      const ts = Math.round((Date.now() / 1000) * 10) / 10;
      const item = this.insertVerifyRow({
        taskId: input.taskId ?? null,
        kind: 'decision',
        title: input.title.trim(),
        summary: input.summary.trim(),
        sourceAgent: input.sourceAgent ?? null,
        options: input.options ?? ['Approve', 'Reject'],
        urgency: input.urgency ?? 'high',
        createdAt: ts,
      });
      const event = this.appendEventRow(
        normalizeEvent({
          ts,
          who: input.sourceAgent ?? 'lead',
          kind: 'you',
          text: `${item.title}: ${item.summary}`,
          task: input.taskId ?? null,
        }),
      );
      return { item, event };
    });
  }

  submitVerify(input: {
    id: number;
    decision: 'pass' | 'reject' | 'skip';
    note?: string;
    attachments?: string[];
    by?: string;
  }): { item: VerifyItem; events: Event[] } {
    return this.transaction(() => {
      const project = this.getProject();
      const existing = this.getVerifyItem(input.id);
      if (!existing) {
        throw new RepositoryError('not_found', `Verify item ${input.id} not found`);
      }
      if (existing.status !== 'pending') {
        throw new RepositoryError('already_resolved', `Verify item ${input.id} is already ${existing.status}`);
      }

      const ts = Math.round((Date.now() / 1000) * 10) / 10;
      const by = input.by?.trim() || 'user';
      const note = input.note?.trim() || null;
      const statusMap: Record<'pass' | 'reject' | 'skip', VerifyStatus> = {
        pass: 'passed',
        reject: 'rejected',
        skip: 'skipped',
      };
      const nextStatus = statusMap[input.decision];

      this.db
        .prepare(
          `UPDATE verify_queue SET status = ?, note = ?, attachments_json = ?, resolved_at = ?, resolved_by = ? WHERE id = ?`,
        )
        .run(
          nextStatus,
          note,
          JSON.stringify(input.attachments ?? existing.attachments),
          ts,
          by,
          input.id,
        );

      const events: Event[] = [];
      if (existing.taskId !== null && input.decision !== 'skip') {
        const team = this.getTeam();
        const taskState = this.getTasks();
        const task = taskState.tasks.find((tItem) => tItem.id === existing.taskId);
        if (task && task.step === 'verify') {
          const evtKind = input.decision === 'pass' ? 'verify_pass' : 'verify_reject';
          const evt = normalizeEvent({
            ts,
            who: by,
            kind: evtKind,
            text: note || (input.decision === 'pass' ? 'Verified pass' : 'Rejected by human verifier'),
            task: existing.taskId,
          });
          const res = applyTaskEvent(taskState, evt, team, project.verifyMode);
          if (res.error) {
            throw new RepositoryError(`rule.${res.error}`, res.error, res.error);
          }
          this.saveTasksState(res.state);
          events.push(this.appendEventRow(evt));
          if (task.planItemId) {
            const pStatus = input.decision === 'pass' ? 'done' : 'in_progress';
            this.db.prepare(`UPDATE plan_items SET status = ? WHERE id = ?`).run(pStatus, task.planItemId);
          }
        }
      } else {
        const evt = normalizeEvent({
          ts,
          who: by,
          kind: input.decision === 'reject' ? 'verify_reject' : input.decision === 'pass' ? 'verify_pass' : 'note',
          text: `${existing.title} -> ${nextStatus}${note ? `: ${note}` : ''}`,
          task: existing.taskId,
        });
        events.push(this.appendEventRow(evt));
      }

      return { item: this.getVerifyItem(input.id)!, events };
    });
  }

  appendChat(input: { who: string; to?: string | null; text: string; attachments?: ChatAttachment[] }): {
    message: ChatMessage;
    event: Event;
  } {
    return this.transaction(() => {
      this.getProject();
      const ts = Math.round((Date.now() / 1000) * 10) / 10;
      const attachments = input.attachments ?? [];
      const info = this.db
        .prepare(`INSERT INTO chat_messages (ts, who, to_actor, text, attachments_json) VALUES (?, ?, ?, ?, ?)`)
        .run(ts, input.who.trim() || 'user', input.to ?? null, input.text.trim(), JSON.stringify(attachments));
      const row = this.db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(Number(info.lastInsertRowid)) as Record<
        string,
        unknown
      >;
      const message: ChatMessage = {
        id: Number(row.id),
        ts: Number(row.ts),
        who: String(row.who),
        to: row.to_actor == null ? null : String(row.to_actor),
        text: String(row.text),
        attachments: parseJson<ChatAttachment[]>(String(row.attachments_json), []),
      };
      const event = this.appendEventRow(
        normalizeEvent({
          ts,
          who: message.who,
          kind: 'chat',
          text: message.text,
          task: null,
        }),
      );
      return { message, event };
    });
  }

  postMailbox(input: {
    kind: MailboxKind;
    fromAgent: string;
    toAgent?: string | null;
    taskId?: number | null;
    summary: string;
    options?: string[];
    ts?: number;
  }): MailboxMessage {
    return this.transaction(() => {
      this.getProject();
      if (!['worker_done', 'escalation', 'question'].includes(input.kind)) {
        throw new RepositoryError('invalid_mailbox', `Unsupported mailbox kind: ${String(input.kind)}`);
      }
      const fromAgent = input.fromAgent.trim();
      const summary = input.summary.trim();
      if (!fromAgent || !summary) {
        throw new RepositoryError('invalid_mailbox', 'Mailbox message requires non-empty fromAgent and summary');
      }
      const ts = Math.round((input.ts ?? Date.now() / 1000) * 10) / 10;
      const info = this.db
        .prepare(
          `INSERT INTO mailbox_messages (ts, kind, from_agent, to_actor, task_id, summary, options_json, status, handled_by, handled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL)`,
        )
        .run(
          ts,
          input.kind,
          fromAgent,
          input.toAgent ?? null,
          input.taskId ?? null,
          summary,
          JSON.stringify(input.options ?? []),
        );
      return this.getMailboxMessage(Number(info.lastInsertRowid))!;
    });
  }

  getMailboxMessage(id: number): MailboxMessage | null {
    const r = this.db.prepare(`SELECT * FROM mailbox_messages WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: Number(r.id),
      ts: Number(r.ts),
      kind: r.kind as MailboxKind,
      fromAgent: String(r.from_agent),
      toAgent: r.to_actor == null ? null : String(r.to_actor),
      taskId: r.task_id == null ? null : Number(r.task_id),
      summary: String(r.summary),
      options: parseJson<string[]>(String(r.options_json), []),
      status: r.status as MailboxStatus,
      handledBy: r.handled_by == null ? null : String(r.handled_by),
      handledAt: r.handled_at == null ? null : Number(r.handled_at),
    };
  }

  listMailbox(status?: MailboxStatus): MailboxMessage[] {
    const rows = status
      ? (this.db
          .prepare(`SELECT * FROM mailbox_messages WHERE status = ? ORDER BY id ASC`)
          .all(status) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM mailbox_messages ORDER BY id ASC`)
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      kind: r.kind as MailboxKind,
      fromAgent: String(r.from_agent),
      toAgent: r.to_actor == null ? null : String(r.to_actor),
      taskId: r.task_id == null ? null : Number(r.task_id),
      summary: String(r.summary),
      options: parseJson<string[]>(String(r.options_json), []),
      status: r.status as MailboxStatus,
      handledBy: r.handled_by == null ? null : String(r.handled_by),
      handledAt: r.handled_at == null ? null : Number(r.handled_at),
    }));
  }

  resolveMailbox(
    id: number,
    status: 'handled' | 'dismissed',
    handledBy = 'deputy',
    ts?: number,
  ): MailboxMessage {
    return this.transaction(() => {
      const existing = this.getMailboxMessage(id);
      if (!existing) {
        throw new RepositoryError('not_found', `Mailbox message ${id} not found`);
      }
      const handledAt = Math.round((ts ?? Date.now() / 1000) * 10) / 10;
      this.db
        .prepare(`UPDATE mailbox_messages SET status = ?, handled_by = ?, handled_at = ? WHERE id = ?`)
        .run(status, handledBy, handledAt, id);
      return this.getMailboxMessage(id)!;
    });
  }

  private rowToInboxItem(r: Record<string, unknown>): OrchestratorInboxItem {
    return {
      id: Number(r.id),
      ts: Number(r.ts),
      source: r.source as InboxSource,
      fromActor: String(r.from_actor),
      targetController: r.target_controller === 'deputy' ? 'deputy' : 'lead',
      text: String(r.text),
      contextRef: r.context_ref == null ? null : String(r.context_ref),
      chatMessageId: r.chat_message_id == null ? null : Number(r.chat_message_id),
      status: r.status as InboxStatus,
      grillCard: r.grill_card_json ? parseJson<GrillQuestionCard | null>(String(r.grill_card_json), null) : null,
      replyText: r.reply_text == null ? null : String(r.reply_text),
      repliedBy: r.replied_by == null ? null : String(r.replied_by),
      repliedAt: r.replied_at == null ? null : Number(r.replied_at),
    };
  }

  enqueueOrchestratorInbox(input: {
    source: InboxSource;
    fromActor?: string;
    targetController?: 'lead' | 'deputy';
    text: string;
    contextRef?: string | null;
    chatMessageId?: number | null;
    grillCard?: GrillQuestionCard | null;
    ts?: number;
  }): OrchestratorInboxItem {
    return this.transaction(() => {
      this.getProject();
      const text = input.text.trim();
      if (!text) {
        throw new RepositoryError('invalid_inbox', 'Inbox item requires non-empty text');
      }
      const ts = Math.round((input.ts ?? Date.now() / 1000) * 10) / 10;
      const targetController = input.targetController === 'deputy' ? 'deputy' : 'lead';
      const info = this.db
        .prepare(
          `INSERT INTO orchestrator_inbox (ts, source, from_actor, target_controller, text, context_ref, chat_message_id, status, grill_card_json, reply_text, replied_by, replied_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, NULL)`,
        )
        .run(
          ts,
          input.source,
          input.fromActor?.trim() || 'user',
          targetController,
          text,
          input.contextRef ?? null,
          input.chatMessageId ?? null,
          input.grillCard ? JSON.stringify(input.grillCard) : null,
        );
      return this.getInboxItem(Number(info.lastInsertRowid))!;
    });
  }

  getInboxItem(id: number): OrchestratorInboxItem | null {
    const r = this.db.prepare(`SELECT * FROM orchestrator_inbox WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToInboxItem(r) : null;
  }

  listOrchestratorInbox(options: { status?: InboxStatus; limit?: number } = {}): OrchestratorInboxItem[] {
    const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)));
    const rows = options.status
      ? (this.db
          .prepare(`SELECT * FROM orchestrator_inbox WHERE status = ? ORDER BY id DESC LIMIT ?`)
          .all(options.status, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(`SELECT * FROM orchestrator_inbox ORDER BY id DESC LIMIT ?`)
          .all(limit) as Array<Record<string, unknown>>);
    return rows.reverse().map((r) => this.rowToInboxItem(r));
  }

  pullOrchestratorInbox(options: { limit?: number; claim?: boolean; claimBy?: string } = {}): OrchestratorInboxItem[] {
    return this.transaction(() => {
      this.getProject();
      const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 20)));
      const rows = this.db
        .prepare(`SELECT * FROM orchestrator_inbox WHERE status = 'pending' ORDER BY id ASC LIMIT ?`)
        .all(limit) as Array<Record<string, unknown>>;
      const items = rows.map((r) => this.rowToInboxItem(r));
      if (options.claim && items.length > 0) {
        const claimStmt = this.db.prepare(
          `UPDATE orchestrator_inbox SET status = 'processing', replied_by = ? WHERE id = ? AND status = 'pending'`,
        );
        const claimActor = options.claimBy?.trim() || 'lead';
        for (const item of items) {
          claimStmt.run(claimActor, item.id);
          item.status = 'processing';
          item.repliedBy = claimActor;
        }
      }
      return items;
    });
  }

  claimOrchestratorInboxItem(id: number, claimBy = 'lead'): OrchestratorInboxItem | null {
    return this.transaction(() => {
      this.getProject();
      const actor = claimBy.trim() || 'lead';
      const info = this.db
        .prepare(
          `UPDATE orchestrator_inbox SET status = 'processing', replied_by = ? WHERE id = ? AND status = 'pending'`,
        )
        .run(actor, id);
      if (info.changes === 0) return null;
      return this.getInboxItem(id);
    });
  }

  replyOrchestratorInbox(input: {
    id: number;
    replyText: string;
    repliedBy?: string;
    grillCard?: GrillQuestionCard | null;
    postToChat?: boolean;
    ts?: number;
  }): { item: OrchestratorInboxItem; chatMessage?: ChatMessage } {
    return this.transaction(() => {
      this.getProject();
      const existing = this.getInboxItem(input.id);
      if (!existing) {
        throw new RepositoryError('not_found', `Inbox item ${input.id} not found`);
      }
      const replyText = input.replyText.trim();
      if (!replyText) {
        throw new RepositoryError('invalid_inbox', 'Reply text cannot be empty');
      }
      const ts = Math.round((input.ts ?? Date.now() / 1000) * 10) / 10;
      const repliedBy = input.repliedBy?.trim() || existing.targetController || 'lead';
      const nextGrillJson =
        input.grillCard !== undefined
          ? input.grillCard
            ? JSON.stringify(input.grillCard)
            : null
          : existing.grillCard
            ? JSON.stringify(existing.grillCard)
            : null;

      this.db
        .prepare(
          `UPDATE orchestrator_inbox SET status = 'replied', reply_text = ?, replied_by = ?, replied_at = ?, grill_card_json = ? WHERE id = ?`,
        )
        .run(replyText, repliedBy, ts, nextGrillJson, input.id);

      // If this inbox item came from a prototype review that hasn't been acknowledged yet, mark it acknowledged!
      if (existing.source === 'prototype_review' && existing.contextRef) {
        const rev = this.getPrototypeReview(existing.contextRef);
        if (rev && (rev.deliveryStatus === 'none' || rev.deliveryStatus === 'pending' || !rev.deliveryStatus)) {
          this.db
            .prepare(
              `UPDATE prototype_reviews
               SET delivery_status = 'acknowledged', delivery_by = ?, delivery_note = ?, delivery_at = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(repliedBy, replyText.slice(0, 240), ts, ts, rev.id);
        }
      }

      let chatMessage: ChatMessage | undefined;
      if (input.postToChat !== false) {
        const info = this.db
          .prepare(`INSERT INTO chat_messages (ts, who, to_actor, text, attachments_json) VALUES (?, ?, ?, ?, '[]')`)
          .run(ts, repliedBy, existing.fromActor, replyText);
        const row = this.db
          .prepare(`SELECT * FROM chat_messages WHERE id = ?`)
          .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
        chatMessage = {
          id: Number(row.id),
          ts: Number(row.ts),
          who: String(row.who),
          to: row.to_actor == null ? null : String(row.to_actor),
          text: String(row.text),
          attachments: [],
        };
        this.appendEventRow(
          normalizeEvent({
            ts,
            who: repliedBy,
            kind: 'chat',
            text: replyText,
            task: null,
          }),
        );
      }

      return { item: this.getInboxItem(input.id)!, chatMessage };
    });
  }

  listChat(limit = 100): ChatMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM chat_messages ORDER BY id DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      who: String(r.who),
      to: r.to_actor == null ? null : String(r.to_actor),
      text: String(r.text),
      attachments: parseJson<ChatAttachment[]>(String(r.attachments_json), []),
    }));
  }

  saveAttachment(record: { id: string; mime: string; size: number; path: string }): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO attachments (id, mime, size, path, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(record.id, record.mime, record.size, record.path, Date.now() / 1000);
  }

  getAttachment(id: string): { id: string; mime: string; size: number; path: string } | null {
    const row = this.db.prepare(`SELECT id, mime, size, path FROM attachments WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      mime: String(row.mime),
      size: Number(row.size),
      path: String(row.path),
    };
  }

  upsertPaneSnapshots(snapshots: readonly PaneSnapshot[]): void {
    this.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT INTO pane_snapshots (name, pane_id, runtime, kind, status, interrupted, since, last_heartbeat_at, last_activity_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET
           pane_id = excluded.pane_id,
           runtime = excluded.runtime,
           kind = excluded.kind,
           status = excluded.status,
           interrupted = excluded.interrupted,
           since = excluded.since,
           last_heartbeat_at = excluded.last_heartbeat_at,
           last_activity_at = excluded.last_activity_at`,
      );
      for (const s of snapshots) {
        stmt.run(
          s.name,
          s.paneId,
          s.runtime,
          s.kind,
          s.status,
          s.interrupted,
          s.since,
          s.lastHeartbeatAt,
          s.lastActivityAt ?? null,
        );
      }
    });
  }

  listPaneSnapshots(): PaneSnapshot[] {
    const rows = this.db.prepare(`SELECT * FROM pane_snapshots ORDER BY name ASC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      name: String(r.name),
      paneId: r.pane_id == null ? null : String(r.pane_id),
      runtime: r.runtime as RuntimeKind,
      kind: r.kind == null ? null : (String(r.kind) as AgentKind),
      status: r.status as AgentStatus,
      interrupted: r.interrupted == null ? null : String(r.interrupted),
      since: r.since == null ? null : Number(r.since),
      lastHeartbeatAt: Number(r.last_heartbeat_at),
      lastActivityAt: r.last_activity_at == null ? null : Number(r.last_activity_at),
    }));
  }

  readEvents(after = 0, limit = 500): EventBatch {
    const rows = this.db
      .prepare(`SELECT n, ts, who, kind, text, task, to_actor, file FROM events WHERE n > ? ORDER BY n ASC LIMIT ?`)
      .all(after, limit) as Array<Record<string, unknown>>;
    const items: Event[] = rows.map((r) => ({
      n: Number(r.n),
      ts: Number(r.ts),
      who: String(r.who),
      kind: r.kind as Event['kind'],
      text: String(r.text),
      task: r.task == null ? null : Number(r.task),
      to: r.to_actor == null ? null : String(r.to_actor),
      file: r.file == null ? null : String(r.file),
    }));
    const next = items.length > 0 ? items.at(-1)!.n : after;
    return { items, next };
  }

  /**
   * D10: Read the latest `limit` events ordered by real event timestamp (`ts DESC, n DESC`,
   * then returned chronologically ascending) so backfilled/historical imports never bury
   * newer live events at the top of the Event Bus.
   */
  readLatestEvents(limit = 500): EventBatch & { total: number; latestN: number } {
    const safeLimit = Math.max(1, Math.trunc(limit));
    const stats = this.db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(MAX(n), 0) AS max_n FROM events`)
      .get() as { cnt?: number; max_n?: number } | undefined;
    const total = Number(stats?.cnt ?? 0);
    const latestN = Number(stats?.max_n ?? 0);
    const rows = this.db
      .prepare(
        `SELECT n, ts, who, kind, text, task, to_actor, file FROM (
           SELECT n, ts, who, kind, text, task, to_actor, file FROM events ORDER BY ts DESC, n DESC LIMIT ?
         ) ORDER BY ts ASC, n ASC`,
      )
      .all(safeLimit) as Array<Record<string, unknown>>;
    const items: Event[] = rows.map((r) => ({
      n: Number(r.n),
      ts: Number(r.ts),
      who: String(r.who),
      kind: r.kind as Event['kind'],
      text: String(r.text),
      task: r.task == null ? null : Number(r.task),
      to: r.to_actor == null ? null : String(r.to_actor),
      file: r.file == null ? null : String(r.file),
    }));
    const next = items.length > 0 ? Math.max(latestN, items.at(-1)!.n) : latestN;
    return { items, next, total, latestN };
  }

  /**
   * Remove duplicate events sharing the same (ts, who, kind, 290-char text prefix),
   * keeping the earliest `n` row for each unique event.
   */
  deduplicateEvents(): { removed: number; remaining: number } {
    return this.transaction(() => {
      const info = this.db
        .prepare(
          `DELETE FROM events
           WHERE n NOT IN (
             SELECT MIN(n) FROM events GROUP BY ts, who, kind, SUBSTR(text, 1, 290)
           )`,
        )
        .run();
      const cntRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM events`).get() as { cnt?: number } | undefined;
      return { removed: Number(info.changes ?? 0), remaining: Number(cntRow?.cnt ?? 0) };
    });
  }

  getActiveController(): 'lead' | 'deputy' {
    const row = this.db.prepare(`SELECT value FROM meta WHERE key = 'active_controller'`).get() as
      | { value: string }
      | undefined;
    return row?.value === 'deputy' ? 'deputy' : 'lead';
  }

  setActiveController(controller: 'lead' | 'deputy'): 'lead' | 'deputy' {
    this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('active_controller', ?)`).run(controller);
    return controller;
  }

  setNodePlan(plan: NodePlanOverview): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO node_plan_store (id, payload_json, updated_at) VALUES (1, ?, ?)`)
      .run(JSON.stringify(plan), Date.now() / 1000);
  }

  getNodePlan(): NodePlanOverview | null {
    const row = this.db.prepare(`SELECT payload_json FROM node_plan_store WHERE id = 1`).get() as
      | { payload_json: string }
      | undefined;
    return row ? parseJson<NodePlanOverview | null>(row.payload_json, null) : null;
  }

  setPlanCheck(rowId: string, checked: boolean, by = 'user'): PlanCheckRecord {
    const at = Math.round(Date.now() / 1000);
    this.db
      .prepare(
        `INSERT INTO plan_checks (row_id, checked, checked_by, checked_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(row_id) DO UPDATE SET
           checked = excluded.checked,
           checked_by = excluded.checked_by,
           checked_at = excluded.checked_at`,
      )
      .run(rowId, checked ? 1 : 0, by, at);
    return { rowId, checked, by, at };
  }

  getPlanChecks(): Record<string, PlanCheckRecord> {
    const rows = this.db.prepare(`SELECT * FROM plan_checks`).all() as Array<Record<string, unknown>>;
    const out: Record<string, PlanCheckRecord> = {};
    for (const r of rows) {
      const id = String(r.row_id);
      out[id] = {
        rowId: id,
        checked: Number(r.checked) === 1,
        by: String(r.checked_by),
        at: Number(r.checked_at),
      };
    }
    return out;
  }

  private rowToIssue(r: Record<string, unknown>): IssueRecord {
    return {
      id: String(r.id),
      title: String(r.title),
      severity: r.severity as IssueRecord['severity'],
      status: r.status as IssueRecord['status'],
      group: String(r.grp),
      owner: r.owner == null ? null : String(r.owner),
      milestone: r.milestone == null ? null : String(r.milestone),
      foundAt: r.found_at == null ? null : String(r.found_at),
      rootCause: r.root_cause == null ? null : String(r.root_cause),
      resolution: r.resolution == null ? null : String(r.resolution),
      effect: r.effect == null ? null : String(r.effect),
      kbDocId: r.kb_doc_id == null ? null : String(r.kb_doc_id),
      taskId: r.task_id == null ? null : Number(r.task_id),
      refs: parseJson<string[]>(String(r.refs_json), []),
      closed: Number(r.closed) === 1,
    };
  }

  upsertIssues(items: IssueRecord[]): void {
    this.transaction(() => {
      this.db.exec(`DELETE FROM issues;`);
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO issues (id, title, severity, status, grp, owner, milestone, found_at, root_cause, resolution, effect, kb_doc_id, task_id, refs_json, closed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const item of items) {
        stmt.run(
          item.id,
          item.title,
          item.severity,
          item.status,
          item.group,
          item.owner ?? null,
          item.milestone ?? null,
          item.foundAt ?? null,
          item.rootCause ?? null,
          item.resolution ?? null,
          item.effect ?? null,
          item.kbDocId ?? null,
          item.taskId ?? null,
          JSON.stringify(item.refs ?? []),
          item.closed ? 1 : 0,
        );
      }
    });
  }

  listIssues(): IssueRecord[] {
    const rows = this.db.prepare(`SELECT * FROM issues ORDER BY closed ASC, id ASC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.rowToIssue(r));
  }

  getIssue(id: string): IssueRecord | null {
    const r = this.db.prepare(`SELECT * FROM issues WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToIssue(r) : null;
  }

  nextIssueId(): string {
    const rows = this.db.prepare(`SELECT id FROM issues`).all() as Array<{ id: string }>;
    let maxNum = 0;
    for (const row of rows) {
      const m = /^ISS-(\d+)$/i.exec(String(row.id));
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
    return `ISS-${String(maxNum + 1).padStart(3, '0')}`;
  }

  private writeIssueRow(input: Partial<IssueRecord> & { title: string }): IssueRecord {
    const id = input.id?.trim() || this.nextIssueId();
    const existing = this.getIssue(id);
    const closed = input.closed ?? (input.status === 'closed' ? true : existing?.closed ?? false);
    const status: IssueRecord['status'] =
      input.status ?? (closed ? 'closed' : existing?.status ?? 'new');
    const next: IssueRecord = {
      id,
      title: input.title.trim() || existing?.title || id,
      severity: input.severity ?? existing?.severity ?? 'medium',
      status,
      group: input.group?.trim() || existing?.group || 'General',
      owner: input.owner !== undefined ? input.owner : existing?.owner ?? null,
      milestone: input.milestone !== undefined ? input.milestone : existing?.milestone ?? null,
      foundAt: input.foundAt !== undefined ? input.foundAt : existing?.foundAt ?? new Date().toISOString().slice(0, 10),
      rootCause: input.rootCause !== undefined ? input.rootCause : existing?.rootCause ?? null,
      resolution: input.resolution !== undefined ? input.resolution : existing?.resolution ?? null,
      effect: input.effect !== undefined ? input.effect : existing?.effect ?? null,
      kbDocId: input.kbDocId !== undefined ? input.kbDocId : existing?.kbDocId ?? null,
      taskId: input.taskId !== undefined ? input.taskId : existing?.taskId ?? null,
      refs: input.refs !== undefined ? input.refs : existing?.refs ?? [],
      closed,
    };
    this.db
      .prepare(
        `INSERT OR REPLACE INTO issues (id, title, severity, status, grp, owner, milestone, found_at, root_cause, resolution, effect, kb_doc_id, task_id, refs_json, closed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        next.id,
        next.title,
        next.severity,
        next.status,
        next.group,
        next.owner,
        next.milestone,
        next.foundAt,
        next.rootCause,
        next.resolution,
        next.effect ?? null,
        next.kbDocId ?? null,
        next.taskId ?? null,
        JSON.stringify(next.refs),
        next.closed ? 1 : 0,
      );
    return this.getIssue(id)!;
  }

  upsertIssue(input: Partial<IssueRecord> & { title: string }): IssueRecord {
    return this.transaction(() => {
      this.getProject();
      return this.writeIssueRow(input);
    });
  }

  /**
   * Human-initiated manual issue closure from the Hub UI: marks the issue closed,
   * records an event, and enqueues an orchestrator_inbox notice so the orchestrator
   * and target agent are reliably notified.
   */
  closeIssueManually(input: {
    id: string;
    note?: string;
    notifyTarget?: string | null;
    by?: string;
  }): { issue: IssueRecord; event: Event; inboxItem: OrchestratorInboxItem } {
    return this.transaction(() => {
      this.getProject();
      const existing = this.getIssue(input.id.trim());
      if (!existing) {
        throw new RepositoryError('unknown_issue', `Unknown issue id: ${input.id}`);
      }
      const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
      const actor = input.by?.trim() || 'user';
      const cleanNote = (input.note ?? '').trim();
      const rawTarget = input.notifyTarget?.trim() ? input.notifyTarget.trim().replace(/^@/, '') : null;
      const effectiveTarget = rawTarget || existing.owner || null;

      const updated = this.writeIssueRow({
        ...existing,
        id: existing.id,
        title: existing.title,
        status: 'closed',
        closed: true,
        resolution: existing.resolution || (cleanNote ? cleanNote : null),
        effect: existing.effect || (cleanNote ? `手动关闭：${cleanNote}` : '用户在中枢手动关闭'),
      });

      const targetPhrase = effectiveTarget ? ` · 通知 @${effectiveTarget}` : '';
      const notePhrase = cleanNote ? ` | 说明：${cleanNote}` : '';
      const summaryText = `[问题关闭] ${updated.id} ${updated.title}${targetPhrase}${notePhrase}`;

      const inboxItem = this.enqueueOrchestratorInbox({
        source: 'issue',
        fromActor: actor,
        targetController: 'lead',
        text: summaryText,
        contextRef: `issue:${updated.id}`,
        ts: nowSec,
      });

      const event = this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: actor,
          kind: 'note',
          to: effectiveTarget,
          task: updated.taskId ?? null,
          file: null,
          text: summaryText,
        }),
      );

      return { issue: updated, event, inboxItem };
    });
  }

  resolveIssue(input: {
    id: string;
    rootCause: string;
    resolution: string;
    effect: string;
    owner?: string | null;
    refs?: string[];
    tags?: string[];
    promoteToKb?: boolean;
    writeKbFile?: boolean;
  }): { issue: IssueRecord; kbDoc: KbDocRecord | null; kbFile: string | null } {
    const rootCause = input.rootCause?.trim() ?? '';
    const resolution = input.resolution?.trim() ?? '';
    const effect = input.effect?.trim() ?? '';
    if (!rootCause || !resolution || !effect) {
      throw new RepositoryError(
        'invalid_issue_resolution',
        'Resolving an issue requires non-empty rootCause, resolution, and effect.',
      );
    }

    return this.transaction(() => {
      this.getProject();
      const existing = this.getIssue(input.id.trim());
      if (!existing) {
        throw new RepositoryError('unknown_issue', `Unknown issue id: ${input.id}`);
      }

      const mergedRefs = Array.from(
        new Set([...(existing.refs ?? []), ...(input.refs ?? [])].map((s) => s.trim()).filter(Boolean)),
      );
      const promote = input.promoteToKb !== false;
      const kbDocId = promote ? existing.kbDocId ?? `KB-${existing.id}` : existing.kbDocId ?? null;
      const kbRelPath = `docs/kb/${existing.id}.md`;
      const absKbPath = join(this.root, kbRelPath);
      const nowSec = Math.round(Date.now() / 1000);

      let kbDoc: KbDocRecord | null = null;
      let kbFile: string | null = null;

      if (promote && kbDocId) {
        if (input.writeKbFile !== false) {
          mkdirSync(dirname(absKbPath), { recursive: true });
          const mdLines = [
            `# ${kbDocId}: ${existing.title}`,
            '',
            `- **Issue ID**: \`${existing.id}\``,
            `- **Severity**: \`${existing.severity}\` | **Group**: \`${existing.group}\``,
            `- **Owner**: ${input.owner ?? existing.owner ?? 'unassigned'}`,
            ...(existing.milestone ? [`- **Milestone**: \`${existing.milestone}\``] : []),
            ...(existing.taskId != null ? [`- **Linked Task**: \`#${existing.taskId}\``] : []),
            ...(existing.foundAt ? [`- **Found At**: ${existing.foundAt}`] : []),
            `- **Resolved At**: ${new Date(nowSec * 1000).toISOString()}`,
            '',
            '## 根本原因（Root Cause）',
            '',
            rootCause,
            '',
            '## 解决方案（Resolution）',
            '',
            resolution,
            '',
            '## 验证效果（Verification Effect）',
            '',
            effect,
            ...(mergedRefs.length > 0 ? ['', '## 相关文件 / 引用（References）', '', ...mergedRefs.map((r) => `- \`${r}\``)] : []),
            '',
          ];
          writeFileSync(absKbPath, mdLines.join('\n'), 'utf8');
          kbFile = kbRelPath;
        }

        const existingKb = this.listKbDocs().find((d) => d.id === kbDocId);
        const tags = Array.from(
          new Set(
            ['bug-postmortem', existing.severity, existing.group, ...(input.tags ?? []), ...(existingKb?.tags ?? [])]
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        );
        kbDoc = {
          id: kbDocId,
          title: `${existing.id} · ${existing.title}`,
          kind: 'analysis',
          path: kbRelPath,
          summary: `[原因] ${rootCause} | [方案] ${resolution} | [效果] ${effect}`,
          tags,
          refs: Array.from(new Set([...(existingKb?.refs ?? []), ...mergedRefs])),
          updatedAt: nowSec,
          citedCount: Math.max(1, existingKb?.citedCount ?? 1),
        };
        this.upsertKbDoc(kbDoc);
      }

      const resolved = this.writeIssueRow({
        ...existing,
        owner: input.owner !== undefined ? input.owner : existing.owner,
        rootCause,
        resolution,
        effect,
        kbDocId,
        refs: mergedRefs,
        status: 'closed',
        closed: true,
      });

      this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: input.owner ?? existing.owner ?? this.getTeam().orchestrator?.name ?? 'lead',
          kind: 'note',
          task: existing.taskId ?? null,
          text: `[issue:resolved] ${resolved.id}: ${resolved.title}${kbDoc ? ` -> ${kbDoc.id}` : ''}`,
        }),
      );

      return { issue: resolved, kbDoc, kbFile };
    });
  }

  updatePlanItemStatus(id: string, status: PlanItem['status']): boolean {
    const info = this.db.prepare(`UPDATE plan_items SET status = ? WHERE id = ?`).run(status, id);
    return Number(info.changes) > 0;
  }

  upsertKbDoc(doc: KbDocRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO kb_docs (id, title, kind, path, summary, tags_json, refs_json, updated_at, cited_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        doc.id,
        doc.title,
        doc.kind,
        doc.path,
        doc.summary,
        JSON.stringify(doc.tags ?? []),
        JSON.stringify(doc.refs ?? []),
        doc.updatedAt,
        doc.citedCount,
      );
  }

  upsertKbDocs(docs: KbDocRecord[]): void {
    this.transaction(() => {
      this.db.exec(`DELETE FROM kb_docs;`);
      const stmt = this.db.prepare(
        `INSERT INTO kb_docs (id, title, kind, path, summary, tags_json, refs_json, updated_at, cited_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const d of docs) {
        stmt.run(
          d.id,
          d.title,
          d.kind,
          d.path,
          d.summary,
          JSON.stringify(d.tags ?? []),
          JSON.stringify(d.refs ?? []),
          d.updatedAt,
          d.citedCount,
        );
      }
    });
  }

  listKbDocs(): KbDocRecord[] {
    const rows = this.db.prepare(`SELECT * FROM kb_docs ORDER BY cited_count DESC, updated_at DESC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      kind: r.kind as KbDocRecord['kind'],
      path: String(r.path),
      summary: String(r.summary),
      tags: parseJson<string[]>(String(r.tags_json), []),
      refs: parseJson<string[]>(String(r.refs_json), []),
      updatedAt: Number(r.updated_at),
      citedCount: Number(r.cited_count),
    }));
  }

  upsertReports(items: ReportRecord[]): void {
    this.transaction(() => {
      this.db.exec(`DELETE FROM reports;`);
      const stmt = this.db.prepare(
        `INSERT INTO reports (id, kind, title, period, body_md, stats_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of items) {
        stmt.run(r.id, r.kind, r.title, r.period, r.bodyMd, JSON.stringify(r.dailyCounts ?? []), r.createdAt);
      }
    });
  }

  /**
   * D20: Incremental report upsert (updates/inserts only changed reports without wiping existing rows).
   */
  upsertReportsIncremental(items: ReportRecord[]): number {
    if (items.length === 0) return 0;
    return this.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO reports (id, kind, title, period, body_md, stats_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of items) {
        stmt.run(r.id, r.kind, r.title, r.period, r.bodyMd, JSON.stringify(r.dailyCounts ?? []), r.createdAt);
      }
      return items.length;
    });
  }

  listReports(): ReportRecord[] {
    const rows = this.db.prepare(`SELECT * FROM reports ORDER BY created_at DESC`).all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as ReportRecord['kind'],
      title: String(r.title),
      period: String(r.period),
      bodyMd: String(r.body_md),
      bodyBytes: Buffer.byteLength(String(r.body_md), 'utf8'),
      createdAt: Number(r.created_at),
      dailyCounts: parseJson<Array<{ day: string; count: number }>>(String(r.stats_json), []),
    }));
  }

  /**
   * D20: Lightweight report counts by category without reading `body_md`.
   */
  getReportStats(): { total: number; countsByKind: Record<string, number> } {
    const rows = this.db
      .prepare(`SELECT kind, COUNT(*) AS cnt FROM reports GROUP BY kind`)
      .all() as Array<{ kind: string; cnt: number }>;
    const countsByKind: Record<string, number> = {};
    let total = 0;
    for (const row of rows) {
      const k = String(row.kind);
      const c = Number(row.cnt ?? 0);
      countsByKind[k] = c;
      total += c;
    }
    return { total, countsByKind };
  }

  /**
   * D20: Paginated metadata-only report list — NEVER returns full `body_md`.
   */
  listReportSummaries(options: {
    kind?: string;
    page?: number;
    limit?: number;
    q?: string;
  } = {}): ReportListResponse {
    const page = Math.max(1, Math.trunc(options.page ?? 1));
    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 20)));
    const offset = (page - 1) * limit;
    const kind = options.kind?.trim() || '';
    const q = options.q?.trim() || '';

    const stats = this.getReportStats();

    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (kind && kind !== 'all') {
      if (kind === 'event_daily') {
        clauses.push(`kind IN ('event_daily', 'event_weekly')`);
      } else {
        clauses.push(`kind = ?`);
        params.push(kind);
      }
    }

    if (q) {
      const like = `%${q.toLowerCase()}%`;
      clauses.push(`(LOWER(title) LIKE ? OR LOWER(period) LIKE ? OR LOWER(id) LIKE ?)`);
      params.push(like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM reports ${whereSql}`)
      .get(...params) as { cnt?: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));

    const rows = this.db
      .prepare(
        `SELECT id, kind, title, period, LENGTH(CAST(body_md AS BLOB)) AS body_bytes, SUBSTR(body_md, 1, 200) AS preview, stats_json, created_at
         FROM reports ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    const items: ReportSummary[] = rows.map((r) => {
      const rawPreview = String(r.preview ?? '')
        .replace(/^#+\s*/gm, '')
        .replace(/\s+/g, ' ')
        .trim();
      return {
        id: String(r.id),
        kind: r.kind as ReportSummary['kind'],
        title: String(r.title),
        period: String(r.period),
        summary: rawPreview.length > 140 ? `${rawPreview.slice(0, 140)}…` : rawPreview,
        bodyBytes: Number(r.body_bytes ?? 0),
        createdAt: Number(r.created_at),
        dailyCounts: parseJson<Array<{ day: string; count: number }>>(String(r.stats_json), []),
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages,
      countsByKind: stats.countsByKind,
    };
  }

  /**
   * D20: Fetch a single report's full body on demand.
   */
  getReport(id: string): ReportRecord | null {
    const r = this.db
      .prepare(`SELECT id, kind, title, period, body_md, stats_json, created_at FROM reports WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    const bodyMd = String(r.body_md ?? '');
    return {
      id: String(r.id),
      kind: r.kind as ReportRecord['kind'],
      title: String(r.title),
      period: String(r.period),
      bodyMd,
      bodyBytes: Buffer.byteLength(bodyMd, 'utf8'),
      createdAt: Number(r.created_at),
      dailyCounts: parseJson<Array<{ day: string; count: number }>>(String(r.stats_json), []),
    };
  }

  setTokenUsage(report: TokenUsageReport): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO token_usage (id, generated_at, payload_json) VALUES (1, ?, ?)`)
      .run(report.generatedAt, JSON.stringify(report));
  }

  getTokenUsage(): TokenUsageReport | null {
    const row = this.db.prepare(`SELECT payload_json FROM token_usage WHERE id = 1`).get() as
      | { payload_json: string }
      | undefined;
    return row ? parseJson<TokenUsageReport | null>(row.payload_json, null) : null;
  }

  recordTokenDelta(input: {
    agent: string;
    tool?: string | null;
    model?: string | null;
    day?: string | null;
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    sessions?: number;
  }): TokenUsageReport {
    return this.transaction(() => {
      const toInt = (val: unknown): number => {
        const n = Number(val);
        return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
      };
      const dIn = toInt(input.input);
      const dOut = toInt(input.output);
      const dCacheRead = toInt(input.cacheRead);
      const dCacheWrite = toInt(input.cacheWrite);
      const dSessions = toInt(input.sessions ?? 1);

      const existing = this.getTokenUsage();
      const report: TokenUsageReport = existing
        ? {
            generatedAt: Math.round(Date.now() / 1000),
            total: { ...existing.total },
            byDay: (existing.byDay ?? []).map((b) => ({ ...b })),
            byModel: (existing.byModel ?? []).map((b) => ({ ...b })),
            byTool: existing.byTool.map((b) => ({ ...b })),
            byAgent: existing.byAgent.map((b) => ({ ...b })),
          }
        : {
            generatedAt: Math.round(Date.now() / 1000),
            total: {
              name: 'total',
              sessions: 0,
              input: 0,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0,
            },
            byDay: [],
            byModel: [],
            byTool: [],
            byAgent: [],
          };

      if (dIn + dOut + dCacheRead + dCacheWrite === 0) {
        return report;
      }

      const team = this.getTeam();
      const allMembers = [...(team.orchestrator ? [team.orchestrator] : []), ...team.agents];
      const member = allMembers.find((m) => m.name === input.agent);
      const toolName = (input.tool && input.tool.trim()) || member?.kind || 'mcp';
      const modelName = (input.model && input.model.trim()) || member?.model || toolName;
      const dayKey = (input.day && input.day.trim()) || new Date().toISOString().slice(0, 10);

      const applyDelta = (bucket: TokenUsageBucket): void => {
        bucket.sessions += dSessions;
        bucket.input += dIn;
        bucket.cacheRead += dCacheRead;
        bucket.cacheWrite += dCacheWrite;
        bucket.output += dOut;
      };

      const upsertBucket = (list: TokenUsageBucket[], name: string): void => {
        let bucket = list.find((b) => b.name === name);
        if (!bucket) {
          bucket = {
            name,
            sessions: 0,
            input: 0,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
          };
          list.push(bucket);
        }
        applyDelta(bucket);
      };

      const bucketSum = (b: TokenUsageBucket) => b.input + b.cacheRead + b.cacheWrite + b.output;
      applyDelta(report.total);
      upsertBucket(report.byDay!, dayKey);
      upsertBucket(report.byModel!, modelName);
      upsertBucket(report.byAgent, input.agent);
      upsertBucket(report.byTool, toolName);
      report.byDay!.sort((a, b) => a.name.localeCompare(b.name));
      report.byModel!.sort((a, b) => bucketSum(b) - bucketSum(a));
      report.byAgent.sort((a, b) => bucketSum(b) - bucketSum(a));
      report.byTool.sort((a, b) => bucketSum(b) - bucketSum(a));

      this.setTokenUsage(report);
      return report;
    });
  }

  upsertPageProgress(items: PageProgressRecord[]): void {
    this.transaction(() => {
      this.db.exec(`DELETE FROM page_progress;`);
      const stmt = this.db.prepare(
        `INSERT INTO page_progress (id, step_order, step_name, round, name, owner, partners_json, status, testable, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of items) {
        stmt.run(
          p.id,
          p.stepOrder,
          p.stepName,
          p.round,
          p.name,
          p.owner,
          JSON.stringify(p.partners ?? []),
          p.status,
          p.testable ?? null,
          p.note ?? null,
        );
      }
    });
  }

  listPageProgress(): PageProgressRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM page_progress ORDER BY step_order ASC, round ASC, id ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      stepOrder: Number(r.step_order),
      stepName: String(r.step_name),
      round: Number(r.round),
      name: String(r.name),
      owner: String(r.owner),
      partners: parseJson<Array<{ pane: string; role: string }>>(String(r.partners_json), []),
      status: r.status as PageProgressRecord['status'],
      testable: r.testable == null ? null : String(r.testable),
      note: r.note == null ? null : String(r.note),
    }));
  }

  private rowToFieldTestCard(r: Record<string, unknown>): FieldTestCard {
    return {
      id: String(r.id),
      title: String(r.title),
      version: r.version == null ? null : String(r.version),
      intro: r.intro == null ? null : String(r.intro),
      status: r.status as FieldTestCardStatus,
      hidden: Number(r.hidden) === 1,
      steps: parseJson<FieldTestStep[]>(String(r.steps_json), []),
      passCriteria: r.pass_criteria == null ? null : String(r.pass_criteria),
      stopHint: r.stop_hint == null ? null : String(r.stop_hint),
      note: r.note == null ? null : String(r.note),
      refPath: r.ref_path == null ? null : String(r.ref_path),
      resultNote: r.result_note == null ? null : String(r.result_note),
      resultBy: r.result_by == null ? null : String(r.result_by),
      resultAt: r.result_at == null ? null : Number(r.result_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listFieldTestCards(): FieldTestCard[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM field_test_cards
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'failed' THEN 1 WHEN 'passed' THEN 2 ELSE 3 END,
                  updated_at DESC, id ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToFieldTestCard(r));
  }

  getFieldTestCard(id: string): FieldTestCard | null {
    const r = this.db.prepare(`SELECT * FROM field_test_cards WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToFieldTestCard(r) : null;
  }

  /**
   * D26: Idempotent upsert of field test cards preserving existing user step checkmarks and verdicts.
   */
  upsertFieldTestCards(inputs: readonly ParsedFieldTestCardInput[]): FieldTestCard[] {
    if (inputs.length === 0) return [];
    return this.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO field_test_cards
           (id, title, version, intro, status, hidden, steps_json, pass_criteria, stop_hint, note, ref_path, result_note, result_by, result_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const saved: FieldTestCard[] = [];
      for (const raw of inputs) {
        if (!raw.id || !raw.id.trim()) continue;
        const existing = this.getFieldTestCard(raw.id.trim());
        const merged = mergeFieldTestCardPreservingProgress(raw, existing);
        stmt.run(
          merged.id,
          merged.title,
          merged.version,
          merged.intro,
          merged.status,
          merged.hidden ? 1 : 0,
          JSON.stringify(merged.steps),
          merged.passCriteria,
          merged.stopHint,
          merged.note,
          merged.refPath,
          merged.resultNote,
          merged.resultBy,
          merged.resultAt,
          merged.updatedAt,
        );
        saved.push(merged);
      }
      return saved;
    });
  }

  /**
   * D26: Scan configured `testCardDirs` (or convention `docs/test-cards/`) for `.md` test cards
   * and merge them idempotently without losing user checkmarks or verdicts.
   */
  syncFieldTestCardsFromConfigDirs(): number {
    const cfg = this.getProjectConfig();
    const { dirs } = resolveConfiguredTestCardDirs(this.root, cfg);
    const parsed: ParsedFieldTestCardInput[] = [];
    for (const d of dirs) {
      if (!d.exists || !existsSync(d.path)) continue;
      let entries: string[];
      try {
        entries = readdirSync(d.path);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (name.startsWith('.') || !name.toLowerCase().endsWith('.md')) continue;
        const full = join(d.path, name);
        try {
          const st = statSync(full);
          if (!st.isFile()) continue;
          const md = readFileSync(full, 'utf8');
          const stem = basename(name, '.md');
          const id = `md:${d.id}:${stem}`;
          const card = parseFieldTestCardMarkdown(md, {
            id,
            refPath: join(d.configuredPath, name),
            updatedAt: Math.round(st.mtimeMs / 1000),
          });
          parsed.push(card);
        } catch {
          // Skip unreadable files
        }
      }
    }
    if (parsed.length === 0) return 0;
    return this.upsertFieldTestCards(parsed).length;
  }

  /**
   * D26: Toggle a single step checkbox on a field test card, persist to SQLite, and emit an event.
   */
  toggleFieldTestStep(
    cardId: string,
    stepIndex: number,
    checked: boolean,
    by = 'user',
  ): { card: FieldTestCard; event: Event } {
    return this.transaction(() => {
      const existing = this.getFieldTestCard(cardId.trim());
      if (!existing) {
        throw new RepositoryError('not_found', `Unknown field test card: ${cardId}`);
      }
      if (!Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex >= existing.steps.length) {
        throw new RepositoryError('invalid_step_index', `Step index out of range: ${stepIndex}`);
      }
      const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
      const nextSteps = existing.steps.map((s, idx) =>
        idx === stepIndex ? { ...s, checked, checkedAt: checked ? nowSec : null } : s,
      );
      this.db
        .prepare(`UPDATE field_test_cards SET steps_json = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify(nextSteps), nowSec, existing.id);

      const doneCount = nextSteps.filter((s) => s.checked).length;
      const stepSummary = nextSteps[stepIndex].action.slice(0, 80);
      const event = this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: by.trim() || 'user',
          kind: 'note',
          text: `[实测勾选] ${existing.title} (${existing.id}) 第${stepIndex + 1}步 ${checked ? '✓' : '☐'} (${doneCount}/${nextSteps.length})：${stepSummary}`,
          task: null,
        }),
      );
      return { card: this.getFieldTestCard(existing.id)!, event };
    });
  }

  /**
   * D26: Submit final pass/fail verdict (+ one-liner note) for a field test card,
   * persist to SQLite, and emit a standard verify_pass / verify_reject event readable by orchestrators.
   */
  submitFieldTestResult(
    cardId: string,
    decision: 'passed' | 'failed' | 'pending',
    note = '',
    by = 'user',
  ): { card: FieldTestCard; event: Event } {
    return this.transaction(() => {
      const existing = this.getFieldTestCard(cardId.trim());
      if (!existing) {
        throw new RepositoryError('not_found', `Unknown field test card: ${cardId}`);
      }
      const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
      const cleanNote = note.trim();
      const actor = by.trim() || 'user';
      this.db
        .prepare(
          `UPDATE field_test_cards
           SET status = ?, result_note = ?, result_by = ?, result_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          decision,
          decision === 'pending' ? null : cleanNote || null,
          decision === 'pending' ? null : actor,
          decision === 'pending' ? null : nowSec,
          nowSec,
          existing.id,
        );

      const doneCount = existing.steps.filter((s) => s.checked).length;
      const totalSteps = existing.steps.length;
      const tag = decision === 'passed' ? '过' : decision === 'failed' ? '有问题' : '重开待测';
      const kind = decision === 'passed' ? 'verify_pass' : decision === 'failed' ? 'verify_reject' : 'note';
      const event = this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: actor,
          kind,
          text: `[实测卡·${tag}] ${existing.title} (${existing.id}) [${doneCount}/${totalSteps}步]${cleanNote ? `：${cleanNote}` : ''}`,
          task: null,
        }),
      );
      return { card: this.getFieldTestCard(existing.id)!, event };
    });
  }

  private rowToPrototypeReview(r: Record<string, unknown>): PrototypeReview {
    const id = String(r.id);
    const filePath = String(r.file_path);
    const fileName = basename(filePath) || 'index.html';
    const rawDelivery = typeof r.delivery_status === 'string' ? r.delivery_status : 'none';
    const deliveryStatus: PrototypeDeliveryStatus =
      rawDelivery === 'pending' || rawDelivery === 'acknowledged' || rawDelivery === 'forwarded'
        ? rawDelivery
        : 'none';
    return {
      id,
      title: String(r.title),
      author: String(r.author ?? ''),
      filePath,
      previewUrl: `/api/prototype-reviews/${encodeURIComponent(id)}/view/${encodeURIComponent(fileName)}`,
      summary: String(r.summary ?? ''),
      deliveredAt: Number(r.delivered_at),
      status: r.status as PrototypeReviewStatus,
      overallNote: String(r.overall_note ?? ''),
      blockNotes: parseJson<PrototypeBlockFeedback[]>(String(r.block_notes_json ?? '[]'), []),
      sections: parseJson<PrototypeSectionRef[]>(String(r.sections_json ?? '[]'), []),
      reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
      reviewedAt: r.reviewed_at == null ? null : Number(r.reviewed_at),
      inboxId: r.inbox_id == null ? null : Number(r.inbox_id),
      deliveryStatus,
      deliveredTo: r.delivered_to ? String(r.delivered_to) : null,
      deliveryBy: r.delivery_by ? String(r.delivery_by) : null,
      deliveryNote: String(r.delivery_note ?? ''),
      deliveryAt: r.delivery_at == null ? null : Number(r.delivery_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listPrototypeReviews(): PrototypeReview[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM prototype_reviews
         ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'changes_requested' THEN 1 ELSE 2 END,
                  delivered_at DESC, updated_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToPrototypeReview(r));
  }

  getPrototypeReview(id: string): PrototypeReview | null {
    const r = this.db.prepare(`SELECT * FROM prototype_reviews WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToPrototypeReview(r) : null;
  }

  /**
   * Register or update a prototype confirmation draft in hub.db.
   * Preserves existing user review decisions unless `resetReview` is true.
   */
  upsertPrototypeReview(input: {
    id?: string;
    title: string;
    author?: string;
    filePath: string;
    summary?: string;
    deliveredAt?: number;
    status?: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    sections?: PrototypeSectionRef[];
    resetReview?: boolean;
  }): PrototypeReview {
    const filePath = input.filePath.trim();
    if (!filePath) {
      throw new RepositoryError('invalid_file_path', 'Prototype filePath is required.');
    }
    const rawId =
      input.id?.trim() ||
      `proto:${basename(filePath)
        .replace(/\.html?$/i, '')
        .replace(/[^a-zA-Z0-9_\u4e00-\u9fff.-]+/g, '-')
        .slice(0, 64)}`;
    const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
    let deliveredAt = input.deliveredAt;
    if (!deliveredAt || !Number.isFinite(deliveredAt)) {
      try {
        const resolved = existsSync(filePath) ? filePath : resolve(this.root, filePath);
        if (existsSync(resolved)) {
          deliveredAt = Math.round(statSync(resolved).mtimeMs / 1000);
        }
      } catch {
        // Fallback to now
      }
    }
    const finalDeliveredAt = deliveredAt && Number.isFinite(deliveredAt) ? deliveredAt : nowSec;

    return this.transaction(() => {
      const existing = this.getPrototypeReview(rawId);
      const keepReview = existing && !input.resetReview && existing.status !== 'pending';
      const title = input.title.trim() || basename(filePath);
      const author = (input.author ?? existing?.author ?? '').trim();
      const summary = (input.summary ?? existing?.summary ?? '').trim();
      const status: PrototypeReviewStatus = keepReview
        ? existing.status
        : input.status ?? existing?.status ?? 'pending';
      const overallNote = keepReview ? existing.overallNote : input.overallNote ?? existing?.overallNote ?? '';
      const blockNotes = keepReview ? existing.blockNotes : input.blockNotes ?? existing?.blockNotes ?? [];
      const sections = input.sections && input.sections.length > 0 ? input.sections : existing?.sections ?? [];
      const reviewedBy = keepReview ? existing.reviewedBy : existing?.reviewedBy ?? null;
      const reviewedAt = keepReview ? existing.reviewedAt : existing?.reviewedAt ?? null;
      const inboxId = keepReview ? existing.inboxId ?? null : input.resetReview ? null : existing?.inboxId ?? null;
      const deliveryStatus: PrototypeDeliveryStatus = keepReview
        ? existing.deliveryStatus ?? 'none'
        : input.resetReview
        ? 'none'
        : existing?.deliveryStatus ?? 'none';
      const deliveredTo = keepReview ? existing.deliveredTo ?? null : input.resetReview ? null : existing?.deliveredTo ?? null;
      const deliveryBy = keepReview ? existing.deliveryBy ?? null : input.resetReview ? null : existing?.deliveryBy ?? null;
      const deliveryNote = keepReview ? existing.deliveryNote ?? '' : input.resetReview ? '' : existing?.deliveryNote ?? '';
      const deliveryAt = keepReview ? existing.deliveryAt ?? null : input.resetReview ? null : existing?.deliveryAt ?? null;
      const blockNotesJson = JSON.stringify(blockNotes);
      const sectionsJson = JSON.stringify(sections);

      // True idempotency: skip DB write & preserve updated_at when nothing changed
      // so periodic directory sync never triggers spurious SSE/iframe reloads while reviewing.
      if (
        existing &&
        !input.resetReview &&
        existing.title === title &&
        existing.author === author &&
        existing.filePath === filePath &&
        existing.summary === summary &&
        existing.deliveredAt === finalDeliveredAt &&
        existing.status === status &&
        existing.overallNote === overallNote &&
        JSON.stringify(existing.blockNotes) === blockNotesJson &&
        JSON.stringify(existing.sections) === sectionsJson &&
        existing.reviewedBy === reviewedBy &&
        existing.reviewedAt === reviewedAt &&
        (existing.deliveryStatus ?? 'none') === deliveryStatus
      ) {
        return existing;
      }

      this.db
        .prepare(
          `INSERT OR REPLACE INTO prototype_reviews
             (id, title, author, file_path, summary, delivered_at, status, overall_note, block_notes_json, sections_json, reviewed_by, reviewed_at, inbox_id, delivery_status, delivered_to, delivery_by, delivery_note, delivery_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rawId,
          title,
          author,
          filePath,
          summary,
          finalDeliveredAt,
          status,
          overallNote,
          blockNotesJson,
          sectionsJson,
          reviewedBy,
          reviewedAt,
          inboxId,
          deliveryStatus,
          deliveredTo,
          deliveryBy,
          deliveryNote,
          deliveryAt,
          nowSec,
        );

      return this.getPrototypeReview(rawId)!;
    });
  }

  /**
   * Persist user's confirmation decision ("照建议" / "有意见" + optional block-by-block comments)
   * and emit a structured hub event readable by the orchestrator. Never auto-dispatches.
   */
  submitPrototypeReview(input: {
    id: string;
    status: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    reviewedBy?: string;
  }): { review: PrototypeReview; event: Event; inboxItem: OrchestratorInboxItem | null } {
    return this.transaction(() => {
      const existing = this.getPrototypeReview(input.id.trim());
      if (!existing) {
        throw new RepositoryError('not_found', `Unknown prototype review: ${input.id}`);
      }
      const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
      const actor = input.reviewedBy?.trim() || 'user';
      const cleanOverall = (input.overallNote ?? '').trim();
      const cleanBlocks: PrototypeBlockFeedback[] = Array.isArray(input.blockNotes)
        ? input.blockNotes
            .filter((b) => b && typeof b.blockId === 'string' && b.blockId.trim().length > 0)
            .map((b) => ({
              blockId: b.blockId.trim(),
              blockTitle: (b.blockTitle || b.blockId).trim(),
              decision: b.decision === 'comment' ? 'comment' : 'approve',
              note: (b.note ?? '').trim(),
            }))
        : existing.blockNotes;

      const tag =
        input.status === 'approved' ? '已确认·照建议' : input.status === 'changes_requested' ? '有意见' : '重开待确认';
      const kind =
        input.status === 'approved' ? 'verify_pass' : input.status === 'changes_requested' ? 'verify_reject' : 'note';
      const fileLabel = basename(existing.filePath) || existing.filePath;
      const approveCount = cleanBlocks.filter((b) => b.decision === 'approve').length;
      const commentBlocks = cleanBlocks.filter((b) => b.decision === 'comment');
      const blockSummaries = commentBlocks.map((b) =>
        b.note ? `[${b.blockId}] 要改：${b.note}` : `[${b.blockId}] 要改`,
      );
      const parts: string[] = [
        `[原型确认·${tag}] ${existing.title} (${fileLabel})${existing.author ? ` · 交付:${existing.author}` : ''}`,
      ];
      if (cleanBlocks.length > 0) {
        parts.push(
          commentBlocks.length > 0
            ? `共${cleanBlocks.length}题：${approveCount}照建议/${commentBlocks.length}要改`
            : `共${cleanBlocks.length}题：全部照建议`,
        );
      }
      if (cleanOverall) parts.push(`总意见：${cleanOverall}`);
      if (blockSummaries.length > 0) parts.push(`逐题答案：${blockSummaries.join('；')}`);
      const summaryText = parts.join(' | ');

      let inboxItem: OrchestratorInboxItem | null = null;
      if (input.status !== 'pending') {
        inboxItem = this.enqueueOrchestratorInbox({
          source: 'prototype_review',
          fromActor: actor,
          targetController: 'lead',
          text: summaryText,
          contextRef: existing.id,
          ts: nowSec,
        });
      }

      const nextDeliveryStatus: PrototypeDeliveryStatus = input.status === 'pending' ? 'none' : 'pending';
      this.db
        .prepare(
          `UPDATE prototype_reviews
           SET status = ?, overall_note = ?, block_notes_json = ?, reviewed_by = ?, reviewed_at = ?,
               inbox_id = ?, delivery_status = ?, delivered_to = NULL, delivery_by = NULL, delivery_note = '', delivery_at = NULL,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.status,
          cleanOverall,
          JSON.stringify(cleanBlocks),
          input.status === 'pending' ? null : actor,
          input.status === 'pending' ? null : nowSec,
          inboxItem?.id ?? null,
          nextDeliveryStatus,
          nowSec,
          existing.id,
        );

      const event = this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: actor,
          kind,
          to: existing.author || null,
          file: existing.filePath,
          text: summaryText,
          task: null,
        }),
      );
      return { review: this.getPrototypeReview(existing.id)!, event, inboxItem };
    });
  }

  /**
   * List reviewed prototypes (approved or changes_requested) that have not yet been
   * acknowledged or forwarded by the orchestrator. Ordered oldest-reviewed first.
   */
  listUndeliveredPrototypeReviews(): PrototypeReview[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM prototype_reviews
         WHERE status IN ('approved', 'changes_requested')
           AND COALESCE(delivery_status, 'none') IN ('none', 'pending')
         ORDER BY COALESCE(reviewed_at, updated_at) ASC, id ASC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToPrototypeReview(r));
  }

  /**
   * Mark a reviewed prototype draft as acknowledged by the orchestrator or forwarded to a specific
   * member/panel so the user can see directly in the Hub UI who received their feedback.
   */
  acknowledgePrototypeReview(input: {
    idOrFile: string;
    forwardedTo?: string | null;
    note?: string;
    by?: string;
  }): { review: PrototypeReview; event: Event; inboxItem: OrchestratorInboxItem | null } {
    return this.transaction(() => {
      const existing = this.findPrototypeReviewByIdOrFile(input.idOrFile);
      if (!existing) {
        throw new RepositoryError('not_found', `Unknown prototype review: ${input.idOrFile}`);
      }
      const nowSec = Math.round((Date.now() / 1000) * 10) / 10;
      const actor = input.by?.trim() || 'lead';
      const target = input.forwardedTo?.trim() ? input.forwardedTo.trim().replace(/^@/, '') : null;
      const cleanNote = (input.note ?? '').trim();
      const nextDeliveryStatus: PrototypeDeliveryStatus = target ? 'forwarded' : 'acknowledged';

      this.db
        .prepare(
          `UPDATE prototype_reviews
           SET delivery_status = ?, delivered_to = ?, delivery_by = ?, delivery_note = ?, delivery_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextDeliveryStatus, target, actor, cleanNote, nowSec, nowSec, existing.id);

      const fileLabel = basename(existing.filePath) || existing.filePath;
      const statusPhrase = target ? `已转给 @${target}` : '总控已签收';
      const eventText = `[原型转交] ${existing.title} (${fileLabel}) · ${statusPhrase}${cleanNote ? ` | ${cleanNote}` : ''}`;

      let inboxItem: OrchestratorInboxItem | null = null;
      if (existing.inboxId) {
        const curInbox = this.getInboxItem(existing.inboxId);
        if (curInbox && (curInbox.status === 'pending' || curInbox.status === 'processing')) {
          this.db
            .prepare(
              `UPDATE orchestrator_inbox SET status = 'replied', reply_text = ?, replied_by = ?, replied_at = ? WHERE id = ?`,
            )
            .run(cleanNote ? `${statusPhrase}：${cleanNote}` : statusPhrase, actor, nowSec, curInbox.id);
          inboxItem = this.getInboxItem(curInbox.id);
        }
      }

      const event = this.appendEventRow(
        normalizeEvent({
          ts: nowSec,
          who: actor,
          kind: 'note',
          to: target ?? (existing.author || null),
          file: existing.filePath,
          text: eventText,
          task: null,
        }),
      );

      return { review: this.getPrototypeReview(existing.id)!, event, inboxItem };
    });
  }

  findPrototypeReviewByIdOrFile(idOrFile: string): PrototypeReview | null {
    const clean = idOrFile.trim();
    if (!clean) return null;
    const direct = this.getPrototypeReview(clean);
    if (direct) return direct;
    const all = this.listPrototypeReviews();
    const lower = clean.toLowerCase();
    return (
      all.find(
        (r) =>
          r.filePath.toLowerCase() === lower ||
          basename(r.filePath).toLowerCase() === lower ||
          r.filePath.toLowerCase().endsWith(`/${lower}`),
      ) ?? null
    );
  }

  /**
   * Auto-discover interactive confirmation/review HTML drafts inside configured `prototypeDirs`
   * (matching configurable `prototypeReviewPattern`, default `confirm|review` filename suffix)
   * and upsert them idempotently without overwriting existing user verdicts.
   */
  syncPrototypeReviewsFromConfigDirs(maxDiscovered = 16): number {
    const cfg = this.getProjectConfig();
    if (cfg.autoDiscoverPrototypeReviews === false) return 0;

    const { sources } = resolveConfiguredDiagramSources(this.root, cfg);
    const protoSources = sources.filter((s) => s.category === 'prototype' && s.exists);
    if (protoSources.length === 0) return 0;

    let pattern = /(?:^|[-_.])(?:confirm|review)(?:[-_.]|\.html$)/i;
    if (typeof cfg.prototypeReviewPattern === 'string' && cfg.prototypeReviewPattern.trim()) {
      try {
        pattern = new RegExp(cfg.prototypeReviewPattern.trim(), 'i');
      } catch {
        // Fallback to default pattern on invalid regex
      }
    }

    const sourcePathById = new Map(protoSources.map((s) => [s.id, s.path]));
    const items = listDiagrams(protoSources, { category: 'prototype' });
    const existingById = new Map(this.listPrototypeReviews().map((r) => [r.id, r]));

    const archivedHeaderRe = /点头状态[：:]\s*(?:已批|已确认|已定|跳过|作废)|状态[：:]\s*(?:已定稿|已作废|archived|superseded)/i;
    const authorCommentRe = /<!--\s*([a-zA-Z0-9\u4e00-\u9fff_-]{2,28})\s+\d{2}-\d{2}/;

    let synced = 0;
    for (const item of items) {
      if (synced >= maxDiscovered) break;
      const rel = item.relPath ?? item.name;
      if (!pattern.test(rel)) continue;

      const rootDir = item.sourceId ? sourcePathById.get(item.sourceId) : protoSources[0]?.path;
      const absFile = rootDir ? resolve(rootDir, rel) : rel;
      const stem = rel
        .replace(/\.html?$/i, '')
        .replace(/[^a-zA-Z0-9_\u4e00-\u9fff./-]+/g, '-')
        .replace(/\//g, '__')
        .slice(0, 72);
      const id = `proto:${stem}`;

      let author = item.sourceLabel ?? '';
      let isArchived = false;
      try {
        if (existsSync(absFile)) {
          const head = readFileSync(absFile, 'utf8').slice(0, 6144);
          if (archivedHeaderRe.test(head)) {
            isArchived = true;
          }
          const authorMatch = authorCommentRe.exec(head);
          if (authorMatch?.[1]) {
            author = authorMatch[1].trim();
          }
        }
      } catch {
        // Ignore unreadable preview file
      }

      if (isArchived && !existingById.has(id)) continue;

      this.upsertPrototypeReview({
        id,
        title: item.title,
        author,
        filePath: absFile,
        deliveredAt: item.mtime,
      });
      synced += 1;
    }

    return synced;
  }

  /**
   * Update live pane/session/kind/model routing fields for existing team members
   * without touching their role, group, review flag, or ordering.
   */
  syncMemberRoutingEntries(entries: readonly MemberRoutingEntry[]): number {
    if (entries.length === 0) return 0;
    const rows = this.db
      .prepare(`SELECT name, pane, session, kind, model FROM team_members`)
      .all() as Array<{
      name: string;
      pane: string | null;
      session: string | null;
      kind: string;
      model: string | null;
    }>;
    if (rows.length === 0) return 0;

    const existingByName = new Map(rows.map((r) => [r.name, r]));
    const updates: Array<{
      name: string;
      pane: string | null;
      session: string | null;
      kind: string;
      model: string | null;
    }> = [];

    for (const entry of entries) {
      const cur = existingByName.get(entry.name);
      if (!cur) continue;
      const nextPane = entry.pane ?? cur.pane;
      const nextSession = entry.session ?? cur.session;
      const nextKind = entry.kind ?? cur.kind;
      const nextModel = entry.model ?? cur.model;
      if (
        nextPane !== cur.pane ||
        nextSession !== cur.session ||
        nextKind !== cur.kind ||
        nextModel !== cur.model
      ) {
        updates.push({
          name: entry.name,
          pane: nextPane,
          session: nextSession,
          kind: nextKind,
          model: nextModel,
        });
      }
    }

    if (updates.length === 0) return 0;
    this.transaction(() => {
      const stmt = this.db.prepare(
        `UPDATE team_members SET pane = ?, session = ?, kind = ?, model = ? WHERE name = ?`,
      );
      const clearStaleSnap = this.db.prepare(
        `DELETE FROM pane_snapshots WHERE name = ? AND pane_id IS NOT ?`,
      );
      for (const u of updates) {
        stmt.run(u.pane, u.session, u.kind, u.model, u.name);
        clearStaleSnap.run(u.name, u.pane);
      }
    });
    return updates.length;
  }

  /**
   * Sync rotated agent sessions and live model labels from optional `memberRoutingFile`
   * configured in `.tmpa/config.json`. Caches parsed JSON by file mtime+size for O(1) polling.
   */
  syncMemberRoutingFromConfig(): number {
    const cfg = this.getProjectConfig();
    const filePath = resolveMemberRoutingFile(this.root, cfg);
    if (!filePath || !existsSync(filePath)) return 0;

    try {
      const st = statSync(filePath);
      if (!st.isFile()) return 0;
      const aliases =
        cfg.memberNameAliases && typeof cfg.memberNameAliases === 'object' && !Array.isArray(cfg.memberNameAliases)
          ? cfg.memberNameAliases
          : undefined;
      const sig = `${filePath}|${st.mtimeMs}|${st.size}|${aliases ? JSON.stringify(aliases) : ''}`;
      let entries: MemberRoutingEntry[];
      if (this.memberRoutingCache && this.memberRoutingCache.sig === sig) {
        entries = this.memberRoutingCache.entries;
      } else {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
        entries = parseMemberRoutingJson(parsed, aliases);
        this.memberRoutingCache = { sig, entries };
      }
      return this.syncMemberRoutingEntries(entries);
    } catch {
      return 0;
    }
  }

  getProjectState(options: { includeReports?: boolean } = {}): ProjectState {
    const includeReports = options.includeReports !== false;
    return {
      project: this.getProject(),
      plan: this.getPlan(),
      team: this.getTeam(),
      tasks: this.getTasks(),
      verifyQueue: this.listVerifyQueue(),
      fieldTestCards: this.listFieldTestCards(),
      prototypeReviews: this.listPrototypeReviews(),
      panes: this.listPaneSnapshots(),
      chat: this.listChat(100),
      activeController: this.getActiveController(),
      nodePlan: this.getNodePlan(),
      planChecks: this.getPlanChecks(),
      issues: this.listIssues(),
      kbDocs: this.listKbDocs(),
      reports: includeReports ? this.listReports() : [],
      tokenUsage: this.getTokenUsage(),
      pageProgress: this.listPageProgress(),
      orchestratorInbox: this.listOrchestratorInbox({ limit: 50 }),
    };
  }

  importBundle(bundle: ImportBundleV1, { dryRun = false }: { dryRun?: boolean } = {}): ImportSummary {
    const run = (): ImportSummary => {
      const project = this.getProject();
      const summary: ImportSummary = {
        dryRun,
        source: bundle.source,
        milestonesAdded: 0,
        milestonesUpdated: 0,
        itemsAdded: 0,
        itemsUpdated: 0,
        itemsSkipped: 0,
        tasksAdded: 0,
        tasksSkipped: 0,
        verifyAdded: 0,
        eventsAdded: 0,
      };

      const goalValue = bundle.goal ?? bundle.plan?.goal;
      const currentMilestoneValue =
        bundle.currentMilestone !== undefined ? bundle.currentMilestone : bundle.plan?.currentMilestone;
      const bundleMilestones = bundle.milestones ?? bundle.plan?.milestones ?? [];
      const bundleItems = bundle.items ?? bundle.plan?.items ?? [];

      if (goalValue !== undefined && !dryRun) {
        this.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(goalValue);
      }

      const currentPlan = this.getPlan();
      const msMap = new Map(currentPlan.milestones.map((m) => [m.id, m]));
      let nextOrder = currentPlan.milestones.length;
      for (const m of bundleMilestones) {
        if (msMap.has(m.id)) {
          summary.milestonesUpdated += 1;
          if (!dryRun) {
            this.db
              .prepare(`UPDATE milestones SET title = ?, due = ? WHERE id = ?`)
              .run(m.title, m.due ?? null, m.id);
          }
        } else {
          summary.milestonesAdded += 1;
          if (!dryRun) {
            this.db
              .prepare(`INSERT INTO milestones (id, title, due, sort_order) VALUES (?, ?, ?, ?)`)
              .run(m.id, m.title, m.due ?? null, nextOrder);
          }
          nextOrder += 1;
        }
      }

      const existingItemsByExt = new Map(
        currentPlan.items.filter((i) => i.externalId).map((i) => [i.externalId!, i]),
      );
      const existingItemsById = new Set(currentPlan.items.map((i) => i.id));
      const itemIdByExt = new Map<string, string>(
        currentPlan.items.filter((i) => i.externalId).map((i) => [i.externalId!, i.id]),
      );

      for (const item of bundleItems) {
        const existing = existingItemsByExt.get(item.externalId);
        if (existing) {
          summary.itemsUpdated += 1;
          if (!dryRun) {
            this.db
              .prepare(
                `UPDATE plan_items SET kind = ?, title = ?, priority = ?, milestone_id = ?, source = ?, acceptance_criteria = ?, depends_on_json = ?, status = ? WHERE id = ?`,
              )
              .run(
                item.kind ?? existing.kind,
                item.title,
                item.priority ?? existing.priority,
                item.milestone !== undefined ? item.milestone : existing.milestone,
                item.source !== undefined ? item.source : existing.source,
                item.acceptanceCriteria !== undefined ? item.acceptanceCriteria : existing.acceptanceCriteria,
                JSON.stringify(item.dependsOn !== undefined ? item.dependsOn : (existing.dependsOn ?? [])),
                item.status ?? existing.status,
                existing.id,
              );
          }
        } else {
          let id = item.id ?? item.externalId;
          if (existingItemsById.has(id)) {
            let suffix = 2;
            while (existingItemsById.has(`${id}-${suffix}`)) suffix += 1;
            id = `${id}-${suffix}`;
          }
          existingItemsById.add(id);
          itemIdByExt.set(item.externalId, id);
          summary.itemsAdded += 1;
          if (!dryRun) {
            this.db
              .prepare(
                `INSERT INTO plan_items (id, external_id, kind, title, priority, milestone_id, source, acceptance_criteria, depends_on_json, status, task_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
              )
              .run(
                id,
                item.externalId,
                item.kind ?? 'feature',
                item.title,
                item.priority ?? 'P1',
                item.milestone ?? null,
                item.source ?? null,
                item.acceptanceCriteria ?? null,
                JSON.stringify(item.dependsOn ?? []),
                item.status ?? 'open',
              );
          }
        }
      }

      let taskState = this.getTasks();
      const existingTaskExt = new Set(
        taskState.tasks.map((tItem) => tItem.externalId).filter((v): v is string => v !== null),
      );
      for (const tIn of bundle.tasks ?? []) {
        if (existingTaskExt.has(tIn.externalId)) {
          summary.tasksSkipped += 1;
          continue;
        }
        summary.tasksAdded += 1;
        if (!dryRun) {
          const ts = tIn.ts ?? Math.round((Date.now() / 1000) * 10) / 10;
          const linkedPlanItemId = tIn.planItemExternalId ? itemIdByExt.get(tIn.planItemExternalId) ?? null : null;
          taskState = addTaskToState(taskState, tIn.title, ts, {
            planItemId: linkedPlanItemId,
            milestoneId: tIn.milestoneId ?? null,
            priority: tIn.priority ?? 'P1',
            acceptanceCriteria: tIn.acceptanceCriteria ?? null,
            externalId: tIn.externalId,
          });
          const created = taskState.tasks.at(-1)!;
          const resolvedAssignee = tIn.assignee?.trim() || tIn.agent?.trim() || null;
          if (resolvedAssignee || (tIn.step && tIn.step !== 'queued')) {
            created.agent = resolvedAssignee;
            created.step = tIn.step ?? 'queued';
            if (created.step !== 'queued') {
              created.history.push({ ts, step: created.step, by: created.agent });
            }
          }
          existingTaskExt.add(tIn.externalId);
          if (linkedPlanItemId) {
            this.db
              .prepare(`UPDATE plan_items SET task_id = ?, status = ? WHERE id = ?`)
              .run(created.id, created.step === 'done' ? 'done' : 'in_progress', linkedPlanItemId);
          }
        }
      }
      if (!dryRun && summary.tasksAdded > 0) {
        this.saveTasksState(taskState);
      }

      for (const vIn of bundle.verifyItems ?? []) {
        const existingVerify = this.db
          .prepare(`SELECT id FROM verify_queue WHERE title = ? AND status = 'pending'`)
          .get(vIn.title);
        if (existingVerify) continue;
        summary.verifyAdded += 1;
        if (!dryRun) {
          this.insertVerifyRow({
            taskId: null,
            kind: 'verify',
            title: vIn.title,
            summary: vIn.summary ?? '',
            sourceAgent: vIn.sourceAgent ?? null,
            options: ['Pass', 'Reject'],
            urgency: vIn.urgency ?? 'normal',
            createdAt: Math.round((Date.now() / 1000) * 10) / 10,
          });
        }
      }

      if ((bundle.fieldTestCards?.length ?? 0) > 0) {
        summary.fieldTestCardsUpserted = bundle.fieldTestCards!.length;
        if (!dryRun) {
          this.upsertFieldTestCards(bundle.fieldTestCards!);
        }
      }

      if ((bundle.prototypeReviews?.length ?? 0) > 0) {
        summary.prototypeReviewsUpserted = bundle.prototypeReviews!.length;
        if (!dryRun) {
          for (const pr of bundle.prototypeReviews!) {
            this.upsertPrototypeReview(pr);
          }
        }
      }

      if ((bundle.issues?.length ?? 0) > 0) {
        summary.issuesUpserted = bundle.issues!.length;
        if (!dryRun) {
          for (const iss of bundle.issues!) {
            this.upsertIssue(iss);
          }
        }
      }

      const bundleKb = bundle.kb ?? bundle.kbDocs ?? [];
      if (bundleKb.length > 0) {
        summary.kbUpserted = bundleKb.length;
        if (!dryRun) {
          for (const doc of bundleKb) {
            this.upsertKbDoc(doc);
          }
        }
      }

      if ((bundle.reports?.length ?? 0) > 0) {
        summary.reportsUpserted = bundle.reports!.length;
        if (!dryRun) {
          this.upsertReportsIncremental(bundle.reports!);
        }
      }

      if (bundle.tokenUsage) {
        summary.tokenUsageUpdated = true;
        if (!dryRun) {
          this.setTokenUsage(bundle.tokenUsage);
        }
      }

      if ((bundle.pageProgress?.length ?? 0) > 0) {
        summary.pageProgressUpserted = bundle.pageProgress!.length;
        if (!dryRun) {
          this.upsertPageProgress(bundle.pageProgress!);
        }
      }

      if ((bundle.events?.length ?? 0) > 0) {
        // Idempotent event deduplication: compare normalized (ts, who, kind, text) AND 290-char prefix
        // so re-syncs never duplicate long/truncated rows from older imports.
        const existingEventKeys = new Set<string>();
        const existingRows = this.db
          .prepare(`SELECT ts, who, kind, text FROM events`)
          .all() as Array<{ ts: number; who: string; kind: string; text: string }>;
        for (const r of existingRows) {
          const tsKey = Math.round(Number(r.ts) * 10) / 10;
          const prefix = String(r.text ?? '').slice(0, 290);
          existingEventKeys.add(`${tsKey}|${r.who}|${r.kind}|${prefix}`);
        }

        for (const evIn of bundle.events ?? []) {
          const normalized = normalizeEvent(evIn);
          const key = `${normalized.ts}|${normalized.who}|${normalized.kind}|${normalized.text.slice(0, 290)}`;
          if (existingEventKeys.has(key)) continue;
          existingEventKeys.add(key);
          summary.eventsAdded += 1;
          if (!dryRun) {
            this.appendEventRow(normalized);
          }
        }
      }

      // D25: Automatically infer task assignees from dispatch / note / ruling events during import/sync
      // for tasks that did not carry an explicit worker assignee (excluding controller/deputy relays).
      if (!dryRun && (bundle.events?.length ?? 0) > 0) {
        const team = this.getTeam();
        const memberNames = [
          ...(team.orchestrator ? [team.orchestrator.name] : []),
          ...team.agents.map((a) => a.name),
        ];
        if (memberNames.length > 0) {
          const excludeMembers = resolveControllerMemberNames(team);
          const curTasks = this.getTasks();
          const recentEvents = this.readLatestEvents(3000).items;
          const inferred = inferTaskClaimsFromEvents(curTasks.tasks, recentEvents, memberNames, {
            excludeMembers,
          });
          let changed = false;
          for (const task of curTasks.tasks) {
            const claim = inferred.get(task.id);
            if (!claim) continue;
            if (!task.agent || excludeMembers.has(task.agent.toLowerCase())) {
              task.agent = claim.assignee;
              changed = true;
            }
          }
          if (changed) {
            this.saveTasksState(curTasks);
          }
        }
      }

      if (!dryRun) {
        if (typeof currentMilestoneValue === 'string' && currentMilestoneValue.trim()) {
          this.db
            .prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('current_milestone', ?)`)
            .run(currentMilestoneValue.trim());
        }
        if (bundle.sources) {
          summary.sourcesUpdated = true;
          try {
            writeProjectConfig(this.root, {
              ...(goalValue ? { goal: goalValue } : {}),
              ...(typeof currentMilestoneValue === 'string' && currentMilestoneValue.trim()
                ? { currentMilestone: currentMilestoneValue.trim() }
                : {}),
              ...(bundle.sources.gitRepos ? { gitRepos: bundle.sources.gitRepos } : {}),
              ...(bundle.sources.diagramDirs ? { diagramDirs: bundle.sources.diagramDirs } : {}),
              ...(bundle.sources.prototypeDirs ? { prototypeDirs: bundle.sources.prototypeDirs } : {}),
              ...(bundle.sources.kbRoots ? { kbRoots: bundle.sources.kbRoots } : {}),
              ...(bundle.sources.testCardDirs ? { testCardDirs: bundle.sources.testCardDirs } : {}),
              ...(bundle.sources.workflowGates ? { workflowGates: bundle.sources.workflowGates } : {}),
            });
          } catch {
            // Ignore config write failures on read-only filesystems
          }
        }
        const sources = new Set(project.importSources);
        sources.add(bundle.source);
        this.db
          .prepare(`UPDATE projects SET import_sources_json = ?, updated_at = ? WHERE id = 'default'`)
          .run(JSON.stringify([...sources]), new Date().toISOString());
        try {
          ensureDefaultAutoDispatchDisabled(this.root);
        } catch {
          // Ignore config write failures on read-only filesystems; importSources still enforces false.
        }
      }

      return summary;
    };

    return dryRun ? run() : this.transaction(run);
  }

  getDataVersion(): number {
    const row = this.db.prepare('PRAGMA data_version').get() as { data_version?: number } | undefined;
    return Number(row?.data_version ?? 0);
  }
}
