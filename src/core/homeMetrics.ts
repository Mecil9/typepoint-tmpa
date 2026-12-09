import type {
  Agent,
  Event,
  Milestone,
  NodePlanOverview,
  PaneHealthRow,
  PlanItem,
  Task,
  TeamState,
} from '../types.js';

export interface ShortSessionId {
  short: string;
  full: string;
}

const SESSION_PREFIX_RE = /^[a-z0-9_-]+:/i;

/**
 * D7: Format long session/pane identifiers to at most 8 characters for compact card headers,
 * preserving the full raw string for hover tooltips.
 */
export function formatShortSessionId(raw: string | null | undefined, maxLen = 8): ShortSessionId | null {
  if (!raw) return null;
  const full = raw.trim();
  if (!full) return null;
  const stripped = full.replace(SESSION_PREFIX_RE, '').trim();
  const base = stripped || full;
  const short = base.length > maxLen ? base.slice(0, maxLen) : base;
  return { short, full };
}

/**
 * D9: Unified concurrency count across TopBar and Deputy Watcher — strictly counts
 * live sessions whose status is 'working'.
 */
export function countLiveWorkingSessions(paneHealth: readonly PaneHealthRow[]): number {
  let count = 0;
  for (const row of paneHealth) {
    if (row.status === 'working') count += 1;
  }
  return count;
}

export interface MilestoneProgressRow {
  id: string;
  title: string;
  shortTitle: string;
  done: number;
  total: number;
  pct: number;
  status: 'todo' | 'in_progress' | 'done';
  isCompleted: boolean;
  orderIndex: number;
}

export interface MilestoneProgressOptions {
  currentMilestone?: string | null;
  nodePlan?: NodePlanOverview | null;
}

export interface OverallProgressSummary {
  done: number;
  total: number;
  pct: number;
  completedMilestones: number;
  activeMilestones: number;
  primaryMilestone: MilestoneProgressRow | null;
  rows: MilestoneProgressRow[];
}

const ACTIVE_TASK_STEPS = new Set<Task['step']>([
  'dispatched',
  'working',
  'delivered',
  'in_review',
  'reviewed',
  'verify',
]);

function normalizeMilestoneStatus(raw: string | undefined | null): 'todo' | 'in_progress' | 'done' | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'doing' || v === 'in_progress' || v === 'active' || v === 'current' || v === '进行中') {
    return 'in_progress';
  }
  if (v === 'done' || v === 'completed' || v === 'verified' || v === '已完成') {
    return 'done';
  }
  if (v === 'todo' || v === 'planned' || v === 'pending' || v === 'open' || v === '未开始') {
    return 'todo';
  }
  return null;
}

function isPlanItemDone(item: PlanItem, taskById: Map<number, Task>, taskByPlanId: Map<string, Task[]>): boolean {
  const status = String(item.status ?? '').toLowerCase();
  if (status === 'done' || status === 'completed' || status === 'verified') return true;
  if (item.taskId != null && taskById.get(item.taskId)?.step === 'done') return true;
  const linked = taskByPlanId.get(item.id) ?? (item.externalId ? taskByPlanId.get(item.externalId) : undefined);
  if (linked && linked.length > 0 && linked.every((t) => t.step === 'done')) return true;
  return false;
}

/**
 * D8: Compute milestone & overall progress across ALL plan items plus any unlinked tasks.
 * Current milestone resolution priority:
 *  1) Explicitly specified in project config / imported plan (`currentMilestone`) or `nodePlan.currentNodeId`.
 *  2) First milestone whose status is `in_progress` (explicit status or derived from active progress/tasks).
 *  3) Fallback: first incomplete milestone with items, or first milestone overall.
 */
