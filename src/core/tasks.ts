import type {
  ApplyResult,
  EventKind,
  EventRecord,
  Priority,
  Step,
  Task,
  TaskError,
  TaskState,
  TeamState,
  VerifyMode,
} from '../types.js';

const ACTIVE_STEPS = new Set<Step>([
  'dispatched',
  'working',
  'delivered',
  'in_review',
  'reviewed',
  'accepted',
  'verify',
]);

const INFORMATIONAL_KINDS = new Set<EventKind>(['progress', 'note', 'ruling', 'you', 'chat']);

function stepBeforeBlocked(task: Task): Step | null {
  const previous = task.history.at(-2)?.step;
  return task.history.at(-1)?.step === 'blocked' && previous && ACTIVE_STEPS.has(previous) ? previous : null;
}

export function reviewerOf(task: Task): string | null {
  const step = task.step === 'blocked' ? stepBeforeBlocked(task) : task.step;
  if (step !== 'in_review') return null;
  for (let i = task.history.length - 1; i >= 0; i -= 1) {
    const entry = task.history[i];
    if (entry.step === 'in_review' && task.history[i - 1]?.step !== 'blocked') {
      return entry.by;
    }
  }
  return null;
}

const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function normalizeTaskDeps(deps: readonly number[] | undefined, nextId: number): number[] {
  if (!deps || deps.length === 0) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const depId of deps) {
    if (!Number.isSafeInteger(depId) || depId < 1 || depId >= nextId) {
      throw new TypeError(`Invalid task dependency id: ${String(depId)}`);
    }
    if (!seen.has(depId)) {
      seen.add(depId);
      out.push(depId);
    }
  }
  return out;
}

export function addTaskToState(
  state: TaskState,
  title: string,
  ts: number,
  options: {
    planItemId?: string | null;
    milestoneId?: string | null;
    priority?: Priority;
    acceptanceCriteria?: string | null;
    externalId?: string | null;
    dependsOn?: number[];
  } = {},
): TaskState {
  if (typeof title !== 'string' || !title.trim() || !Number.isFinite(ts)) {
    throw new TypeError('A task requires a non-empty title and a finite timestamp');
  }
  if (
    !Number.isSafeInteger(state.next) ||
    state.next < 1 ||
    state.next >= Number.MAX_SAFE_INTEGER ||
    state.tasks.some((task) => task.id >= state.next)
  ) {
    throw new TypeError('The next task id must be a fresh positive safe integer');
  }
  const dependsOn = normalizeTaskDeps(options.dependsOn, state.next);
  return {
    next: state.next + 1,
    tasks: [
      ...state.tasks,
      {
        id: state.next,
        title: title.trim(),
        agent: null,
        step: 'queued',
        since: ts,
        planItemId: options.planItemId ?? null,
        milestoneId: options.milestoneId ?? null,
        priority: options.priority ?? 'P1',
        acceptanceCriteria: options.acceptanceCriteria ?? null,
        externalId: options.externalId ?? null,
        dependsOn,
        worktreePath: null,
        worktreeBranch: null,
        history: [{ ts, step: 'queued', by: null }],
      },
    ],
  };
}

export function areTaskDepsSatisfied(state: TaskState, task: Task): boolean {
  const deps = task.dependsOn ?? [];
  if (deps.length === 0) return true;
  return deps.every((depId) => state.tasks.find((t) => t.id === depId)?.step === 'done');
}

export function readyQueuedTasks(state: TaskState): Task[] {
  return state.tasks
    .filter((task) => task.step === 'queued' && areTaskDepsSatisfied(state, task))
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.id - b.id);
}

