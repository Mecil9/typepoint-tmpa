import type {
  Agent,
  AgentStatus,
  ChatMessage,
  Event,
  FeatureMatrix,
  FreshnessReport,
  FreshnessSource,
  MatrixCell,
  PaneHealthRow,
  PaneSnapshot,
  PipelineCounts,
  Plan,
  Priority,
  ProjectState,
  ReplaySnapshot,
  Step,
  Task,
  TeamState,
  TokenUsageBucket,
  TokenUsageReport,
  VerifyItem,
} from '../types.js';

export const QUIET_WARN_MINUTES = 45;
export const QUIET_BAD_MINUTES = 90;
export const FRESHNESS_LIMIT_SEC = 120;
const PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3'];

export function teamMembersList(team: TeamState): Agent[] {
  return team.orchestrator === null ? [] : [team.orchestrator, ...team.agents];
}

export function derivePipeline(
  tasks: readonly Task[],
  verifyQueue: readonly VerifyItem[] = [],
): PipelineCounts {
  const counts: PipelineCounts = {
    you: verifyQueue.filter((v) => v.status === 'pending').length,
    queued: 0,
    dispatched: 0,
    working: 0,
    delivered: 0,
    inReview: 0,
    reviewed: 0,
    accepted: 0,
    verify: 0,
    blocked: 0,
    done: 0,
    total: tasks.length,
  };

  for (const task of tasks) {
    switch (task.step) {
      case 'queued':
        counts.queued += 1;
        break;
      case 'dispatched':
        counts.dispatched += 1;
        break;
      case 'working':
        counts.working += 1;
        break;
      case 'delivered':
        counts.delivered += 1;
        break;
      case 'in_review':
        counts.inReview += 1;
        break;
      case 'reviewed':
        counts.reviewed += 1;
        break;
      case 'accepted':
        counts.accepted += 1;
        break;
      case 'verify':
        counts.verify += 1;
        break;
      case 'blocked':
        counts.blocked += 1;
        break;
      case 'done':
        counts.done += 1;
        break;
    }
  }
  return counts;
}

function activeReviewerName(task: Task): string | null {
  const last = task.history.at(-1);
  if (task.step === 'in_review' && last) return last.by;
  if (task.step === 'blocked' && task.history.at(-2)?.step === 'in_review') {
    return task.history.at(-2)?.by ?? null;
  }
  return null;
}

export function derivePaneHealth(
  team: TeamState,
  tasks: readonly Task[],
  events: readonly Event[],
  snapshots: readonly PaneSnapshot[],
  nowSec: number,
): PaneHealthRow[] {
  const members = teamMembersList(team);
  const snapMap = new Map(snapshots.map((s) => [s.name, s]));

  return members.map((member) => {
    const snap = snapMap.get(member.name);
    const ownEvents = events.filter((e) => e.who === member.name);
    const lastEvent = ownEvents.at(-1);
    const lastDeliver = ownEvents.filter((e) => e.kind === 'deliver').at(-1);

    const activeTask =
      tasks.find((t) => t.step === 'in_review' && activeReviewerName(t) === member.name) ??
      tasks.find((t) => (t.step === 'working' || t.step === 'dispatched') && t.agent === member.name) ??
      tasks.find((t) => t.step === 'blocked' && (activeReviewerName(t) ?? t.agent) === member.name) ??
      null;

    const status: AgentStatus =
      snap?.status === 'blocked' || activeTask?.step === 'blocked'
        ? 'blocked'
        : snap?.status === 'working' || activeTask !== null
        ? 'working'
        : snap?.status === 'unknown'
        ? 'unknown'
        : 'idle';
    const lastTs =
      activeTask !== null
        ? Math.max(lastEvent?.ts ?? 0, activeTask.since)
        : lastEvent?.ts ?? snap?.since ?? null;
    const quietMinutes = lastTs !== null ? Math.max(0, Math.round((nowSec - lastTs) / 60)) : null;

    let quietLevel: 'ok' | 'warn' | 'bad' = 'ok';
    if (activeTask && quietMinutes !== null) {
      if (quietMinutes >= QUIET_BAD_MINUTES) quietLevel = 'bad';
      else if (quietMinutes >= QUIET_WARN_MINUTES) quietLevel = 'warn';
    }
    if (snap?.interrupted || status === 'blocked') {
      quietLevel = 'bad';
    }

    const activeWorktree = activeTask ? activeTask.worktreeBranch ?? member.worktree ?? null : null;

    return {
      name: member.name,
      role: member.role,
      kind: member.kind,
      runtime: member.runtime,
      model: member.model,
      paneId: snap?.paneId ?? member.pane,
      status,
      quietMinutes,
      quietLevel,
      interrupted: snap?.interrupted ?? null,
      currentTaskId: activeTask?.id ?? null,
      currentTaskTitle: activeTask?.title ?? null,
      lastDeliveredAt: lastDeliver?.ts ?? null,
      lastEventAt: lastEvent?.ts ?? null,
      ...(member.groupName !== undefined ? { groupName: member.groupName } : {}),
      ...(member.groupColor !== undefined ? { groupColor: member.groupColor } : {}),
      ...(member.deliverable !== undefined ? { deliverable: member.deliverable } : {}),
      ...(activeWorktree !== null || member.worktree !== undefined ? { worktree: activeWorktree } : {}),
    };
  });
}