export function computeMilestoneProgress(
  milestones: readonly Milestone[],
  planItems: readonly PlanItem[],
  tasks: readonly Task[],
  options: MilestoneProgressOptions = {},
): OverallProgressSummary {
  const taskById = new Map<number, Task>();
  const taskByPlanId = new Map<string, Task[]>();
  const planItemIds = new Set<string>();
  const activeTaskMilestones = new Set<string>();

  for (const item of planItems) {
    planItemIds.add(item.id);
    if (item.externalId) planItemIds.add(item.externalId);
  }

  for (const t of tasks) {
    taskById.set(t.id, t);
    if (t.planItemId) {
      const list = taskByPlanId.get(t.planItemId) ?? [];
      list.push(t);
      taskByPlanId.set(t.planItemId, list);
    }
    if (t.milestoneId && ACTIVE_TASK_STEPS.has(t.step)) {
      activeTaskMilestones.add(t.milestoneId);
    }
  }

  const nodeById = new Map<string, { name?: string; status?: string }>();
  for (const node of options.nodePlan?.nodes ?? []) {
    if (node.id) {
      nodeById.set(node.id.toLowerCase(), { name: node.name, status: node.status });
    }
  }

  const unlinkedTasks = tasks.filter((t) => !t.planItemId || !planItemIds.has(t.planItemId));

  let overallDone = 0;
  let overallTotal = 0;
  for (const item of planItems) {
    overallTotal += 1;
    if (isPlanItemDone(item, taskById, taskByPlanId)) overallDone += 1;
  }
  for (const t of unlinkedTasks) {
    overallTotal += 1;
    if (t.step === 'done') overallDone += 1;
  }
  const overallPct = overallTotal > 0 ? Math.round((overallDone / overallTotal) * 100) : 0;

  const rawRows: MilestoneProgressRow[] = milestones.map((m, idx) => {
    const mItems = planItems.filter((p) => p.milestone === m.id);
    const mUnlinked = unlinkedTasks.filter((t) => t.milestoneId === m.id);
    let done = 0;
    let hasExplicitInProgressItem = false;
    for (const item of mItems) {
      if (isPlanItemDone(item, taskById, taskByPlanId)) {
        done += 1;
      } else if (item.status === 'in_progress') {
        hasExplicitInProgressItem = true;
      }
    }
    for (const t of mUnlinked) {
      if (t.step === 'done') done += 1;
    }
    const total = mItems.length + mUnlinked.length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const isCompleted = total > 0 && done >= total;

    const nodeMeta = nodeById.get(m.id.toLowerCase());
    const explicitStatus = normalizeMilestoneStatus(m.status) ?? normalizeMilestoneStatus(nodeMeta?.status);
    let status: 'todo' | 'in_progress' | 'done';
    if (isCompleted) {
      status = 'done';
    } else if (explicitStatus) {
      status = explicitStatus;
    } else if ((done > 0 && done < total) || hasExplicitInProgressItem || activeTaskMilestones.has(m.id)) {
      status = 'in_progress';
    } else {
      status = 'todo';
    }

    const fullTitle = m.title?.trim() || m.id;
    const shortTitle = nodeMeta?.name?.trim() || fullTitle;

    return {
      id: m.id,
      title: fullTitle,
      shortTitle,
      done,
      total,
      pct,
      status,
      isCompleted,
      orderIndex: idx,
    };
  });

  const completedMilestones = rawRows.filter((r) => r.isCompleted || r.status === 'done').length;
  const activeMilestones = rawRows.filter((r) => r.total > 0 && !r.isCompleted && r.status !== 'done').length;

  // Rule 1: Explicitly specified currentMilestone (config / imported plan / nodePlan.currentNodeId)
  const explicitKey =
    options.currentMilestone?.trim() || options.nodePlan?.currentNodeId?.trim() || null;
  let primaryMilestone: MilestoneProgressRow | null = null;
  if (explicitKey) {
    const needle = explicitKey.toLowerCase();
    primaryMilestone =
      rawRows.find(
        (r) =>
          r.id.toLowerCase() === needle ||
          r.title.toLowerCase() === needle ||
          r.shortTitle.toLowerCase() === needle,
      ) ?? null;
  }
  // Rule 2: First milestone in original order whose status is 'in_progress'
  if (!primaryMilestone) {
    primaryMilestone = rawRows.find((r) => r.status === 'in_progress') ?? null;
  }
  // Rule 3: Fallback — first incomplete milestone with items, or first milestone overall
  if (!primaryMilestone) {
    primaryMilestone = rawRows.find((r) => r.total > 0 && !r.isCompleted) ?? rawRows[0] ?? null;
  }

  // Sort display list: primaryMilestone pinned first, then other in_progress, then todo, then done.
  const rows = [...rawRows].sort((a, b) => {
    if (primaryMilestone) {
      if (a.id === primaryMilestone.id) return -1;
      if (b.id === primaryMilestone.id) return 1;
    }
    const rank = (r: MilestoneProgressRow) => {
      if (r.status === 'in_progress') return 0;
      if (r.status === 'todo' && r.total > 0) return 1;
      if (r.status === 'done' || r.isCompleted) return 2;
      return 3;
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.orderIndex - b.orderIndex;
  });

  return {
    done: overallDone,
    total: overallTotal,
    pct: overallPct,
    completedMilestones,
    activeMilestones,
    primaryMilestone,
    rows,
  };
}

export interface LiveGitWorktree {
  path: string;
  branch: string | null;
  sha: string;
  subject?: string | null;
  author?: string | null;
  ts?: number | null;
}

export interface FocusTaskDisplay {
  worktree: string | null;
  worktreePath: string | null;
  worktreeCommit: string | null;
  owner: string | null;
  latestFile: string | null;
  latestLog: string | null;
  milestoneTitle: string | null;
}

const FEATURE_CODE_RE = /\b([A-Z]{2,6}-\d{2,4})\b/;

/**
 * Authentically match a live Git worktree to a task/owner using real branch/path tokens.
 * Never fabricates a worktree when no real match exists.
 */
export function matchWorktreeForTask(
  task: Task | null,
  owner: string | null,
  worktrees: readonly LiveGitWorktree[] = [],
): LiveGitWorktree | null {
  if (!task || worktrees.length === 0) return null;

  if (task.worktreeBranch || task.worktreePath) {
    const exact = worktrees.find(
      (w) =>
        (task.worktreeBranch && w.branch === task.worktreeBranch) ||
        (task.worktreePath && w.path === task.worktreePath),
    );
    if (exact) return exact;
  }

  const nonMain = worktrees.filter((w) => w.branch && w.branch !== 'main' && w.branch !== 'master');
  const pool = nonMain.length > 0 ? nonMain : worktrees;

  const codeMatch = FEATURE_CODE_RE.exec(task.title)?.[1]?.toLowerCase() ?? null;
  if (codeMatch) {
    const byCode = pool.find((w) => `${w.branch ?? ''} ${w.path}`.toLowerCase().includes(codeMatch));
    if (byCode) return byCode;
  }

  if (owner) {
    const ownerLow = owner.trim().toLowerCase();
    if (ownerLow.length >= 2) {
      const byOwner = pool.find((w) => {
        const hay = `${w.branch ?? ''} ${w.path}`.toLowerCase();
        return hay.includes(ownerLow);
      });
      if (byOwner) return byOwner;
    }
  }

  return null;
}

/**
 * Rank tasks for Cell 3 focus selection: prioritize tasks that have real live context
 * (selected agent, live working owner, matched worktree, recent events) instead of picking smallest ID.
 */
export function rankFocusTasks(
  tasks: readonly Task[],
  events: readonly Event[],
  paneHealth: readonly PaneHealthRow[],
  worktrees: readonly LiveGitWorktree[] = [],
  selectedAgent: string | null = null,
): Task[] {
  const workingOwners = new Set(paneHealth.filter((p) => p.status === 'working').map((p) => p.name));
  const recentOwnerEventTs = new Map<string, number>();
  const recentTaskEventTs = new Map<number, number>();
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.task != null && !recentTaskEventTs.has(ev.task)) {
      recentTaskEventTs.set(ev.task, ev.ts);
    }
    if (ev.to && !recentOwnerEventTs.has(ev.to)) {
      recentOwnerEventTs.set(ev.to, ev.ts);
    }
    if (ev.who && !recentOwnerEventTs.has(ev.who)) {
      recentOwnerEventTs.set(ev.who, ev.ts);
    }
  }

  const scoreTask = (t: Task): number => {
    let score = 0;
    if (t.step === 'done') return -1000;
    if (selectedAgent && t.agent === selectedAgent) score += 120;
    if (t.step === 'working') score += 45;
    else if (t.step === 'verify' || t.step === 'blocked') score += 38;
    else if (t.step === 'in_review' || t.step === 'dispatched') score += 32;
    else if (t.step === 'delivered' || t.step === 'reviewed') score += 24;
    else if (t.step === 'queued') score += 5;

    const owner = t.agent?.trim() || null;
    if (owner) {
      score += 30;
      if (workingOwners.has(owner)) score += 35;
      if (recentOwnerEventTs.has(owner)) score += 15;
    }
    if (t.worktreeBranch || t.worktreePath || matchWorktreeForTask(t, owner, worktrees)) {
      score += 25;
    }
    if (recentTaskEventTs.has(t.id)) score += 22;
    return score;
  };

  const open = tasks.filter((t) => t.step !== 'done');
  const source = open.length > 0 ? open : [...tasks];
  return [...source].sort((a, b) => {
    const diff = scoreTask(b) - scoreTask(a);
    if (diff !== 0) return diff;
    return a.id - b.id;
  });
}

