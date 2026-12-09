import type { PlanItem, Step, Task } from '../types.js';

export type DerivedFeatureStatus =
  | 'done'
  | 'blocked'
  | 'verify'
  | 'in_review'
  | 'working'
  | 'queued'
  | 'uncompiled';

export type PlanStepFilter = 'all' | 'working' | 'review' | 'verify' | 'queued' | 'blocked' | 'done';

export interface IndexedPlanItemTasks {
  byItemId: Map<string, Task[]>;
  claimedTaskIds: Set<number>;
}

function taskLinkRank(item: PlanItem, task: Task): number {
  const designExt = `plan:${item.id}:design`;
  const devExt = `plan:${item.id}:dev`;
  if (task.externalId === designExt) return 0;
  if (
    task.externalId === devExt ||
    task.planItemId === item.id ||
    (item.externalId != null && task.planItemId === item.externalId) ||
    task.id === item.taskId
  ) {
    return 1;
  }
  return 2;
}

/**
 * Return all tasks linked to a PlanItem via task.planItemId (matching item.id or item.externalId),
 * item.taskId, or compiler externalId patterns.
 */
export function linkedTasksForPlanItem(item: PlanItem, tasks: readonly Task[]): Task[] {
  const designExt = `plan:${item.id}:design`;
  const devExt = `plan:${item.id}:dev`;
  const matched = tasks.filter(
    (t) =>
      t.id === item.taskId ||
      t.planItemId === item.id ||
      (item.externalId != null && t.planItemId === item.externalId) ||
      t.externalId === designExt ||
      t.externalId === devExt,
  );
  return matched.sort((a, b) => taskLinkRank(item, a) - taskLinkRank(item, b) || a.id - b.id);
}

/**
 * Pre-index all task -> planItem links in O(P + T) so every task with `planItemId`
 * attaches directly under its feature and never leaks into standalone/unlinked buckets.
 */
export function indexPlanItemTasks(
  items: readonly PlanItem[],
  tasks: readonly Task[],
): IndexedPlanItemTasks {
  const byItemId = new Map<string, Task[]>();
  const itemByKey = new Map<string, PlanItem>();
  const itemByTaskId = new Map<number, PlanItem>();
  const itemByExtTask = new Map<string, PlanItem>();

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    byItemId.set(it.id, []);
    itemByKey.set(it.id, it);
    if (it.externalId && !itemByKey.has(it.externalId)) {
      itemByKey.set(it.externalId, it);
    }
    if (it.taskId != null && !itemByTaskId.has(it.taskId)) {
      itemByTaskId.set(it.taskId, it);
    }
    itemByExtTask.set(`plan:${it.id}:design`, it);
    itemByExtTask.set(`plan:${it.id}:dev`, it);
  }

  const claimedTaskIds = new Set<number>();
  const seenPairs = new Set<string>();

  const attach = (item: PlanItem, task: Task): void => {
    const pairKey = `${item.id}:${task.id}`;
    if (seenPairs.has(pairKey)) return;
    seenPairs.add(pairKey);
    byItemId.get(item.id)!.push(task);
    claimedTaskIds.add(task.id);
  };

  for (let i = 0; i < tasks.length; i += 1) {
    const t = tasks[i];
    if (t.planItemId) {
      const hit = itemByKey.get(t.planItemId);
      if (hit) attach(hit, t);
    }
    const byTid = itemByTaskId.get(t.id);
    if (byTid) attach(byTid, t);
    if (t.externalId) {
      const byExt = itemByExtTask.get(t.externalId);
      if (byExt) attach(byExt, t);
    }
  }

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    const list = byItemId.get(it.id)!;
    if (list.length > 1) {
      list.sort((a, b) => taskLinkRank(it, a) - taskLinkRank(it, b) || a.id - b.id);
    }
  }

  return { byItemId, claimedTaskIds };
}

export function derivePlanItemDisplayStatus(
  item: PlanItem,
  linkedTasks: readonly Task[],
): { status: DerivedFeatureStatus; doneCount: number; totalCount: number } {
  if (linkedTasks.length === 0) {
    return {
      status: item.status === 'done' ? 'done' : item.status === 'in_progress' ? 'working' : 'uncompiled',
      doneCount: item.status === 'done' ? 1 : 0,
      totalCount: 0,
    };
  }

  const doneCount = linkedTasks.filter((t) => t.step === 'done').length;
  const totalCount = linkedTasks.length;

  if (item.status === 'done' || doneCount === totalCount) {
    return { status: 'done', doneCount, totalCount };
  }
  if (linkedTasks.some((t) => t.step === 'blocked')) {
    return { status: 'blocked', doneCount, totalCount };
  }
  if (linkedTasks.some((t) => t.step === 'verify')) {
    return { status: 'verify', doneCount, totalCount };
  }
  if (
    linkedTasks.some(
      (t) => t.step === 'delivered' || t.step === 'in_review' || t.step === 'reviewed' || t.step === 'accepted',
    )
  ) {
    return { status: 'in_review', doneCount, totalCount };
  }
  if (linkedTasks.some((t) => t.step === 'working' || t.step === 'dispatched')) {
    return { status: 'working', doneCount, totalCount };
  }
  return { status: 'queued', doneCount, totalCount };
}

/**
 * Completed features must NEVER show the "not compiled yet — run tmpa_plan_compile" warning.
 */
export function shouldShowUncompiledHint(
  item: PlanItem,
  linkedTasks: readonly Task[],
  derivedStatus: DerivedFeatureStatus,
): boolean {
  if (item.status === 'done' || derivedStatus === 'done') return false;
  if (linkedTasks.length > 0) return false;
  return derivedStatus === 'uncompiled';
}

export function matchesPlanStepFilter(step: Step, filter: PlanStepFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'working') return step === 'working' || step === 'dispatched';
  if (filter === 'review') return step === 'delivered' || step === 'in_review' || step === 'reviewed' || step === 'accepted';
  return step === filter;
}

export function matchesFeatureStepFilter(
  linkedTasks: readonly Task[],
  filteredTasks: readonly Task[],
  derivedStatus: DerivedFeatureStatus,
  stepFilter: PlanStepFilter,
): boolean {
  if (stepFilter === 'all') return true;
  if (filteredTasks.length > 0) return true;
  if (linkedTasks.length === 0) {
    if (stepFilter === 'done') return derivedStatus === 'done';
    if (stepFilter === 'queued') return derivedStatus === 'uncompiled';
    if (stepFilter === 'working') return derivedStatus === 'working';
  }
  return false;
}