export function deriveFreshness(
  sources: readonly FreshnessSource[],
  nowSec: number,
  limitSec = FRESHNESS_LIMIT_SEC,
): FreshnessReport {
  if (sources.length === 0) {
    return { oldestAt: null, ageSec: null, stale: false, brokenSources: [], sources: [] };
  }
  const evaluated = sources.map((src) => {
    const ageSec = src.updatedAt === null ? null : Math.max(0, Math.round(nowSec - src.updatedAt));
    const stale = ageSec === null || ageSec > limitSec;
    return { ...src, ageSec, stale };
  });

  const brokenSources = evaluated.filter((s) => s.stale).map((s) => s.label);
  const ages = evaluated.map((s) => (s.ageSec === null ? Number.POSITIVE_INFINITY : s.ageSec));
  const maxAge = Math.max(...ages);
  const validDates = evaluated.map((s) => s.updatedAt).filter((v): v is number => v !== null);
  const oldestAt = validDates.length === evaluated.length ? Math.min(...validDates) : null;

  return {
    oldestAt,
    ageSec: Number.isFinite(maxAge) ? maxAge : null,
    stale: brokenSources.length > 0,
    brokenSources,
    sources: evaluated,
  };
}

export function deriveFeatureMatrix(plan: Plan, tasks: readonly Task[]): FeatureMatrix {
  const milestones = [
    ...plan.milestones.map((m) => ({ id: m.id, title: m.title, due: m.due })),
    { id: '_unassigned', title: 'Backlog / Unassigned', due: null },
  ];
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const cellMap = new Map<string, MatrixCell>();

  for (const m of milestones) {
    for (const p of PRIORITIES) {
      cellMap.set(`${m.id}::${p}`, {
        milestoneId: m.id,
        priority: p,
        total: 0,
        done: 0,
        inProgress: 0,
        open: 0,
      });
    }
  }

  for (const item of plan.items) {
    const mId = item.milestone && plan.milestones.some((m) => m.id === item.milestone) ? item.milestone : '_unassigned';
    const key = `${mId}::${item.priority}`;
    const cell = cellMap.get(key);
    if (!cell) continue;
    cell.total += 1;

    const devTask =
      (item.taskId !== null ? taskById.get(item.taskId) : undefined) ??
      tasks.find((t) => t.planItemId === item.id || t.externalId === `plan:${item.id}:dev`);
    const designTask = tasks.find((t) => t.externalId === `plan:${item.id}:design`);
    const hasLinkedTask = Boolean(devTask || designTask);
    if (item.status === 'done' || devTask?.step === 'done') {
      cell.done += 1;
    } else if (
      (devTask && devTask.step !== 'queued') ||
      (designTask && designTask.step !== 'queued') ||
      (!hasLinkedTask && item.status === 'in_progress')
    ) {
      cell.inProgress += 1;
    } else {
      cell.open += 1;
    }
  }

  const hasUnassigned = plan.items.some(
    (item) => !item.milestone || !plan.milestones.some((m) => m.id === item.milestone),
  );
  const visibleMilestones = hasUnassigned
    ? milestones
    : milestones.filter((m) => m.id !== '_unassigned');
  const visibleSet = new Set(visibleMilestones.map((m) => m.id));

  return {
    milestones: visibleMilestones,
    priorities: PRIORITIES,
    cells: [...cellMap.values()].filter((c) => visibleSet.has(c.milestoneId)),
  };
}