/**
 * D11: Extract strictly authentic fields for the Focus Task cell.
 * Never fabricates fallback values such as `tmpa/t-N`, `lead`, `src/ · docs/`, or `monitoring`.
 */
export function deriveFocusTaskDisplay(
  activeTask: Task | null,
  milestones: readonly Milestone[],
  events: readonly Event[],
  paneHealth: readonly PaneHealthRow[],
  teamAgents: readonly Agent[],
  worktrees: readonly LiveGitWorktree[] = [],
): FocusTaskDisplay {
  if (!activeTask) {
    return {
      worktree: null,
      worktreePath: null,
      worktreeCommit: null,
      owner: null,
      latestFile: null,
      latestLog: null,
      milestoneTitle: null,
    };
  }
  const owner = activeTask.agent?.trim() || null;
  const ownerPane = owner ? paneHealth.find((p) => p.name === owner) : undefined;
  const ownerAgent = owner ? teamAgents.find((a) => a.name === owner) : undefined;
  const matchedWt = matchWorktreeForTask(activeTask, owner, worktrees);

  const worktree =
    activeTask.worktreeBranch?.trim() ||
    activeTask.worktreePath?.trim() ||
    ownerPane?.worktree?.trim() ||
    ownerAgent?.worktree?.trim() ||
    matchedWt?.branch?.trim() ||
    null;
  const worktreePath = activeTask.worktreePath?.trim() || matchedWt?.path?.trim() || null;
  const worktreeCommit = matchedWt?.subject
    ? `${matchedWt.sha.slice(0, 7)} ${matchedWt.subject}`
    : matchedWt?.sha
    ? matchedWt.sha.slice(0, 7)
    : null;

  const featureCode = FEATURE_CODE_RE.exec(activeTask.title)?.[1] ?? null;
  let latestTaskEvent: Event | null = null;
  let latestTaskFile: string | null = null;
  let latestOwnerEvent: Event | null = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    const matchesTask =
      ev.task === activeTask.id ||
      (featureCode !== null && ev.text.includes(featureCode));
    if (matchesTask) {
      if (!latestTaskEvent) latestTaskEvent = ev;
      if (!latestTaskFile && ev.file?.trim()) {
        latestTaskFile = ev.file.trim();
      }
      if (latestTaskEvent && latestTaskFile) break;
    } else if (owner && !latestOwnerEvent && (ev.who === owner || ev.to === owner)) {
      latestOwnerEvent = ev;
      if (!latestTaskFile && ev.file?.trim()) {
        latestTaskFile = ev.file.trim();
      }
    }
  }

  const latestFile =
    latestTaskFile ||
    ownerPane?.deliverable?.trim() ||
    ownerAgent?.deliverable?.trim() ||
    worktreeCommit ||
    null;
  const latestLog = latestTaskEvent?.text?.trim() || latestOwnerEvent?.text?.trim() || null;
  const milestoneTitle = activeTask.milestoneId
    ? milestones.find((m) => m.id === activeTask.milestoneId)?.title?.trim() || activeTask.milestoneId
    : null;

  return {
    worktree,
    worktreePath,
    worktreeCommit,
    owner,
    latestFile,
    latestLog,
    milestoneTitle,
  };
}

