import type { PaneHealthRow, PlanItem, Step, Task } from '../../src/types.js';

export function extractTaskOwnerTag(title: string, members: readonly PaneHealthRow[]): string | null {
  if (!title || members.length === 0) return null;
  const byLower = new Map<string, string>();
  for (const m of members) {
    byLower.set(m.name.toLowerCase(), m.name);
  }
  const re = /\[([a-zA-Z0-9_-]+)\]|@([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(title)) !== null) {
    const candidate = (match[1] ?? match[2] ?? '').toLowerCase();
    const hit = byLower.get(candidate);
    if (hit) return hit;
  }
  return null;
}

export function resolveTaskOwner(
  task: Task,
  members: readonly PaneHealthRow[],
): { name: string | null; role: 'reviewer' | 'assignee' | 'planned' | null } {
  if (task.step === 'in_review') {
    const lastActor = task.history.at(-1)?.by ?? null;
    if (lastActor) return { name: lastActor, role: 'reviewer' };
  }
  if (task.agent) {
    return { name: task.agent, role: 'assignee' };
  }
  const tag = extractTaskOwnerTag(task.title, members);
  return tag ? { name: tag, role: 'planned' } : { name: null, role: null };
}

export function linkedTasksForPlanItem(item: PlanItem, tasks: readonly Task[]): Task[] {
  const designExt = `plan:${item.id}:design`;
  const devExt = `plan:${item.id}:dev`;
  const matched = tasks.filter(
    (t) =>
      t.id === item.taskId ||
      t.planItemId === item.id ||
      t.externalId === designExt ||
      t.externalId === devExt,
  );
  const rank = (t: Task): number =>
    t.externalId === designExt ? 0 : t.externalId === devExt || t.planItemId === item.id || t.id === item.taskId ? 1 : 2;
  return matched.sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}

export type DerivedFeatureStatus =
  | 'done'
  | 'blocked'
  | 'verify'
  | 'in_review'
  | 'working'
  | 'queued'
  | 'uncompiled';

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
  if (linkedTasks.some((t) => t.step === 'delivered' || t.step === 'in_review' || t.step === 'reviewed' || t.step === 'accepted')) {
    return { status: 'in_review', doneCount, totalCount };
  }
  if (linkedTasks.some((t) => t.step === 'working' || t.step === 'dispatched')) {
    return { status: 'working', doneCount, totalCount };
  }
  return { status: 'queued', doneCount, totalCount };
}

export function taskPhaseLabel(task: Task, lang: 'en' | 'zh'): string | null {
  if (task.externalId?.endsWith(':design')) return lang === 'zh' ? '设计' : 'Design';
  if (task.externalId?.endsWith(':dev')) return lang === 'zh' ? '开发' : 'Dev';
  if (task.externalId?.startsWith('milestone:') && task.externalId.endsWith(':test')) {
    return lang === 'zh' ? '里程碑测试' : 'M-Test';
  }
  return null;
}

export function stepDotTone(step: Step): 'done' | 'working' | 'review' | 'verify' | 'blocked' | 'queued' {
  if (step === 'done') return 'done';
  if (step === 'blocked') return 'blocked';
  if (step === 'verify') return 'verify';
  if (step === 'delivered' || step === 'in_review' || step === 'reviewed' || step === 'accepted') return 'review';
  if (step === 'working' || step === 'dispatched') return 'working';
  return 'queued';
}