export function snapshotAt(
  state: ProjectState,
  events: readonly Event[],
  targetTs: number,
): ReplaySnapshot {
  const filteredTasks: Task[] = [];
  for (const task of state.tasks.tasks) {
    const historyUpTo = task.history.filter((h) => h.ts <= targetTs);
    if (historyUpTo.length === 0) continue;
    const last = historyUpTo.at(-1)!;
    // Determine agent assigned up to targetTs
    const dispatchEvent = events
      .filter((e) => e.task === task.id && e.kind === 'dispatch' && e.ts <= targetTs)
      .at(-1);
    filteredTasks.push({
      ...task,
      step: last.step as Step,
      since: last.ts,
      agent: dispatchEvent?.to ?? (last.step === 'queued' ? null : task.agent),
      history: historyUpTo,
    });
  }

  const verifyAt = state.verifyQueue.filter(
    (v) => v.createdAt <= targetTs && (v.resolvedAt === null || v.resolvedAt > targetTs),
  );

  const paneStatuses: Record<string, AgentStatus> = {};
  for (const member of teamMembersList(state.team)) {
    const active = filteredTasks.find(
      (t) =>
        t.step !== 'done' &&
        t.step !== 'queued' &&
        (t.agent === member.name || activeReviewerName(t) === member.name),
    );
    if (active) {
      paneStatuses[member.name] = active.step === 'blocked' ? 'blocked' : 'working';
    } else {
      paneStatuses[member.name] = 'idle';
    }
  }

  const orchestratorName = state.team.orchestrator?.name ?? 'lead';
  const windowStart = targetTs - 1800; // 30m recent active edges
  const activeEdges: ReplaySnapshot['activeEdges'] = [];
  for (const e of events) {
    if (e.ts > targetTs || e.ts < windowStart) continue;
    if (e.kind === 'dispatch' && e.to) {
      activeEdges.push({ from: e.who, to: e.to, kind: e.kind, taskId: e.task, ts: e.ts });
    } else if (e.kind === 'deliver' || e.kind === 'review' || e.kind === 'blocked') {
      activeEdges.push({ from: e.who, to: orchestratorName, kind: e.kind, taskId: e.task, ts: e.ts });
    }
  }

  return {
    ts: targetTs,
    tasks: filteredTasks,
    pipeline: derivePipeline(filteredTasks, verifyAt),
    paneStatuses,
    activeEdges: activeEdges.slice(-24),
  };
}

function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount += 1;
    else otherCount += 1;
  }
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

export function deriveLiveTokenUsage(
  stored: TokenUsageReport | null | undefined,
  team: TeamState,
  events: readonly Event[] = [],
  chat: readonly ChatMessage[] = [],
): TokenUsageReport | null {
  if (
    stored &&
    stored.total.input + stored.total.cacheRead + stored.total.cacheWrite + stored.total.output > 0
  ) {
    return stored;
  }

  const members = teamMembersList(team);
  if (members.length === 0) return null;

  const byAgent: TokenUsageBucket[] = [];
  const byToolMap = new Map<string, TokenUsageBucket>();

  let totalSessions = 0;
  let totalInferred = 0;
  let totalInput = 0;
  let totalOutput = 0;

  for (const member of members) {
    const ownEvents = events.filter((e) => e.who === member.name);
    const ownChat = chat.filter((c) => c.who === member.name);
    const tracked = member.estimatedTokens ?? 0;
    const activityFallback =
      tracked > 0
        ? 0
        : ownEvents.reduce((acc, e) => acc + estimateTextTokens(e.text), 0) +
          ownChat.reduce((acc, c) => acc + estimateTextTokens(c.text), 0);
    const estTotal = tracked > 0 ? tracked : activityFallback;
    if (estTotal <= 0) continue;

    const input = Math.round(estTotal * 0.72);
    const output = Math.max(0, estTotal - input);
    const sessions = Math.max(1, ownEvents.length + (tracked > 0 ? 1 : 0));

    byAgent.push({
      name: member.name,
      sessions,
      inferred: estTotal,
      input,
      cacheRead: 0,
      cacheWrite: 0,
      output,
    });

    const toolKey = member.kind;
    const curTool = byToolMap.get(toolKey) ?? {
      name: toolKey,
      sessions: 0,
      inferred: 0,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
    };
    curTool.sessions += sessions;
    curTool.inferred = (curTool.inferred ?? 0) + estTotal;
    curTool.input += input;
    curTool.output += output;
    byToolMap.set(toolKey, curTool);

    totalSessions += sessions;
    totalInferred += estTotal;
    totalInput += input;
    totalOutput += output;
  }

  if (totalInput + totalOutput === 0) {
    return null;
  }

  byAgent.sort((a, b) => b.input + b.output - (a.input + a.output));
  const byTool = Array.from(byToolMap.values()).sort(
    (a, b) => b.input + b.output - (a.input + a.output),
  );

  return {
    generatedAt: Math.round(Date.now() / 1000),
    total: {
      name: 'total',
      sessions: totalSessions,
      inferred: totalInferred,
      input: totalInput,
      cacheRead: 0,
      cacheWrite: 0,
      output: totalOutput,
    },
    byTool,
    byAgent,
  };
}