/**
 * D12: Shorten verbose model labels for compact seat badges while keeping empty models null.
 */
export function formatSeatModelShort(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  if (!trimmed) return null;
  return trimmed
    .replace(/\s*[（(]\s*Orca[^)）]*[)）]\s*$/i, '')
    .replace(/^codex\s+/i, '')
    .replace(/^pi\s*[·•-]\s*/i, '')
    .replace(/\s+(high|medium|low|flash)$/i, '')
    .trim() || trimmed;
}

/**
 * True ONLY when an agent is genuinely errored/blocked or its backing pane is crashed/missing.
 * A normally working agent that simply hasn't reported a recent event is NOT errored.
 */
export function isAgentErrored(pane: Pick<PaneHealthRow, 'status' | 'interrupted'>): boolean {
  return pane.status === 'blocked' || Boolean(pane.interrupted);
}

/**
 * True when an agent is NOT errored/blocked, yet has exceeded quiet-report thresholds
 * (no new progress events for >= 45m / >= 90m).
 */
export function isAgentQuietNoReport(
  pane: Pick<PaneHealthRow, 'status' | 'interrupted' | 'quietLevel' | 'quietMinutes'>,
): boolean {
  if (isAgentErrored(pane)) return false;
  if (pane.quietLevel !== 'warn' && pane.quietLevel !== 'bad') return false;
  return pane.quietMinutes !== null && pane.quietMinutes > 0;
}

