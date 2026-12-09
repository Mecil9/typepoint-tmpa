import type {
  Agent,
  Event,
  Milestone,
  NodePlanOverview,
  PaneHealthRow,
  PlanItem,
  Task,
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

export interface FocusTaskDisplay {
  worktree: string | null;
  owner: string | null;
  latestFile: string | null;
  latestLog: string | null;
  milestoneTitle: string | null;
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
): FocusTaskDisplay {
  if (!activeTask) {
    return { worktree: null, owner: null, latestFile: null, latestLog: null, milestoneTitle: null };
  }
  const owner = activeTask.agent?.trim() || null;
  const ownerPane = owner ? paneHealth.find((p) => p.name === owner) : undefined;
  const ownerAgent = owner ? teamAgents.find((a) => a.name === owner) : undefined;

  const worktree =
    activeTask.worktreeBranch?.trim() ||
    activeTask.worktreePath?.trim() ||
    ownerPane?.worktree?.trim() ||
    ownerAgent?.worktree?.trim() ||
    null;

  let latestTaskEvent: Event | null = null;
  let latestTaskFile: string | null = null;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.task !== activeTask.id) continue;
    if (!latestTaskEvent) latestTaskEvent = ev;
    if (!latestTaskFile && ev.file?.trim()) {
      latestTaskFile = ev.file.trim();
    }
    if (latestTaskEvent && latestTaskFile) break;
  }

  const latestFile =
    latestTaskFile || ownerPane?.deliverable?.trim() || ownerAgent?.deliverable?.trim() || null;
  const latestLog = latestTaskEvent?.text?.trim() || null;
  const milestoneTitle = activeTask.milestoneId
    ? milestones.find((m) => m.id === activeTask.milestoneId)?.title?.trim() || activeTask.milestoneId
    : null;

  return {
    worktree,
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
    .replace(/^codex\s+/i, '')
    .replace(/^pi\s*[·•-]\s*/i, '')
    .replace(/\s+(high|medium|low|flash)$/i, '')
    .trim() || trimmed;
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
        if (p.status === 'working') return 0;
        if (p.status === 'blocked' || p.quietLevel === 'bad') return 1;
        if (p.quietLevel === 'warn') return 2;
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