export function validatePlanDag(
  items: ReadonlyArray<{ id: string; dependsOn?: string[] }>,
): { ok: true } | { ok: false; reason: 'unknown_dep' | 'cycle'; detail: string; path: string[] } {
  const idSet = new Set(items.map((item) => item.id));
  const depsMap = new Map<string, string[]>();
  for (const item of items) {
    const deps = item.dependsOn ?? [];
    for (const depId of deps) {
      if (!idSet.has(depId)) {
        return {
          ok: false,
          reason: 'unknown_dep',
          detail: `Plan item "${item.id}" depends on unknown item "${depId}"`,
          path: [item.id, depId],
        };
      }
    }
    depsMap.set(item.id, deps);
  }

  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (node: string): string[] | null => {
    color.set(node, 1);
    stack.push(node);
    for (const dep of depsMap.get(node) ?? []) {
      const state = color.get(dep) ?? 0;
      if (state === 1) {
        const startIdx = stack.indexOf(dep);
        return [...stack.slice(startIdx), dep];
      }
      if (state === 0) {
        const cycle = dfs(dep);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    color.set(node, 2);
    return null;
  };

  for (const item of items) {
    if ((color.get(item.id) ?? 0) === 0) {
      const cycle = dfs(item.id);
      if (cycle) {
        return {
          ok: false,
          reason: 'cycle',
          detail: `Dependency cycle detected: ${cycle.join(' -> ')}`,
          path: cycle,
        };
      }
    }
  }

  return { ok: true };
}

export function openTaskOf(state: TaskState, agent: string | null): Task | null {
  if (typeof agent !== 'string' || !agent) return null;
  return (
    state.tasks.find(
      (task) =>
        (ACTIVE_STEPS.has(task.step) || task.step === 'blocked') &&
        (task.agent === agent || reviewerOf(task) === agent),
    ) ?? null
  );
}

export function queuedTasks(state: TaskState): Task[] {
  return state.tasks.filter((task) => task.step === 'queued').sort((a, b) => a.id - b.id);
}

export function applyTaskEvent(
  state: TaskState,
  event: EventRecord,
  team: TeamState,
  verifyMode: VerifyMode = 'none',
): ApplyResult {
  const next: TaskState = { ...state, tasks: [...state.tasks] };
  const fail = (error: TaskError): ApplyResult => ({ state: next, error });

  const informational = INFORMATIONAL_KINDS.has(event.kind);
  const index = state.tasks.findIndex((task) => task.id === event.task);
  if (index < 0 && !(informational && event.task === null)) return fail('unknown_task');
  if (!Number.isFinite(event.ts) || (!informational && event.kind !== 'dispatch' && event.to !== null)) {
    return fail('bad_step');
  }
  if (informational) return { state: next, error: null };

  // Human verification decisions can be submitted by 'user'/'human' or orchestrator once a task is in 'verify'.
  if (event.kind === 'verify_pass' || event.kind === 'verify_reject') {
    const task = state.tasks[index];
    if (task.step !== 'verify') return fail('bad_step');
    const step: Step = event.kind === 'verify_pass' ? 'done' : 'working';
    next.tasks[index] = {
      ...task,
      step,
      since: event.ts,
      history: [...task.history, { ts: event.ts, step, by: event.who }],
    };
    return { state: next, error: null };
  }

  if (team.orchestrator === null) return fail('unknown_agent');
  const members = [team.orchestrator, ...team.agents];
  if (event.kind === 'dispatch' && !members.some((agent) => agent.name === event.to)) {
    return fail('unknown_agent');
  }
  if (!members.some((agent) => agent.name === event.who)) {
    return fail('unknown_agent');
  }

  const task = state.tasks[index];
  const isOrchestrator = event.who === team.orchestrator.name;
  const isAssignee = event.who === task.agent;
  let step: Step | null = null;

  switch (event.kind) {
    case 'dispatch':
      if (!isOrchestrator || event.to === team.orchestrator.name || task.step !== 'queued') {
        return fail('bad_step');
      }
      if (!areTaskDepsSatisfied(state, task)) return fail('deps_unmet');
      if (openTaskOf(state, event.to)) return fail('busy');
      step = 'dispatched';
      break;
    case 'start':
      if (!isAssignee) return fail('bad_step');
      if (task.step === 'working') return { state: next, error: null };
      if (task.step !== 'dispatched') return fail('bad_step');
      step = 'working';
      break;
    case 'deliver':
      if (!isAssignee || task.step !== 'working') return fail('bad_step');
      step = 'delivered';
      break;
    case 'review': {
      if (isAssignee || !team.agents.some((agent) => agent.name === event.who && agent.review === true)) {
        return fail('bad_step');
      }
      const verdict = /^(pass|fail)(?=$|[\s:：])/i.exec(event.text.trim())?.[1]?.toLowerCase();
      if (task.step === 'delivered') {
        if (verdict) return fail('bad_step');
        if (openTaskOf(state, event.who)) return fail('busy');
        step = 'in_review';
      } else if (task.step === 'in_review' && reviewerOf(task) === event.who && verdict) {
        step = verdict === 'pass' ? 'reviewed' : 'working';
      } else {
        return fail('bad_step');
      }
      break;
    }
    case 'accept':
      if (!isOrchestrator) return fail('bad_step');
      if (members.some((agent) => agent.review === true && agent.name !== task.agent) && task.step !== 'reviewed') {
        return fail('needs_review');
      }
      if (task.step !== 'delivered' && task.step !== 'reviewed') return fail('bad_step');
      step = verifyMode === 'human' ? 'verify' : 'accepted';
      break;
    case 'done':
      if (!isOrchestrator || (task.step !== 'accepted' && task.step !== 'verify')) {
        return fail('bad_step');
      }
      step = 'done';
      break;
    case 'blocked':
      if (!ACTIVE_STEPS.has(task.step) || (!isOrchestrator && !isAssignee && reviewerOf(task) !== event.who)) {
        return fail('bad_step');
      }
      step = 'blocked';
      break;
    case 'unblock':
      if (task.step !== 'blocked' || (!isOrchestrator && !isAssignee && reviewerOf(task) !== event.who)) {
        return fail('bad_step');
      }
      step = stepBeforeBlocked(task);
      if (!step) return fail('bad_step');
      break;
    default:
      return fail('bad_step');
  }

  next.tasks[index] = {
    ...task,
    agent: event.kind === 'dispatch' ? event.to : task.agent,
    step,
    since: event.ts,
    history: [...task.history, { ts: event.ts, step, by: event.who }],
  };
  return { state: next, error: null };
}