/**
 * Human-readable amber marker for an agent that is running/assigned without recent progress reports.
 */
export function formatQuietNoReportLabel(
  quietMinutes: number | null | undefined,
  lang: 'zh' | 'en',
  compact = false,
): string | null {
  if (quietMinutes == null || !Number.isFinite(quietMinutes) || quietMinutes <= 0) return null;
  const mins = Math.round(quietMinutes);
  if (compact) {
    return lang === 'zh' ? `${mins}m 无回报` : `${mins}m quiet`;
  }
  return lang === 'zh' ? `${mins} 分钟无回报` : `${mins}m no report`;
}

/**
 * Semantic border tone for an agent card:
 *  - 'danger' (red) ONLY for genuinely blocked / crashed-pane agents
 *  - 'ok' (green) for normally working agents (even when quiet without recent report)
 *  - 'neutral' for idle / unknown agents without error
 */
export function resolveAgentCardTone(
  pane: Pick<PaneHealthRow, 'status' | 'interrupted'>,
): 'danger' | 'ok' | 'neutral' {
  if (isAgentErrored(pane)) return 'danger';
  if (pane.status === 'working') return 'ok';
  return 'neutral';
}

export interface SeatDisplayRow {
  pane: PaneHealthRow;
  modelFull: string | null;
  modelShort: string | null;
}

/**
 * D12 + D17: Join pane health with team agent models and sort active seats first.
 */
export function buildSortedSeatRows(
  paneHealth: readonly PaneHealthRow[],
  teamAgents: readonly Agent[],
): SeatDisplayRow[] {
  const byName = new Map(teamAgents.map((a) => [a.name, a]));
  return paneHealth
    .map((pane, idx) => {
      const modelFull = byName.get(pane.name)?.model?.trim() || null;
      return {
        pane,
        modelFull,
        modelShort: formatSeatModelShort(modelFull),
        idx,
      };
    })
    .sort((a, b) => {
      const rank = (p: PaneHealthRow) => {
        if (p.status === 'working' && !isAgentErrored(p)) return 0;
        if (isAgentErrored(p)) return 1;
        if (isAgentQuietNoReport(p)) return 2;
        return 3;
      };
      const ra = rank(a.pane);
      const rb = rank(b.pane);
      if (ra !== rb) return ra - rb;
      return a.idx - b.idx;
    })
    .map(({ pane, modelFull, modelShort }) => ({ pane, modelFull, modelShort }));
}

