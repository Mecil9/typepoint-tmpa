import type { PaneHealthRow, Step, Task } from '../../src/types.js';
export {
  derivePlanItemDisplayStatus,
  indexPlanItemTasks,
  linkedTasksForPlanItem,
  matchesFeatureStepFilter,
  matchesPlanStepFilter,
  shouldShowUncompiledHint,
  type DerivedFeatureStatus,
  type IndexedPlanItemTasks,
  type PlanStepFilter,
} from '../../src/core/planView.js';

export function extractTaskOwnerTag(title: string, members: readonly PaneHealthRow[]): string | null {
  if (!title || members.length === 0) return null;
  const byLower = new Map<string, string>();
  for (const m of members) {
    byLower.set(m.name.toLowerCase(), m.name);
  }
  const re = /\[([a-zA-Z0-9_\u4e00-\u9fa5-]+)\]|@([a-zA-Z0-9_\u4e00-\u9fa5-]+)/g;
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
