import { sumTokenBucketBigInt } from './reportMetrics.js';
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

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function eventMentionsMemberRelay(text: string, memberName: string): boolean {
  if (!text || !memberName) return false;
  const escaped = escapeRegexLiteral(memberName);
  // Matches structured relay prefixes like "deepseek→deputy:", "core-web -> lead:", or "（core-web）："
  const relayRe = new RegExp(
    `(?:^|[\\s：:（(])(?:${escaped})(?:\\s*(?:→|->)|[）)]\\s*[：:])`,
    'i',
  );
  return relayRe.test(text);
}

function cleanDispatchEventSummary(text: string): string {
  const cleaned = text
    .replace(/^\[(?:通知|裁定|dispatch|note|ruling)\]\s*/i, '')
    .replace(/^(?:通知|裁定)\s+[^\s：:]+[：:]\s*/, '')
    .replace(/^【[^】]+】\s*/, '')
    .replace(/^[a-zA-Z0-9_\u4e00-\u9fff-]+\s*(?:→|->)\s*[a-zA-Z0-9_\u4e00-\u9fff-]+[：:]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= 72) return cleaned;
  return `${cleaned.slice(0, 71)}…`;
}

function extractTaskCodeFromTask(task: Task): string | null {
  if (task.externalId) {
    const cleaned = task.externalId.replace(/^[a-z]+:/i, '').trim();
    if (/^[A-Z]{2,6}-\d+$/i.test(cleaned)) return cleaned.toUpperCase();
  }
  if (task.planItemId) {
    const cleaned = task.planItemId.replace(/^[a-z]+:/i, '').trim();
    if (/^[A-Z]{2,6}-\d+$/i.test(cleaned)) return cleaned.toUpperCase();
  }
  const lead = /^([A-Z]{2,6}-\d+)\b/.exec(task.title.trim());
  return lead ? lead[1].toUpperCase() : null;
}