export function formatEventTimeShort(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '--:--';
  const d = new Date(ts * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export type SemanticTone = 'ok' | 'amber' | 'danger' | 'neutral';

/**
 * D24: Unified concurrency slot semantic color:
 *  - Red ('danger') ONLY when an agent is abnormal (blocked / timeout >90m / failed).
 *  - Yellow ('amber') when any agent needs attention (quiet warning >45m).
 *  - Green ('ok') whenever workers are running normally (even at full capacity N/N).
 */
export function resolveConcurrencyTone(
  activeCount: number,
  abnormalCount: number,
  warnCount: number,
): SemanticTone {
  if (abnormalCount > 0) return 'danger';
  if (warnCount > 0) return 'amber';
  if (activeCount > 0) return 'ok';
  return 'neutral';
}

/**
 * D24: Unified task step semantic tone:
 *  - Green ('ok') = normal active or completed (`working`, `done`, `accepted`)
 *  - Yellow ('amber') = waiting / needs attention (`dispatched`, `delivered`, `in_review`, `reviewed`, `verify`)
 *  - Red ('danger') = problem / error (`blocked`)
 *  - Neutral = queued
 */
export function resolveTaskStepTone(step: Task['step'] | string): SemanticTone {
  if (step === 'blocked') return 'danger';
  if (step === 'working' || step === 'done' || step === 'accepted') return 'ok';
  if (step === 'verify' || step === 'in_review' || step === 'delivered' || step === 'reviewed' || step === 'dispatched') {
    return 'amber';
  }
  return 'neutral';
}

export interface PartitionedTasks {
  assigned: Array<{ task: Task; assignee: string }>;
  unassigned: Task[];
}

/**
 * D22: Partition tasks into explicitly assigned tasks vs unassigned tasks ("待分派"),
 * using optional fallback resolver (e.g., title tag matching known members).
 */
export function partitionTasksByAssignee(
  tasks: readonly Task[],
  fallbackOwner?: (task: Task) => string | null,
): PartitionedTasks {
  const assigned: Array<{ task: Task; assignee: string }> = [];
  const unassigned: Task[] = [];
  for (const task of tasks) {
    const owner = task.agent?.trim() || fallbackOwner?.(task)?.trim() || null;
    if (owner) {
      assigned.push({ task, assignee: owner });
    } else {
      unassigned.push(task);
    }
  }
  return { assigned, unassigned };
}

export interface DispatchClaimMatch {
  assignee: string;
  pattern: 'structured_dispatch' | 'arrow_header' | 'ruling_prefix' | 'notice_prefix' | 'accept_todo';
  taskIds: number[];
  refCodes: string[];
}

export interface DispatchClaimOptions {
  aliases?: Readonly<Record<string, string>>;
  excludeMembers?: ReadonlySet<string>;
}

const LEADING_EVENT_TAG_RE = /^(?:\[(?:通知|裁定|派单|事件|dispatch|note|ruling)\]\s*)+/i;
const ARROW_DISPATCH_RE = /^【[^】→]+→\s*([a-zA-Z0-9_\u4e00-\u9fa5-]+)/;
const RULING_PREFIX_RE = /^裁定\s+([a-zA-Z0-9_\u4e00-\u9fa5-]+)/;
const NOTICE_PREFIX_RE = /^通知\s+([a-zA-Z0-9_\u4e00-\u9fa5-]+)/;
const ACCEPT_TODO_RE = /^([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s+接\s+(\d+)\s*[：:]/;
const REF_CODE_CHAIN_RE = /\b([A-Z]{2,6})-(\d+)((?:\s*[\/／、,，~～]\s*\d+)*)/g;
const TASK_NUM_RE = /(?:#(\d+)|todo:(\d+)|(?:^|\s)接\s+(\d+)\s*[：:])/gi;

function extractRefCodesWithRanges(text: string): string[] {
  const out = new Set<string>();
  REF_CODE_CHAIN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REF_CODE_CHAIN_RE.exec(text)) !== null) {
    const prefix = m[1];
    const firstDigits = m[2];
    const tail = m[3] ?? '';
    const padWidth = firstDigits.length;
    out.add(`${prefix}-${firstDigits}`);
    if (!tail) continue;

    let prevNum = Number(firstDigits);
    const segRe = /([\/／、,，~～])\s*(\d+)/g;
    let sm: RegExpExecArray | null;
    while ((sm = segRe.exec(tail)) !== null) {
      const sep = sm[1];
      const nextDigits = sm[2];
      const nextNum = Number(nextDigits);
      if (!Number.isFinite(nextNum) || nextNum < 0) continue;
      if ((sep === '~' || sep === '～') && Number.isFinite(prevNum) && nextNum >= prevNum && nextNum - prevNum <= 20) {
        for (let n = prevNum; n <= nextNum; n += 1) {
          out.add(`${prefix}-${String(n).padStart(padWidth, '0')}`);
        }
      } else {
        out.add(`${prefix}-${nextDigits.padStart(padWidth, '0')}`);
      }
      prevNum = nextNum;
    }
  }
  return [...out];
}

/**
 * Identify controller/deputy member names that act as message relays rather than task workers
 * when inferring task assignees from general notice/ruling events.
 */
export function resolveControllerMemberNames(team: Pick<TeamState, 'orchestrator' | 'agents'>): Set<string> {
  const out = new Set<string>();
  if (team.orchestrator?.name) {
    out.add(team.orchestrator.name.toLowerCase());
  }
  for (const agent of team.agents) {
    const lowName = agent.name.trim().toLowerCase();
    const role = (agent.role ?? '').trim();
    if (
      lowName === 'deputy' ||
      lowName === 'lead' ||
      lowName === 'controller' ||
      /\b(deputy|orchestrator|controller)\b|辅控|总控/i.test(role)
    ) {
      out.add(lowName);
    }
  }
  return out;
}

function resolveCanonicalMember(
  raw: string | null | undefined,
  memberByLower: ReadonlyMap<string, string>,
  aliases?: Readonly<Record<string, string>>,
  excludeLower?: ReadonlySet<string>,
): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[：:,，、）】\]]+$/, '');
  if (!cleaned) return null;
  const low = cleaned.toLowerCase();
  const aliased = aliases?.[cleaned] ?? aliases?.[low];
  const candidate = (aliased ?? cleaned).toLowerCase();
  if (excludeLower?.has(candidate)) return null;
  return memberByLower.get(candidate) ?? null;
}

/**
 * D25: Parse a dispatch, note, or ruling event to identify which member claimed/was assigned which task(s).
 * Supports structured `to` on `dispatch` / `note` / `ruling` events as well as message-bus prefixes:
 *   - `【<sender>→<member>】...`
 *   - `裁定 <member>：...`
 *   - `通知 <member>：...`
 *   - `<member> 接 <id>：...`
 * Also expands abbreviated code lists and ranges (e.g. `MODE-032／033／034` or `MODE-032～035`).
 */
export function parseEventDispatchClaim(
  event: Pick<Event, 'kind' | 'who' | 'to' | 'task' | 'text'>,
  validMembers: readonly string[],
  options: DispatchClaimOptions = {},
): DispatchClaimMatch | null {
  if (event.kind !== 'dispatch' && event.kind !== 'note' && event.kind !== 'ruling') return null;

  const memberByLower = new Map<string, string>();
  for (const m of validMembers) {
    if (m.trim()) memberByLower.set(m.trim().toLowerCase(), m.trim());
  }
  if (memberByLower.size === 0) return null;

  const excludeLower = new Set<string>();
  for (const ex of options.excludeMembers ?? []) {
    excludeLower.add(ex.toLowerCase());
  }

  const rawText = (event.text ?? '').trim();
  const body = rawText.replace(LEADING_EVENT_TAG_RE, '').trim();

  let assignee: string | null = null;
  let pattern: DispatchClaimMatch['pattern'] | null = null;

  // 1. Explicit `to` field on dispatch / note / ruling events (when targeting a worker, not an excluded controller)
  if (event.to) {
    const target = resolveCanonicalMember(event.to, memberByLower, options.aliases, excludeLower);
    if (target) {
      assignee = target;
      pattern =
        event.kind === 'dispatch'
          ? 'structured_dispatch'
          : event.kind === 'ruling' || RULING_PREFIX_RE.test(body)
            ? 'ruling_prefix'
            : 'notice_prefix';
    }
  }

  // 2. `<member> 接 <todo>：`
  if (!assignee) {
    const mAccept = ACCEPT_TODO_RE.exec(body);
    if (mAccept) {
      assignee = resolveCanonicalMember(mAccept[1], memberByLower, options.aliases, excludeLower);
      if (assignee) pattern = 'accept_todo';
    }
  }

  // 3. `【<sender>→<member>...】` (at start of body or immediately after `通知/裁定 <member>：`)
  if (!assignee) {
    const mArrow = ARROW_DISPATCH_RE.exec(body);
    if (mArrow) {
      assignee = resolveCanonicalMember(mArrow[1], memberByLower, options.aliases, excludeLower);
      if (assignee) pattern = 'arrow_header';
    }
  }

  // 4. `裁定 <member>：...`
  if (!assignee) {
    const mRuling = RULING_PREFIX_RE.exec(body);
    if (mRuling) {
      const innerBody = body.replace(/^裁定\s+[^：:\s]+[：:]?\s*/, '');
      const innerArrow = ARROW_DISPATCH_RE.exec(innerBody);
      assignee =
        resolveCanonicalMember(mRuling[1], memberByLower, options.aliases, excludeLower) ??
        (innerArrow ? resolveCanonicalMember(innerArrow[1], memberByLower, options.aliases, excludeLower) : null);
      if (assignee) pattern = 'ruling_prefix';
    }
  }

  // 5. `通知 <member>：...` (skips pure CCs to excluded controller/deputy unless inner arrow targets a worker)
  if (!assignee) {
    const mNotice = NOTICE_PREFIX_RE.exec(body);
    if (mNotice) {
      const direct = resolveCanonicalMember(mNotice[1], memberByLower, options.aliases, excludeLower);
      if (direct) {
        assignee = direct;
        pattern = 'notice_prefix';
      } else {
        const innerBody = body.replace(/^通知\s+[^：:\s]+[：:]?\s*/, '');
        const innerArrow = ARROW_DISPATCH_RE.exec(innerBody);
        if (innerArrow) {
          assignee = resolveCanonicalMember(innerArrow[1], memberByLower, options.aliases, excludeLower);
          if (assignee) pattern = 'arrow_header';
        }
      }
    }
  }

  if (!assignee || !pattern) return null;

  const taskIds = new Set<number>();
  if (typeof event.task === 'number' && Number.isFinite(event.task)) {
    taskIds.add(event.task);
  }
  TASK_NUM_RE.lastIndex = 0;
  let numMatch: RegExpExecArray | null;
  while ((numMatch = TASK_NUM_RE.exec(body)) !== null) {
    const rawNum = numMatch[1] ?? numMatch[2] ?? numMatch[3];
    if (rawNum) {
      const n = Number(rawNum);
      if (Number.isInteger(n) && n > 0) taskIds.add(n);
    }
  }

  const refCodes = extractRefCodesWithRanges(body);

  if (taskIds.size === 0 && refCodes.length === 0) return null;
  return {
    assignee,
    pattern,
    taskIds: [...taskIds],
    refCodes,
  };
}