function eventMentionsTask(ev: Event, task: Task): boolean {
  if (ev.task === task.id) return true;
  if (ev.text.includes(`#${task.id}`)) return true;
  const code = extractTaskCodeFromTask(task);
  if (code) {
    const re = new RegExp(`(?<![A-Z0-9_-])${escapeRegexLiteral(code)}(?![A-Z0-9_-])`, 'i');
    if (re.test(ev.text)) return true;
  }
  return false;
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

  // Build quick lookup of non-done tasks by ID and uppercase feature code for live dispatch sync.
  const openTasksById = new Map<number, Task>();
  const openTasksByCode = new Map<string, Task>();
  for (const t of tasks) {
    if (t.step === 'done') continue;
    openTasksById.set(t.id, t);
    const code = extractTaskCodeFromTask(t);
    if (code && !openTasksByCode.has(code)) {
      openTasksByCode.set(code, t);
    }
  }

  return members.map((member) => {
    const snap = snapMap.get(member.name);
    const ownEvents = events.filter((e) => e.who === member.name);
    const activityEvents = events.filter(
      (e) => e.who === member.name || e.to === member.name || eventMentionsMemberRelay(e.text, member.name),
    );
    const directedEvents = events.filter((e) => e.to === member.name);
    const memberWorkEvents = events.filter(
      (e) =>
        e.to === member.name ||
        (e.who === member.name && e.kind !== 'dispatch' && (!e.to || e.to === member.name)) ||
        eventMentionsMemberRelay(e.text, member.name),
    );
    const lastOwnEvent = ownEvents.at(-1);
    const lastActivityEvent = activityEvents.at(-1);
    const lastDirectedEvent = directedEvents.at(-1);
    const lastMemberWorkEvent = memberWorkEvents.at(-1);
    const lastDeliver = ownEvents.filter((e) => e.kind === 'deliver').at(-1);

    const dbActiveTask =
      tasks.find((t) => t.step === 'in_review' && activeReviewerName(t) === member.name) ??
      tasks.find((t) => (t.step === 'working' || t.step === 'dispatched') && t.agent === member.name) ??
      tasks.find((t) => t.step === 'blocked' && (activeReviewerName(t) ?? t.agent) === member.name) ??
      null;

    // Sync current task from newer dispatch/activity events directed to or reported by this member
    // (never assigning a controller's outgoing dispatch event back onto the controller).
    let activeTask: Task | null = dbActiveTask;
    let liveActivityTitle: string | null = null;
    let dbTaskSuperseded = false;

    const latestRelevantEvent = lastDirectedEvent ?? lastMemberWorkEvent ?? null;
    if (latestRelevantEvent) {
      const newerThanDbTask = !dbActiveTask || latestRelevantEvent.ts > dbActiveTask.since + 60;
      if (newerThanDbTask) {
        // 1. Check if the newer event references a known open task in `tasks`
        let matchedNewTask: Task | null = null;
        if (latestRelevantEvent.task != null && openTasksById.has(latestRelevantEvent.task)) {
          matchedNewTask = openTasksById.get(latestRelevantEvent.task)!;
        } else {
          const hashMatches = latestRelevantEvent.text.matchAll(/#(\d{1,6})\b/g);
          for (const hm of hashMatches) {
            const tid = Number(hm[1]);
            if (openTasksById.has(tid)) {
              matchedNewTask = openTasksById.get(tid)!;
              break;
            }
          }
          if (!matchedNewTask) {
            const codeMatches = latestRelevantEvent.text.matchAll(/\b([A-Z]{2,6}-\d+)\b/g);
            for (const cm of codeMatches) {
              const found = openTasksByCode.get(cm[1].toUpperCase());
              if (found) {
                matchedNewTask = found;
                break;
              }
            }
          }
        }

        if (matchedNewTask && (!dbActiveTask || matchedNewTask.id !== dbActiveTask.id)) {
          // Only attach a matched task if it's actively in progress OR the runtime session is actively working.
          // Queued / prerequisite-waiting tasks on an idle (done) session must NOT mark the panel active or quiet!
          const isMatchedTaskActiveStep =
            matchedNewTask.step === 'working' ||
            matchedNewTask.step === 'in_review' ||
            matchedNewTask.step === 'dispatched' ||
            matchedNewTask.step === 'blocked';
          if (isMatchedTaskActiveStep || snap?.status === 'working') {
            activeTask = matchedNewTask;
            dbTaskSuperseded = true;
          } else if (dbActiveTask) {
            // Old DB task was superseded by a queued/deferred notice while session is idle
            activeTask = null;
            dbTaskSuperseded = true;
          }
        } else if (dbActiveTask && !eventMentionsTask(latestRelevantEvent, dbActiveTask)) {
          // Newer dispatch/activity is clearly about different work than the old imported dbActiveTask.
          dbTaskSuperseded = true;
          activeTask = null;
          if (snap?.status === 'working') {
            liveActivityTitle = cleanDispatchEventSummary(latestRelevantEvent.text) || null;
          }
        } else if (!dbActiveTask && snap?.status === 'working' && nowSec - latestRelevantEvent.ts <= 6 * 3600) {
          liveActivityTitle = cleanDispatchEventSummary(latestRelevantEvent.text) || null;
        }
      }
    }

    const isActivelyWorkingTask =
      activeTask !== null &&
      (activeTask.step === 'working' || activeTask.step === 'in_review' || activeTask.step === 'dispatched');
    const status: AgentStatus =
      snap?.status === 'blocked' || activeTask?.step === 'blocked'
        ? 'blocked'
        : snap?.status === 'working' || (isActivelyWorkingTask && !(dbTaskSuperseded && snap?.status === 'idle'))
        ? 'working'
        : snap?.status === 'unknown'
        ? 'unknown'
        : 'idle';

    // Real activity timestamp: max of runtime session activity (e.g. Orca updatedAt), own/directed/relay events, and activeTask.since.
    const activityCandidates: number[] = [];
    if (typeof snap?.lastActivityAt === 'number' && Number.isFinite(snap.lastActivityAt) && snap.lastActivityAt > 0) {
      activityCandidates.push(snap.lastActivityAt);
    }
    if (lastOwnEvent) activityCandidates.push(lastOwnEvent.ts);
    if (lastActivityEvent) activityCandidates.push(lastActivityEvent.ts);
    if (isActivelyWorkingTask && activeTask) activityCandidates.push(activeTask.since);

    const lastTs =
      activityCandidates.length > 0
        ? Math.max(...activityCandidates)
        : snap?.since ?? null;
    const quietMinutes = lastTs !== null ? Math.max(0, Math.round((nowSec - lastTs) / 60)) : null;

    // Only actively working sessions trigger quiet-no-report warnings; idle/done or queued-waiting panels never do.
    let quietLevel: 'ok' | 'warn' | 'bad' = 'ok';
    if (status === 'working' && quietMinutes !== null) {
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
      currentTaskTitle: activeTask?.title ?? liveActivityTitle,
      lastDeliveredAt: lastDeliver?.ts ?? null,
      lastEventAt: lastActivityEvent?.ts ?? lastOwnEvent?.ts ?? snap?.lastActivityAt ?? null,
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
  if (stored && sumTokenBucketBigInt(stored.total) > 0n) {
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
    // D12: Only include explicitly reported token totals (stored token_usage or member.estimatedTokens).
    // Never fabricate token counts by estimating character lengths from event/chat logs.
    const tracked = member.estimatedTokens ?? 0;
    if (tracked <= 0) continue;

    const ownEvents = events.filter((e) => e.who === member.name);
    const estTotal = tracked;
    const input = Math.round(estTotal * 0.72);
    const output = Math.max(0, estTotal - input);
    const sessions = Math.max(1, ownEvents.length + 1);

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