export interface InferredTaskClaim {
  assignee: string;
  eventN: number;
  eventTs: number;
  pattern: DispatchClaimMatch['pattern'];
}

/**
 * D25: Scan chronological events and map matching tasks (by task.id, task.externalId, task.planItemId,
 * or leading feature code in task.title) to the latest member who claimed / was dispatched that task.
 */
export function inferTaskClaimsFromEvents(
  tasks: readonly Pick<Task, 'id' | 'title' | 'externalId' | 'planItemId'>[],
  events: readonly Pick<Event, 'n' | 'ts' | 'kind' | 'who' | 'to' | 'task' | 'text'>[],
  validMembers: readonly string[],
  options: DispatchClaimOptions = {},
): Map<number, InferredTaskClaim> {
  const byTaskId = new Map<number, number>();
  const byRefCode = new Map<string, number[]>();

  const registerCode = (code: string, taskId: number) => {
    const key = code.toUpperCase();
    const list = byRefCode.get(key) ?? [];
    if (!list.includes(taskId)) list.push(taskId);
    byRefCode.set(key, list);
  };

  for (const t of tasks) {
    byTaskId.set(t.id, t.id);
    if (t.externalId) {
      const cleaned = t.externalId.replace(/^[a-z]+:/i, '');
      registerCode(cleaned, t.id);
    }
    if (t.planItemId) {
      const cleaned = t.planItemId.replace(/^[a-z]+:/i, '');
      registerCode(cleaned, t.id);
    }
    const leadCode = /^([A-Z]{2,6}-\d+)\b/.exec(t.title.trim());
    if (leadCode) {
      registerCode(leadCode[1], t.id);
    }
  }

  const sortedEvents = [...events].sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.n - b.n));
  const claims = new Map<number, InferredTaskClaim>();

  for (const ev of sortedEvents) {
    const parsed = parseEventDispatchClaim(ev, validMembers, options);
    if (!parsed) continue;
    const matchedIds = new Set<number>();
    for (const tid of parsed.taskIds) {
      if (byTaskId.has(tid)) matchedIds.add(tid);
      const todoHits = byRefCode.get(String(tid));
      if (todoHits) {
        for (const h of todoHits) matchedIds.add(h);
      }
    }
    for (const code of parsed.refCodes) {
      const hits = byRefCode.get(code.toUpperCase());
      if (hits) {
        for (const h of hits) matchedIds.add(h);
      }
    }
    for (const taskId of matchedIds) {
      claims.set(taskId, {
        assignee: parsed.assignee,
        eventN: ev.n,
        eventTs: ev.ts,
        pattern: parsed.pattern,
      });
    }
  }

  return claims;
}

/**
 * D25: Non-mutating read-time enrichment of tasks using inferred dispatch/note/ruling claims from events.
 * Fills `agent` for unassigned tasks (or replaces an excluded controller/deputy relay when a real worker claim exists).
 */
export function enrichTasksWithEventClaims(
  tasks: readonly Task[],
  events: readonly Pick<Event, 'n' | 'ts' | 'kind' | 'who' | 'to' | 'task' | 'text'>[],
  team: Pick<TeamState, 'orchestrator' | 'agents'>,
): Task[] {
  const memberNames = [
    ...(team.orchestrator ? [team.orchestrator.name] : []),
    ...team.agents.map((a) => a.name),
  ];
  if (memberNames.length === 0 || events.length === 0 || tasks.length === 0) {
    return [...tasks];
  }
  const excludeMembers = resolveControllerMemberNames(team);
  const inferred = inferTaskClaimsFromEvents(tasks, events, memberNames, { excludeMembers });
  if (inferred.size === 0) return [...tasks];

  return tasks.map((task) => {
    const claim = inferred.get(task.id);
    if (!claim) return task;
    if (!task.agent || excludeMembers.has(task.agent.toLowerCase())) {
      return { ...task, agent: claim.assignee };
    }
    return task;
  });
}
