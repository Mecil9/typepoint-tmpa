import { useState } from 'preact/hooks';
import type {
  Agent,
  Event,
  FieldTestCard,
  FreshnessReport,
  IssueRecord,
  Language,
  Milestone,
  NodePlanOverview,
  PaneHealthRow,
  PipelineCounts,
  PlanItem,
  PrototypeReview,
  ReplaySnapshot,
  Task,
  TokenUsageReport,
  VerifyItem,
} from '../../src/types.js';
import {
  buildSortedSeatRows,
  computeMilestoneProgress,
  countLiveWorkingSessions,
  deriveFocusTaskDisplay,
  formatEventTimeShort,
  formatQuietNoReportLabel,
  isAgentErrored,
  isAgentQuietNoReport,
  partitionTasksByAssignee,
  rankFocusTasks,
  resolveAgentCardTone,
  resolveConcurrencyTone,
  resolveTaskStepTone,
  type LiveGitWorktree,
} from '../../src/core/homeMetrics.js';
import { formatLargeTokenCount } from '../../src/core/reportMetrics.js';
import { buildAgentColorMap, isDeputyAgent, isOrchestratorAgent } from '../lib/agentColors.js';
import { uiAgentStatus, uiEventKind, uiPlanStatus, uiStep, uiT } from '../lib/i18n.js';
import { extractTaskOwnerTag } from '../lib/taskLinkage.js';
import type { ActiveTab } from './TopBar.js';

export type HubSubView = 'halo' | 'roster';

interface MissionViewProps {
  subView: HubSubView;
  onChangeSubView: (next: HubSubView) => void;
  railsCollapsed: boolean;
  onToggleRails: () => void;
  pipeline: PipelineCounts;
  nodePlan?: NodePlanOverview | null;
  planItems?: PlanItem[];
  currentMilestoneId?: string | null;
  tasks: Task[];
  milestones: Milestone[];
  paneHealth: PaneHealthRow[];
  verifyQueue: VerifyItem[];
  fieldTestCards?: FieldTestCard[];
  prototypeReviews?: PrototypeReview[];
  events: Event[];
  totalEvents?: number;
  latestEventN?: number;
  issues?: IssueRecord[];
  tokenUsage?: TokenUsageReport | null;
  freshness?: FreshnessReport;
  teamAgents?: Agent[];
  maxConcurrentWorkers?: number;
  replay: ReplaySnapshot | null;
  playing?: boolean;
  replayTs?: number | null;
  onTogglePlay?: () => void;
  onResetLive?: () => void;
  onOpenConsole?: () => void;
  onStartGrill?: () => void;
  onJumpTab?: (tab: ActiveTab) => void;
  lang: Language;
  selectedAgent: string | null;
  onSelectAgent: (name: string | null) => void;
  focusedTaskId?: number | null;
  onFocusTaskId?: (taskId: number | null) => void;
  gitWorktrees?: LiveGitWorktree[];
  onOpenTaskDossier: (task: Task) => void;
  onOpenAgentDossier: (agent: PaneHealthRow) => void;
  onOpenVerifyDossier?: (item: VerifyItem) => void;
  onOpenFieldTestDossier?: (card: FieldTestCard) => void;
  onOpenPrototypeReview?: (review: PrototypeReview) => void;
  onVerifySubmit: (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => Promise<void>;
}

function formatTokensShort(n: number): string {
  return formatLargeTokenCount(n);
}

type PipeStageKey = 'you' | 'queued' | 'working' | 'review' | 'final' | 'verify' | 'done';

export function MissionView(props: MissionViewProps) {
  const {
    subView,
    onChangeSubView,
    pipeline,
    nodePlan,
    planItems = [],
    currentMilestoneId = null,
    tasks,
    milestones,
    paneHealth,
    verifyQueue,
    fieldTestCards = [],
    prototypeReviews = [],
    events,
    totalEvents,
    latestEventN,
    issues = [],
    tokenUsage = null,
    freshness,
    teamAgents = [],
    maxConcurrentWorkers = 3,
    replay,
    playing = false,
    replayTs = null,
    onTogglePlay,
    onResetLive,
    onOpenConsole,
    onStartGrill,
    onJumpTab,
    lang,
    selectedAgent,
    onSelectAgent,
    focusedTaskId = null,
    onFocusTaskId,
    gitWorktrees = [],
    onOpenTaskDossier,
    onOpenAgentDossier,
    onOpenVerifyDossier,
    onOpenFieldTestDossier,
    onOpenPrototypeReview,
    onVerifySubmit,
  } = props;

  const [selectedPipeStage, setSelectedPipeStage] = useState<PipeStageKey | null>(null);
  const [focusMode, setFocusMode] = useState<'task' | 'worktrees'>('task');
  const [focusIndex, setFocusIndex] = useState<number>(0);
  const [verifyTab, setVerifyTab] = useState<'pending' | 'history'>('pending');
  const visibleTasks = replay ? replay.tasks : tasks;
  const openTasks = visibleTasks.filter((t) => t.step !== 'done');

  const pendingVerify = verifyQueue.filter((v) => v.status === 'pending');

  // Prioritize active tasks for Cell 3 focus task (ranked by live owner/worktree/events) and Cell 5 route list
  const rankedFocusTasks = rankFocusTasks(visibleTasks, events, paneHealth, gitWorktrees, selectedAgent);
  const activeFocusPool = rankedFocusTasks.filter((t) => t.step !== 'queued' && t.step !== 'done');
  const focusPool = activeFocusPool.length > 0 ? activeFocusPool : rankedFocusTasks.slice(0, 12);

  const prioritizedRouteTasks = [...visibleTasks].sort((a, b) => {
    const rank = (step: Task['step']) => {
      if (step === 'working') return 0;
      if (step === 'dispatched') return 1;
      if (step === 'verify' || step === 'blocked') return 2;
      if (step === 'in_review' || step === 'delivered' || step === 'reviewed') return 3;
      if (step === 'queued') return 4;
      return 5;
    };
    const ra = rank(a.step);
    const rb = rank(b.step);
    if (ra !== rb) return ra - rb;
    return a.id - b.id;
  });

  const pinnedTask =
    focusedTaskId != null ? visibleTasks.find((t) => t.id === focusedTaskId && t.step !== 'done') ?? null : null;
  const safeFocusIdx = focusPool.length > 0 ? ((focusIndex % focusPool.length) + focusPool.length) % focusPool.length : 0;
  const activeTask =
    pinnedTask ??
    (selectedAgent && rankedFocusTasks.find((t) => t.agent === selectedAgent && t.step !== 'done')) ??
    focusPool[safeFocusIdx] ??
    rankedFocusTasks[0] ??
    null;
  const displayedFocusPos = activeTask
    ? Math.max(0, focusPool.findIndex((t) => t.id === activeTask.id))
    : 0;
  const liveNonMainWorktrees = gitWorktrees.filter((w) => w.branch && w.branch !== 'main' && w.branch !== 'master');
  const displayWorktrees = liveNonMainWorktrees.length > 0 ? liveNonMainWorktrees : gitWorktrees;

  const workingAgents = countLiveWorkingSessions(paneHealth);
  const workingAgentNames = paneHealth.filter((p) => p.status === 'working').map((p) => p.name);
  const recentEvents = [...events].slice(-12).reverse();
  const totalEventsCount = Math.max(totalEvents ?? events.length, events.length);
  const latestSeq = latestEventN ?? events.at(-1)?.n ?? 0;
  const agentColorMap = buildAgentColorMap(paneHealth);

  const maxSlots = Math.max(1, maxConcurrentWorkers);
  const openIssues = issues.filter((i) => !i.closed);
  const blockerIssues = openIssues.filter((i) => i.severity === 'blocker').length;
  const erroredAgentsCount = paneHealth.filter(isAgentErrored).length;
  const quietLongCount = paneHealth.filter(
    (p) => !isAgentErrored(p) && p.quietLevel === 'bad' && p.quietMinutes !== null && p.quietMinutes > 0,
  ).length;
  const quietWarnCount = paneHealth.filter(
    (p) => !isAgentErrored(p) && p.quietLevel === 'warn' && p.quietMinutes !== null && p.quietMinutes > 0,
  ).length;
  // Normal running concurrency stays green; red is strictly for genuine blocked/errored agents.
  const concurrencyTone = resolveConcurrencyTone(workingAgents, erroredAgentsCount, 0);
  const concurrencyCls =
    concurrencyTone === 'danger' ? 'is-rose' : concurrencyTone === 'amber' ? 'is-amber' : concurrencyTone === 'ok' ? 'is-mint' : '';
  const toneToCls = (t: ReturnType<typeof resolveTaskStepTone>) =>
    t === 'danger' ? 'is-rose' : t === 'amber' ? 'is-amber' : t === 'ok' ? 'is-mint' : '';

  const orchName = teamAgents.find((a) => a.role.toLowerCase().includes('orchestrator'))?.name ?? 'lead';
  const workerAgentsList = teamAgents.filter((a) => !isOrchestratorAgent(a, orchName) && !isDeputyAgent(a, orchName));
  const reviewerCount = teamAgents.filter((a) => a.review).length;
  const uniqueCliCount = new Set(workerAgentsList.map((a) => a.kind)).size;
  const singleModelIsolation = uniqueCliCount === 1 && reviewerCount >= 1;

  // D11: Strictly authentic focus task fields — never fabricate default worktree/owner/files/log.
  const focusDisplay = deriveFocusTaskDisplay(activeTask, milestones, events, paneHealth, teamAgents, gitWorktrees);

  // D12: Only show reported token totals (empty when unreported).
  const tokBuckets = (tokenUsage?.byTool ?? [])
    .map((b) => ({
      name: b.name,
      total: b.input + b.cacheRead + b.cacheWrite + b.output,
    }))
    .filter((b) => b.total > 0)
    .slice(0, 4);
  const tokTotal = tokenUsage?.total
    ? tokenUsage.total.input +
      tokenUsage.total.cacheRead +
      tokenUsage.total.cacheWrite +
      tokenUsage.total.output
    : tokBuckets.reduce((acc, b) => acc + b.total, 0);
  const hasReportedTokens = tokTotal > 0;
  const tokMax = Math.max(1, ...tokBuckets.map((b) => b.total));

  // D8: Overall & per-milestone progress across ALL plan items + unlinked tasks, current milestone first.
  const overallProgress = computeMilestoneProgress(milestones, planItems, visibleTasks, {
    currentMilestone: currentMilestoneId,
    nodePlan,
  });
  const milestoneRows = overallProgress.rows;

  // D12 + D17: Sorted single-column seat rows with full member names and model badges.
  const seatRows = buildSortedSeatRows(paneHealth, teamAgents);

  const groupedAgents = new Map<string, { color: string; rows: PaneHealthRow[] }>();
  for (const row of paneHealth) {
    const gName = row.groupName || 'Team';
    const cur = groupedAgents.get(gName) ?? { color: row.groupColor || 'cyan', rows: [] };
    cur.rows.push(row);
    groupedAgents.set(gName, cur);
  }

  if (subView === 'roster') {
    const taskById = new Map<number, Task>(visibleTasks.map((t) => [t.id, t]));
    const teamMetaByName = new Map<string, Agent>(teamAgents.map((a) => [a.name, a]));
    const queuedByAgent = new Map<string, Task[]>();
    const doneByAgent = new Map<string, number>();
    const unassignedQueued: Task[] = [];
    for (const t of visibleTasks) {
      if (t.step === 'done') {
        const doneOwner = t.agent ?? extractTaskOwnerTag(t.title, paneHealth);
        if (doneOwner) {
          doneByAgent.set(doneOwner, (doneByAgent.get(doneOwner) ?? 0) + 1);
        }
        continue;
      }
      if (t.step !== 'queued') continue;
      const target = t.agent ?? extractTaskOwnerTag(t.title, paneHealth);
      if (target) {
        const list = queuedByAgent.get(target) ?? [];
        list.push(t);
        queuedByAgent.set(target, list);
      } else {
        unassignedQueued.push(t);
      }
    }

    const unmetDepsOf = (task: Task): number[] =>
      (task.dependsOn ?? []).filter((depId) => taskById.get(depId)?.step !== 'done');

    const toggleStage = (stage: PipeStageKey) => {
      setSelectedPipeStage((prev) => (prev === stage ? null : stage));
    };

    const stageTasks = (stage: PipeStageKey): Task[] => {
      switch (stage) {
        case 'queued':
          return visibleTasks.filter((t) => t.step === 'queued');
        case 'working':
          return visibleTasks.filter((t) => t.step === 'working' || t.step === 'dispatched');
        case 'review':
          return visibleTasks.filter((t) => t.step === 'delivered' || t.step === 'in_review');
        case 'final':
          return visibleTasks.filter((t) => t.step === 'reviewed' || t.step === 'accepted');
        case 'verify':
          return visibleTasks.filter((t) => t.step === 'verify');
        case 'done':
          return visibleTasks.filter((t) => t.step === 'done');
        default:
          return [];
      }
    };

    const selectedTasks = selectedPipeStage ? stageTasks(selectedPipeStage) : [];
    const stageLabels: Record<PipeStageKey, string> = {
      you: uiT(lang, 'pipeYou'),
      queued: uiT(lang, 'pipeQueued'),
      working: uiT(lang, 'pipeWorking'),
      review: uiT(lang, 'pipeReview'),
      final: uiT(lang, 'pipeFinal'),
      verify: uiT(lang, 'pipeVerify'),
      done: uiT(lang, 'pipeDone'),
    };

    return (
      <div class="hub-root">
        <div class="scroll-page" style={{ background: 'rgba(5, 5, 7, 0.92)', padding: '12px' }}>
          <div class="roster-top-controls" style={{ justifyContent: 'space-between' }}>
            <button type="button" class="btn-mono is-primary" onClick={() => onChangeSubView('halo')}>
              {uiT(lang, 'backToHub')}
            </button>
            <div class="subview-switch">
              <button type="button" class="fx-chip" onClick={() => onChangeSubView('halo')}>
                ✦ {uiT(lang, 'subOpticalHalo')}
              </button>
              <button type="button" class="fx-chip is-active" onClick={() => onChangeSubView('roster')}>
                ▦ {uiT(lang, 'subRosterWall')}
              </button>
            </div>
          </div>

          <section class="pipe7-grid">
            <button
              type="button"
              class={`pipe7-station ${pipeline.you > 0 ? 'is-warn' : ''} ${selectedPipeStage === 'you' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('you')}
            >
              <b>{uiT(lang, 'pipeYou')}</b>
              <em>{pipeline.you}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.queued > 0 ? 'is-on' : ''} ${selectedPipeStage === 'queued' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('queued')}
            >
              <b>{uiT(lang, 'pipeQueued')}</b>
              <em>{pipeline.queued}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${(pipeline.working + pipeline.dispatched) > 0 ? 'is-ok' : ''} ${selectedPipeStage === 'working' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('working')}
            >
              <b>{uiT(lang, 'pipeWorking')}</b>
              <em>{pipeline.working + pipeline.dispatched}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.delivered + pipeline.inReview > 0 ? 'is-warn' : ''} ${selectedPipeStage === 'review' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('review')}
            >
              <b>{uiT(lang, 'pipeReview')}</b>
              <em>{pipeline.delivered + pipeline.inReview}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.reviewed + pipeline.accepted > 0 ? 'is-warn' : ''} ${selectedPipeStage === 'final' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('final')}
            >
              <b>{uiT(lang, 'pipeFinal')}</b>
              <em>{pipeline.reviewed + pipeline.accepted}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.verify > 0 ? 'is-warn' : ''} ${selectedPipeStage === 'verify' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('verify')}
            >
              <b>{uiT(lang, 'pipeVerify')}</b>
              <em>{pipeline.verify}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station is-ok ${selectedPipeStage === 'done' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('done')}
            >
              <b>{uiT(lang, 'pipeDone')}</b>
              <em>{overallProgress.done}/{overallProgress.total}</em>
            </button>
          </section>

          {unassignedQueued.length > 0 && selectedPipeStage === null && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
              <button
                type="button"
                class="fx-chip"
                onClick={() => setSelectedPipeStage('queued')}
              >
                {lang === 'zh'
                  ? `待分派任务 ${unassignedQueued.length} 项（点击查看）`
                  : `${unassignedQueued.length} pending-assignment task(s)`}
              </button>
            </div>
          )}

          {selectedPipeStage !== null && (
            <section class="pipe7-detail-panel" aria-label={stageLabels[selectedPipeStage]}>
              <div class="pipe7-detail-head">
                <b>
                  {stageLabels[selectedPipeStage]} ·{' '}
                  {selectedPipeStage === 'you' ? pendingVerify.length : selectedTasks.length}
                </b>
                <button
                  type="button"
                  class="btn"
                  style={{ padding: '2px 8px', fontSize: '11px' }}
                  onClick={() => setSelectedPipeStage(null)}
                >
                  ✕
                </button>
              </div>
              {selectedPipeStage === 'you' ? (
                pendingVerify.length === 0 ? (
                  <div class="pipe7-detail-empty">{uiT(lang, 'verifyEmpty')}</div>
                ) : (
                  <div class="pipe7-detail-list">
                    {pendingVerify.map((item) => (
                      <div
                        key={item.id}
                        class="pipe7-detail-row is-clickable"
                        onClick={() => onOpenVerifyDossier?.(item)}
                      >
                        <span class="badge verify">#{item.id}</span>
                        <span class="badge verify">{lang === 'zh' ? '待验收' : 'VERIFY'}</span>
                        <span class="pipe7-detail-title" title={item.title}>{item.title}</span>
                        <span class="badge">
                          {item.sourceAgent ? `@${item.sourceAgent}` : lang === 'zh' ? '待分派' : 'Unassigned'}
                        </span>
                      </div>
                    ))}
                  </div>
                )
              ) : selectedTasks.length === 0 ? (
                <div class="pipe7-detail-empty">
                  {lang === 'zh' ? '当前阶段暂无任务' : 'No tasks in this stage'}
                </div>
              ) : (
                (() => {
                  const partitioned = partitionTasksByAssignee(selectedTasks, (t) =>
                    extractTaskOwnerTag(t.title, paneHealth),
                  );
                  const renderRow = (t: Task, owner: string | null) => {
                    const unmet = unmetDepsOf(t);
                    return (
                      <div
                        key={t.id}
                        class="pipe7-detail-row is-clickable"
                        onClick={() => onOpenTaskDossier(t)}
                      >
                        <span class={`badge ${t.step}`}>#{t.id}</span>
                        <span class={`badge ${t.priority.toLowerCase()}`}>{t.priority}</span>
                        <span class="pipe7-detail-title" title={t.title}>{t.title}</span>
                        <span class="pipe7-detail-right">
                          {unmet.length > 0 && (
                            <span class="badge queued">
                              {lang === 'zh'
                                ? `等 ${unmet.map((d) => `#${d}`).join(',')}`
                                : `waits ${unmet.map((d) => `#${d}`).join(',')}`}
                            </span>
                          )}
                          <span class={`badge ${t.step}`}>{uiStep(lang, t.step)}</span>
                          <span class={`badge ${owner ? 'is-owner' : 'unassigned'}`}>
                            {owner ? `@${owner}` : lang === 'zh' ? '待分派' : 'Unassigned'}
                          </span>
                        </span>
                      </div>
                    );
                  };
                  return (
                    <div class="pipe7-detail-list">
                      {partitioned.assigned.length > 0 && (
                        <>
                          {partitioned.unassigned.length > 0 && (
                            <div class="pipe7-group-label is-ok">
                              {lang === 'zh'
                                ? `已指派负责人 · ${partitioned.assigned.length}`
                                : `Assigned · ${partitioned.assigned.length}`}
                            </div>
                          )}
                          {partitioned.assigned.map(({ task: t, assignee }) => renderRow(t, assignee))}
                        </>
                      )}
                      {partitioned.unassigned.length > 0 && (
                        <>
                          <div class="pipe7-group-label is-amber">
                            {lang === 'zh'
                              ? `待分派 · ${partitioned.unassigned.length}`
                              : `Pending Assignment · ${partitioned.unassigned.length}`}
                          </div>
                          {partitioned.unassigned.map((t) => renderRow(t, null))}
                        </>
                      )}
                    </div>
                  );
                })()
              )}
            </section>
          )}

          {overallProgress.rows.length > 0 ? (
            <section class="node-strip-grid">
              {overallProgress.rows.map((ms) => {
                const mTasks = visibleTasks.filter((t) => t.milestoneId === ms.id);
                const active = mTasks.filter((t) => t.step !== 'done' && t.step !== 'queued').length;
                const queued = mTasks.filter((t) => t.step === 'queued').length;
                const isDone = ms.isCompleted;
                const isCur = ms.status === 'in_progress' && !isDone;
                return (
                  <div
                    key={ms.id}
                    class={`node-mini-card is-clickable ${isCur ? 'is-cur' : ''} ${isDone ? 'is-done' : ''}`}
                    title={`${ms.title} (${ms.done}/${ms.total} · ${ms.pct}%)`}
                    onClick={() => onJumpTab?.('plan')}
                  >
                    <div class="task-card-top">
                      <b class="node-mini-title">{ms.title}</b>
                      <span class={`badge ${isDone ? 'done' : isCur ? 'working' : ''}`}>
                        {ms.done}/{ms.total} · {ms.pct}%
                      </span>
                    </div>
                    <div class="progress-track" style={{ margin: '5px 0 4px' }}>
                      <div class="progress-fill" style={{ width: `${ms.pct}%` }} />
                    </div>
                    <div style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
                      {lang === 'zh'
                        ? `${ms.total} 条目 · ${active} 进行中 · ${queued} 排队`
                        : `${ms.total} items · ${active} active · ${queued} queued`}
                    </div>
                  </div>
                );
              })}
            </section>
          ) : (
            nodePlan &&
            nodePlan.nodes.length > 0 && (
              <section class="node-strip-grid">
                {nodePlan.nodes.map((n) => (
                  <div
                    key={n.id}
                    class={`node-mini-card ${n.id === nodePlan.currentNodeId ? 'is-cur' : ''} ${n.status === 'done' ? 'is-done' : ''}`}
                  >
                    <div class="task-card-top">
                      <b>{n.name}</b>
                      <span class={`badge ${n.status === 'done' ? 'done' : n.status === 'doing' ? 'working' : ''}`}>
                        {uiPlanStatus(lang, n.status)}
                      </span>
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>{n.subtitle}</div>
                  </div>
                ))}
              </section>
            )
          )}

          {Array.from(groupedAgents.entries()).map(([groupName, grp]) => {
            const activeInGroup = grp.rows.filter((r) => r.status === 'working').length;
            const queuedInGroup = grp.rows.reduce(
              (acc, r) => acc + (queuedByAgent.get(r.name)?.length ?? 0),
              0,
            );
            return (
              <section key={groupName} class={`group-band g-${grp.color}`}>
                <div class="group-band-head">
                  <i class="group-dot" />
                  <b>{groupName}</b>
                  <small>
                    {grp.rows.length} {uiT(lang, 'membersUnit')} · {activeInGroup} {uiT(lang, 'pipeWorking')}
                    {queuedInGroup > 0
                      ? lang === 'zh'
                        ? ` · ${queuedInGroup} 排队`
                        : ` · ${queuedInGroup} queued`
                      : ''}
                  </small>
                </div>
                <div class="team-grid">
                  {grp.rows.map((member) => {
                    const liveTask =
                      member.currentTaskId != null ? taskById.get(member.currentTaskId) ?? null : null;
                    const memberQueued = queuedByAgent.get(member.name) ?? [];
                    const memberDone = doneByAgent.get(member.name) ?? 0;
                    const estTok = teamMetaByName.get(member.name)?.estimatedTokens ?? 0;
                    const cardTone = resolveAgentCardTone(member);
                    const quietText = isAgentQuietNoReport(member)
                      ? formatQuietNoReportLabel(member.quietMinutes, lang)
                      : null;
                    return (
                      <div
                        key={member.name}
                        class={`agent-card is-clickable ${cardTone === 'danger' ? 'bad' : cardTone === 'ok' ? 'is-working' : ''}`}
                        onClick={() => onOpenAgentDossier(member)}
                      >
                        <div class="task-card-top">
                          <strong style={{ fontSize: '13px', color: 'var(--accent-bright)' }}>
                            @{member.name}
                          </strong>
                          <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexWrap: 'wrap' }}>
                            {quietText && (
                              <span
                                class="badge quiet-no-report"
                                title={
                                  lang === 'zh'
                                    ? '会话仍在运行中，但较久未产生新事件回报'
                                    : 'Session still active, no recent progress event reported'
                                }
                              >
                                {quietText}
                              </span>
                            )}
                            <span class={`badge ${member.status}`}>{uiAgentStatus(lang, member.status)}</span>
                          </div>
                        </div>
                        <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                          {member.role}
                        </div>
                        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '6px' }}>
                          <span class="badge">{member.kind}</span>
                          <span class="badge">{member.runtime}</span>
                          {member.model && <span class="badge">{member.model}</span>}
                          {memberDone > 0 && (
                            <span class="badge done">
                              {lang === 'zh' ? `完成 ${memberDone}` : `Done ${memberDone}`}
                            </span>
                          )}
                          {estTok > 0 && <span class="badge">{formatTokensShort(estTok)} TOK</span>}
                        </div>
                        {member.deliverable && (
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {uiT(lang, 'dossierDeliverable')}: {member.deliverable}
                          </div>
                        )}
                        {member.currentTaskTitle && (
                          <div
                            class="is-clickable"
                            style={{
                              fontSize: '11px',
                              color: 'var(--ok)',
                              marginTop: '4px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                              flexWrap: 'wrap',
                            }}
                            onClick={(e) => {
                              if (liveTask) {
                                e.stopPropagation();
                                onOpenTaskDossier(liveTask);
                              }
                            }}
                          >
                            {liveTask && (
                              <span class={`badge ${liveTask.step}`}>{uiStep(lang, liveTask.step)}</span>
                            )}
                            {liveTask?.planItemId && <span class="badge">{liveTask.planItemId}</span>}
                            <span>
                              #{member.currentTaskId} {member.currentTaskTitle}
                            </span>
                          </div>
                        )}
                        {memberQueued.length > 0 && (
                          <div class="agent-queued-strip">
                            <span class="agent-queued-label">
                              {lang === 'zh' ? `排队 ${memberQueued.length}` : `Queued ${memberQueued.length}`}
                            </span>
                            {memberQueued.map((qt) => {
                              const unmet = unmetDepsOf(qt);
                              return (
                                <button
                                  key={qt.id}
                                  type="button"
                                  class="agent-queued-chip"
                                  title={qt.title}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onOpenTaskDossier(qt);
                                  }}
                                >
                                  #{qt.id}
                                  {unmet.length > 0
                                    ? lang === 'zh'
                                      ? ` · 等#${unmet[0]}`
                                      : ` · w/#${unmet[0]}`
                                    : ''}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    );
  }

  const isFreshProject = !replay && visibleTasks.length === 0 && planItems.length === 0;

  return (
    <div class="hub-monolith">
      {/* Upper ~63% Open Hero Optical Arc Overlay */}
      <section class="hero-stage-overlay">
        {isFreshProject && (
          <div class="ready-onboard-card" aria-label={uiT(lang, 'readyTitle')}>
            <div class="ready-onboard-head">{uiT(lang, 'readyTitle')}</div>
            <div class="ready-onboard-sub">{uiT(lang, 'readySub')}</div>
            <div class="ready-onboard-actions">
              <button type="button" class="btn btn-pass" onClick={() => onOpenConsole?.()}>
                {uiT(lang, 'readyActionChat')}
              </button>
              <button type="button" class="btn btn-hud" onClick={() => onStartGrill?.()}>
                {uiT(lang, 'readyActionGrill')}
              </button>
            </div>
          </div>
        )}
        <div class="hero-bottom-caption">
          <div class="hero-stat-line">
            <b>
              {overallProgress.done.toLocaleString()} / {overallProgress.total.toLocaleString()}
            </b>{' '}
            {uiT(lang, 'pipeDone').toUpperCase()} · <span class={pendingVerify.length > 0 ? 'is-amber' : ''}>{pendingVerify.length}</span>{' '}
            {uiT(lang, 'pipeVerify').toUpperCase()}
          </div>
          <div class="hero-sub-line">{uiT(lang, 'heroSubCaption')}</div>
        </div>
      </section>

      {/* Lower ~37% 4x2 Editorial Hairline Telemetry Grid (D17 + D8-D12) */}
      <section class="telemetry-grid-8" aria-label="Mission Telemetry Grid">
        {/* Cell 1: Real-time Event Bus (D10) */}
        <div class="tcell" style={{ ['--stagger' as string]: 0 }}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridFeed')}</span>
            <small class="tcell-meta is-mint">
              <i class="fresh-dot is-mint" />#{latestSeq} ·{' '}
              {lang === 'zh' ? `共 ${totalEventsCount.toLocaleString()}` : `${totalEventsCount.toLocaleString()} TOTAL`}
            </small>
          </div>
          <div class="tcell-body tcell-bus">
            <div class="bus-list">
              {recentEvents.slice(0, 6).map((e, idx) => {
                const kindCls =
                  e.kind === 'blocked' || e.kind === 'verify_reject'
                    ? 'is-rose'
                    : e.kind === 'dispatch' || e.kind === 'verify_pass' || e.kind === 'done' || e.kind === 'accept'
                    ? 'is-dispatch'
                    : e.kind === 'progress' || e.kind === 'start'
                    ? 'is-progress'
                    : '';
                const linkedTask = e.task != null ? visibleTasks.find((t) => t.id === e.task) : undefined;
                const timeStr = formatEventTimeShort(e.ts);
                return (
                  <div
                    key={e.n}
                    class={`bus-row ${idx === 0 ? 'is-new' : ''} ${linkedTask ? 'is-clickable' : ''}`}
                    title={`#${e.n} ${timeStr} @${e.who}${e.task ? ` #${e.task}` : ''}: ${e.text}`}
                    onClick={() => {
                      if (linkedTask) onOpenTaskDossier(linkedTask);
                    }}
                  >
                    <span class="bus-n">#{e.n}</span>
                    <span class="bus-ts">{timeStr}</span>
                    <span class={`bus-kind ${kindCls}`}>{uiEventKind(lang, e.kind)}</span>
                    <span class="bus-msg">
                      <span class="bus-who">@{e.who}</span>
                      <span class="bus-text">
                        {e.task ? `#${e.task} ` : ''}
                        {e.text}
                      </span>
                    </span>
                  </div>
                );
              })}
              {recentEvents.length === 0 && (
                <div class="tcell-empty-inline">{lang === 'zh' ? '暂无事件记录' : 'No events yet'}</div>
              )}
            </div>
            <div class="tcell-foot">
              <span>
                {lang === 'zh'
                  ? `最新 ${Math.min(6, recentEvents.length)} / ${totalEventsCount.toLocaleString()} 条`
                  : `LATEST ${Math.min(6, recentEvents.length)} / ${totalEventsCount.toLocaleString()}`}
              </span>
              <span class="is-mint">BUS #{latestSeq} · LIVE</span>
            </div>
          </div>
        </div>

        {/* Cell 2: @deputy Watcher Telemetry + Replay Controls (D9) */}
        <div class="tcell" style={{ ['--stagger' as string]: 1 }}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridVector')}</span>
            <small class="tcell-meta">
              {lang === 'zh'
                ? `${paneHealth.length} 席 · ${workingAgents} 运行`
                : `${paneHealth.length} SEATS · ${workingAgents} RUN`}
            </small>
          </div>
          <div class="tcell-body tcell-vector">
            <div class="deputy-list">
              <div class="deputy-kv">
                <span class="deputy-k">{lang === 'zh' ? '守护心跳' : 'HEARTBEAT'}</span>
                <span class="deputy-v is-mint">
                  <i class="fresh-dot is-mint" /> WATCHER LIVE
                </span>
              </div>
              <div
                class="deputy-kv"
                title={
                  lang === 'zh'
                    ? `与顶栏并发槽位同源：仅计正在运行的实时会话 (${workingAgents}/${maxSlots})`
                    : `Same source as TopBar: live working sessions (${workingAgents}/${maxSlots})`
                }
              >
                <span class="deputy-k">{lang === 'zh' ? '并发槽位' : 'CONCURRENCY'}</span>
                <span class={`deputy-v ${concurrencyCls}`}>
                  <span class="slot-segs">
                    {Array.from({ length: Math.min(maxSlots, 16) }, (_, i) => {
                      const lit = Math.round((workingAgents / maxSlots) * Math.min(maxSlots, 16));
                      return (
                        <i
                          key={i}
                          class={i < lit ? concurrencyCls || 'is-mint' : ''}
                        />
                      );
                    })}
                  </span>
                  <span>
                    {workingAgents}/{maxSlots}
                  </span>
                </span>
              </div>
              <div class="deputy-kv">
                <span class="deputy-k">{lang === 'zh' ? '静默巡检' : 'SILENCE WATCH'}</span>
                <span
                  class={`deputy-v ${
                    erroredAgentsCount > 0
                      ? 'is-rose'
                      : quietLongCount > 0 || quietWarnCount > 0
                      ? 'is-amber'
                      : 'is-mint'
                  }`}
                >
                  {erroredAgentsCount > 0
                    ? `${erroredAgentsCount} ${lang === 'zh' ? '异常阻塞' : 'BLOCKED'}${
                        quietLongCount > 0
                          ? lang === 'zh'
                            ? ` · ${quietLongCount} 久无回报`
                            : ` · ${quietLongCount} quiet`
                          : ''
                      }`
                    : quietLongCount > 0
                    ? `${quietLongCount} ${lang === 'zh' ? '席 >90m 无回报' : '>90m no report'}`
                    : quietWarnCount > 0
                    ? `${quietWarnCount} ${lang === 'zh' ? '席 >45m 无回报' : '>45m no report'}`
                    : lang === 'zh'
                    ? '全员正常 · <45m'
                    : 'CLEAR · <45m'}
                </span>
              </div>
              <div
                class="deputy-active-note"
                title={workingAgentNames.join(' · ')}
              >
                {workingAgentNames.length > 0
                  ? `${lang === 'zh' ? '运行中会话：' : 'Active: '}${workingAgentNames.join(' · ')}`
                  : lang === 'zh'
                  ? '当前无运行中会话'
                  : 'No active working sessions'}
              </div>
            </div>
            <div class="vec-mode-row">
              <button
                type="button"
                class={`vec-pill ${replayTs === null ? 'is-on' : ''}`}
                onClick={() => onResetLive?.()}
              >
                {replayTs === null ? `● ${uiT(lang, 'replayLive')}` : uiT(lang, 'replayLive')}
              </button>
              <button
                type="button"
                class={`vec-pill ${playing ? 'is-on' : ''}`}
                onClick={() => onTogglePlay?.()}
              >
                {playing ? uiT(lang, 'pauseLabel') : 'REPLAY'}
              </button>
              <button
                type="button"
                class={`vec-pill ${replayTs !== null && !playing ? 'is-on' : ''}`}
                onClick={() => onTogglePlay?.()}
              >
                {uiT(lang, 'pauseLabel')}
              </button>
            </div>
          </div>
        </div>

        {/* Cell 3: Active Task & Live Git Worktree Context (D11 — authentic + interactive switcher) */}
        <div
          class="tcell"
          style={{ ['--stagger' as string]: 2 }}
        >
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridWorkspace')}</span>
            <small class="tcell-meta" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
              {displayWorktrees.length > 0 && (
                <button
                  type="button"
                  class={`btn-mono ${focusMode === 'worktrees' ? 'is-mint' : ''}`}
                  style={{ padding: '0px 5px', fontSize: '9.5px', lineHeight: '16px' }}
                  onClick={() => setFocusMode((m) => (m === 'task' ? 'worktrees' : 'task'))}
                  title={lang === 'zh' ? '切换查看实时 Git Worktree 列表' : 'Toggle live Git worktrees list'}
                >
                  WT {displayWorktrees.length}
                </button>
              )}
              {focusMode === 'task' && focusPool.length > 1 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
                  <button
                    type="button"
                    class="btn-mono"
                    style={{ padding: '0px 4px', fontSize: '10px', lineHeight: '15px' }}
                    onClick={() => {
                      onFocusTaskId?.(null);
                      setFocusIndex((idx) => (idx - 1 + focusPool.length) % focusPool.length);
                    }}
                    title={lang === 'zh' ? '上一条活跃任务' : 'Previous active task'}
                  >
                    ‹
                  </button>
                  <span style={{ fontSize: '9.5px', color: 'var(--text-muted)' }}>
                    {displayedFocusPos + 1}/{focusPool.length}
                  </span>
                  <button
                    type="button"
                    class="btn-mono"
                    style={{ padding: '0px 4px', fontSize: '10px', lineHeight: '15px' }}
                    onClick={() => {
                      onFocusTaskId?.(null);
                      setFocusIndex((idx) => (idx + 1) % focusPool.length);
                    }}
                    title={lang === 'zh' ? '下一条活跃任务' : 'Next active task'}
                  >
                    ›
                  </button>
                </span>
              )}
              {focusMode === 'task' && activeTask ? (
                <>
                  <span>#{activeTask.id}</span>
                  <span class={`focus-step-pill ${toneToCls(resolveTaskStepTone(activeTask.step))}`}>
                    {uiStep(lang, activeTask.step)}
                  </span>
                </>
              ) : focusMode === 'task' ? (
                'IDLE'
              ) : null}
            </small>
          </div>
          <div class="tcell-body tcell-focus">
            {focusMode === 'worktrees' ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    overflowY: 'auto',
                    maxHeight: '116px',
                    paddingRight: '2px',
                  }}
                >
                  {displayWorktrees.slice(0, 8).map((wt) => (
                    <div
                      key={`${wt.path}:${wt.sha}`}
                      class="route-row is-clickable"
                      style={{
                        gridTemplateColumns: 'minmax(0, 1fr) auto',
                        gap: '6px',
                        padding: '3px 6px',
                        borderRadius: '4px',
                        background: 'rgba(52, 211, 153, 0.05)',
                        border: '1px solid rgba(52, 211, 153, 0.16)',
                      }}
                      title={`${wt.branch ?? 'detached'} · ${wt.path}${wt.subject ? `\n${wt.sha.slice(0, 7)} ${wt.subject}` : ''}`}
                      onClick={() => onJumpTab?.('git')}
                    >
                      <span
                        class="route-title"
                        style={{ color: 'var(--ok)', fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}
                      >
                        {wt.branch ?? wt.path.split('/').pop()}
                      </span>
                      <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                        {wt.sha.slice(0, 7)}
                      </span>
                    </div>
                  ))}
                </div>
                <div class="tcell-foot">
                  <span>
                    {lang === 'zh' ? `共 ${displayWorktrees.length} 个活跃 Worktree` : `${displayWorktrees.length} LIVE WORKTREES`}
                  </span>
                  <span class="is-clickable" onClick={() => onJumpTab?.('git')}>
                    {lang === 'zh' ? 'GIT 拓扑 ▸' : 'GIT GRAPH ▸'}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div
                  class="focus-spec is-clickable"
                  onClick={() => {
                    if (activeTask) onOpenTaskDossier(activeTask);
                  }}
                >
                  <div class="focus-task-title" title={activeTask?.title ?? ''}>
                    {activeTask ? activeTask.title : lang === 'zh' ? '等待立项派单' : 'Awaiting kickoff'}
                  </div>
                  <div class="spec-grid">
                    <span class="spec-k">Worktree</span>
                    <span
                      class={`spec-v ${focusDisplay.worktree ? 'is-mint is-clickable' : 'is-empty'}`}
                      title={
                        focusDisplay.worktree
                          ? `${focusDisplay.worktree}${focusDisplay.worktreePath ? `\n${focusDisplay.worktreePath}` : ''}`
                          : lang === 'zh'
                          ? '未关联 worktree'
                          : 'No worktree bound'
                      }
                      onClick={(e) => {
                        if (focusDisplay.worktree) {
                          e.stopPropagation();
                          onJumpTab?.('git');
                        }
                      }}
                    >
                      {focusDisplay.worktree ?? '—'}
                    </span>
                    <span class="spec-k">{lang === 'zh' ? '负责人' : 'Owner'}</span>
                    <span
                      class={`spec-v ${focusDisplay.owner ? '' : 'is-empty'}`}
                      title={focusDisplay.owner ? `@${focusDisplay.owner}` : lang === 'zh' ? '未分配负责人' : 'Unassigned'}
                    >
                      {focusDisplay.owner ? `@${focusDisplay.owner}` : '—'}
                    </span>
                    <span class="spec-k">{lang === 'zh' ? '关联提交' : 'Files / Ref'}</span>
                    <span
                      class={`spec-v ${focusDisplay.latestFile ? '' : 'is-empty'}`}
                      title={focusDisplay.latestFile ?? (lang === 'zh' ? '暂无关联文件或提交' : 'No linked files')}
                    >
                      {focusDisplay.latestFile ?? '—'}
                    </span>
                    <span class="spec-k">{lang === 'zh' ? '最新日志' : 'Log'}</span>
                    <span
                      class={`spec-v ${focusDisplay.latestLog ? '' : 'is-empty'}`}
                      title={focusDisplay.latestLog ?? (lang === 'zh' ? '暂无该任务日志' : 'No task event yet')}
                    >
                      {focusDisplay.latestLog ?? '—'}
                    </span>
                  </div>
                </div>
                <div class="tcell-foot">
                  <span class="foot-ellipsis" title={focusDisplay.milestoneTitle ?? ''}>
                    {activeTask ? `${activeTask.priority}${focusDisplay.milestoneTitle ? ` · ${focusDisplay.milestoneTitle}` : ''}` : '—'}
                  </span>
                  <span
                    class="is-clickable"
                    onClick={() => {
                      if (activeTask) onOpenTaskDossier(activeTask);
                    }}
                  >
                    {uiT(lang, 'dossierTitle').toUpperCase()} ▸
                  </span>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Cell 4: Human Focus Verify Queue (Prototype Confirm Drafts + Field Test Cards + Verify Queue + Reviewed History) */}
        {(() => {
          const pendingProtoReviews = prototypeReviews.filter((r) => r.status === 'pending');
          const reviewedProtoReviews = prototypeReviews.filter((r) => r.status !== 'pending');
          const pendingFieldCards = fieldTestCards.filter((c) => c.status === 'pending' && !c.hidden);
          const reviewedFieldCards = fieldTestCards.filter((c) => c.status !== 'pending' && !c.hidden);
          const totalHumanPending = pendingProtoReviews.length + pendingFieldCards.length + pendingVerify.length;
          const totalHumanReviewed = reviewedProtoReviews.length + reviewedFieldCards.length;
          const formatShortTime = (tsSec: number) => {
            if (!Number.isFinite(tsSec) || tsSec <= 0) return '';
            const d = new Date(tsSec * 1000);
            return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          };
          return (
            <div class="tcell" style={{ ['--stagger' as string]: 3 }}>
              <div class="tcell-head">
                <span class="tcell-title">{uiT(lang, 'gridVerify')}</span>
                <small class="tcell-meta" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <span>{totalHumanPending} {lang === 'zh' ? '待办' : 'PEND'}</span>
                  {pendingProtoReviews.length > 0 && (
                    <span style={{ color: '#60a5fa' }}>
                      · {pendingProtoReviews.length} {lang === 'zh' ? '确认稿' : 'DRAFTS'}
                    </span>
                  )}
                  {pendingFieldCards.length > 0 && (
                    <span style={{ color: 'var(--ok)' }}>
                      · {pendingFieldCards.length} {lang === 'zh' ? '实测卡' : 'CARDS'}
                    </span>
                  )}
                  {totalHumanReviewed > 0 && (
                    <button
                      type="button"
                      class={`btn-mono ${verifyTab === 'history' ? 'is-mint' : ''}`}
                      style={{ padding: '0px 5px', fontSize: '9.5px', lineHeight: '16px' }}
                      onClick={() => setVerifyTab((v) => (v === 'pending' ? 'history' : 'pending'))}
                    >
                      {verifyTab === 'history'
                        ? lang === 'zh'
                          ? '回待办'
                          : 'Pending'
                        : lang === 'zh'
                        ? `已审 ${totalHumanReviewed}`
                        : `Done ${totalHumanReviewed}`}
                    </button>
                  )}
                </small>
              </div>
              <div class="tcell-body tcell-verify">
                {verifyTab === 'history' && totalHumanReviewed > 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                      overflowY: 'auto',
                      maxHeight: '112px',
                      paddingRight: '2px',
                    }}
                  >
                    {reviewedProtoReviews.map((rev) => {
                      const deliveryLabel =
                        rev.deliveryStatus === 'forwarded' && rev.deliveredTo
                          ? lang === 'zh'
                            ? `已转 @${rev.deliveredTo}`
                            : `→ @${rev.deliveredTo}`
                          : rev.deliveryStatus === 'acknowledged'
                          ? lang === 'zh'
                            ? '总控已签收'
                            : 'Acked'
                          : lang === 'zh'
                          ? '待签收'
                          : 'Pending';
                      const deliveryCls =
                        rev.deliveryStatus === 'forwarded'
                          ? 'is-forwarded'
                          : rev.deliveryStatus === 'acknowledged'
                          ? 'is-acked'
                          : 'is-pending';
                      return (
                        <div
                          key={rev.id}
                          class="route-row is-clickable"
                          title={`${rev.title}${rev.overallNote ? `\n${rev.overallNote}` : ''}${rev.deliveryNote ? `\n${deliveryLabel}：${rev.deliveryNote}` : ''}`}
                          style={{
                            gridTemplateColumns: 'auto minmax(0, 1fr) auto auto',
                            gap: '6px',
                            padding: '4px 6px',
                            borderRadius: '4px',
                            background: 'rgba(148, 163, 184, 0.06)',
                            border: '1px solid rgba(148, 163, 184, 0.2)',
                          }}
                          onClick={() => onOpenPrototypeReview?.(rev)}
                        >
                          <span
                            class={`badge ${rev.status === 'approved' ? 'done' : 'blocked'}`}
                            style={{ fontSize: '9.5px', padding: '1px 5px' }}
                          >
                            {rev.status === 'approved' ? (lang === 'zh' ? '已确认' : 'OK') : lang === 'zh' ? '有意见' : 'CHG'}
                          </span>
                          <span class="route-title" style={{ color: 'var(--text-primary)' }}>
                            {rev.title}
                          </span>
                          <span class={`proto-delivery-pill ${deliveryCls}`}>{deliveryLabel}</span>
                          <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                            {formatShortTime(rev.reviewedAt ?? rev.updatedAt)}
                          </span>
                        </div>
                      );
                    })}
                    {reviewedFieldCards.map((card) => (
                      <div
                        key={card.id}
                        class="route-row is-clickable"
                        style={{
                          gridTemplateColumns: 'auto minmax(0, 1fr) auto',
                          gap: '6px',
                          padding: '4px 6px',
                          borderRadius: '4px',
                          background: 'rgba(148, 163, 184, 0.06)',
                          border: '1px solid rgba(148, 163, 184, 0.2)',
                        }}
                        onClick={() => onOpenFieldTestDossier?.(card)}
                      >
                        <span
                          class={`badge ${card.status === 'passed' ? 'done' : 'blocked'}`}
                          style={{ fontSize: '9.5px', padding: '1px 5px' }}
                        >
                          {card.status === 'passed' ? (lang === 'zh' ? '实测过' : 'PASS') : lang === 'zh' ? '有问题' : 'FAIL'}
                        </span>
                        <span class="route-title" style={{ color: 'var(--text-primary)' }}>
                          {card.title}
                        </span>
                        <span style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                          {formatShortTime(card.resultAt ?? card.updatedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : totalHumanPending > 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                      overflowY: 'auto',
                      maxHeight: '112px',
                      paddingRight: '2px',
                    }}
                  >
                    {pendingProtoReviews.map((rev) => (
                      <div
                        key={rev.id}
                        class="route-row is-clickable"
                        title={`${rev.title}${rev.author ? ` · @${rev.author}` : ''} · ${formatShortTime(rev.deliveredAt)}`}
                        style={{
                          gridTemplateColumns: 'auto minmax(0, 1fr) auto auto',
                          gap: '6px',
                          padding: '4px 6px',
                          borderRadius: '4px',
                          background: 'rgba(96, 165, 250, 0.08)',
                          border: '1px solid rgba(96, 165, 250, 0.28)',
                        }}
                        onClick={() => onOpenPrototypeReview?.(rev)}
                      >
                        <span
                          class="badge"
                          style={{
                            fontSize: '9.5px',
                            padding: '1px 5px',
                            borderColor: 'rgba(96, 165, 250, 0.55)',
                            color: '#93c5fd',
                          }}
                        >
                          {lang === 'zh' ? '确认稿' : 'DRAFT'}
                        </span>
                        <span class="route-title" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                          {rev.title}
                        </span>
                        {rev.author && (
                          <span
                            style={{
                              fontSize: '10px',
                              fontFamily: 'var(--font-mono)',
                              color: '#93c5fd',
                              maxWidth: '88px',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            @{rev.author}
                          </span>
                        )}
                        <span
                          style={{
                            fontSize: '10px',
                            fontFamily: 'var(--font-mono)',
                            color: 'var(--text-muted)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {formatShortTime(rev.deliveredAt)}
                        </span>
                      </div>
                    ))}

                    {pendingFieldCards.map((card) => {
                      const doneSteps = card.steps.filter((s) => s.checked).length;
                      const totalSteps = card.steps.length;
                      return (
                        <div
                          key={card.id}
                          class="route-row is-clickable"
                          title={`${card.title}${card.version ? ` · ${card.version}` : ''} (${doneSteps}/${totalSteps})`}
                          style={{
                            gridTemplateColumns: 'auto minmax(0, 1fr) auto auto',
                            gap: '6px',
                            padding: '4px 6px',
                            borderRadius: '4px',
                            background: 'rgba(52, 211, 153, 0.06)',
                            border: '1px solid rgba(52, 211, 153, 0.2)',
                          }}
                          onClick={() => onOpenFieldTestDossier?.(card)}
                        >
                          <span
                            class="badge working"
                            style={{ fontSize: '9.5px', padding: '1px 5px', borderColor: 'rgba(52, 211, 153, 0.55)', color: '#6ee7b7' }}
                          >
                            {lang === 'zh' ? '实测卡' : 'TEST'}
                          </span>
                          <span class="route-title" style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                            {card.title}
                          </span>
                          {card.version && (
                            <span
                              style={{
                                fontSize: '10px',
                                fontFamily: 'var(--font-mono)',
                                color: 'var(--text-muted)',
                                maxWidth: '88px',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {card.version}
                            </span>
                          )}
                          <span
                            style={{
                              fontSize: '10.5px',
                              fontFamily: 'var(--font-mono)',
                              color: doneSteps === totalSteps && totalSteps > 0 ? 'var(--ok)' : 'var(--accent-bright)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {doneSteps}/{totalSteps}
                          </span>
                        </div>
                      );
                    })}

                    {pendingVerify.map((vItem) => (
                      <div
                        key={vItem.id}
                        class="route-row is-clickable"
                        title={vItem.summary || vItem.title}
                        style={{
                          gridTemplateColumns: 'auto minmax(0, 1fr) auto',
                          gap: '6px',
                          padding: '4px 6px',
                          borderRadius: '4px',
                          background: 'rgba(251, 191, 36, 0.05)',
                          border: '1px solid rgba(251, 191, 36, 0.2)',
                        }}
                        onClick={() => onOpenVerifyDossier?.(vItem)}
                      >
                        <span
                          class="badge verify"
                          style={{ fontSize: '9.5px', padding: '1px 5px' }}
                        >
                          {lang === 'zh' ? '验收任务' : 'VERIFY'}
                        </span>
                        <span class="route-title" style={{ color: 'var(--text-primary)' }}>
                          {vItem.title}
                        </span>
                        <div style={{ display: 'flex', gap: '4px' }} onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            class="btn-mono is-mint"
                            style={{ padding: '1px 6px', fontSize: '10px' }}
                            onClick={() => void onVerifySubmit(vItem.id, 'pass')}
                          >
                            {uiT(lang, 'passBtn')}
                          </button>
                          <button
                            type="button"
                            class="btn-mono is-rose"
                            style={{ padding: '1px 6px', fontSize: '10px' }}
                            onClick={() => void onVerifySubmit(vItem.id, 'reject')}
                          >
                            {uiT(lang, 'rejectBtn')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div class="verify-inline-empty" style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-start' }}>
                    <span>{uiT(lang, 'verifyEmpty')}</span>
                    <button
                      type="button"
                      class="btn-mono"
                      style={{ fontSize: '10.5px', padding: '2px 8px' }}
                      onClick={() => onJumpTab?.('pages')}
                    >
                      {lang === 'zh' ? '查看原型与确认稿 ▸' : 'Open Prototypes & Drafts ▸'}
                    </button>
                  </div>
                )}
                {(() => {
                  const pipeDoneTotal = Math.max(overallProgress.done, pipeline.done);
                  const pipeWorkTotal = pipeline.working + pipeline.dispatched;
                  const pipeRevTotal = pipeline.delivered + pipeline.inReview + pipeline.reviewed;
                  const pipeVerifyTotal = Math.max(totalHumanPending, pipeline.verify);
                  const pipeSum = Math.max(1, pipeline.queued + pipeWorkTotal + pipeRevTotal + pipeVerifyTotal + pipeDoneTotal);
                  return (
                    <div class="pipe-strip-wrap" title="Live 5-stage breakdown">
                      <div class="pipe-ratio-bar">
                        <i style={{ width: `${(pipeline.queued / pipeSum) * 100}%`, background: '#4a4a5e' }} />
                        <i style={{ width: `${(pipeWorkTotal / pipeSum) * 100}%`, background: 'var(--ok)' }} />
                        <i style={{ width: `${(pipeVerifyTotal / pipeSum) * 100}%`, background: 'var(--warn)' }} />
                        <i style={{ width: `${(pipeDoneTotal / pipeSum) * 100}%`, background: 'rgba(147, 229, 198, 0.45)' }} />
                      </div>
                      <div class="pipe-mini-strip">
                        <span>
                          {lang === 'zh' ? '待' : 'Q'} <b>{pipeline.queued}</b>
                        </span>
                        <span class="is-mint">
                          {lang === 'zh' ? '开' : 'W'} <b>{pipeWorkTotal}</b>
                        </span>
                        <span>
                          {lang === 'zh' ? '审' : 'R'} <b>{pipeRevTotal}</b>
                        </span>
                        <span class="is-amber">
                          {lang === 'zh' ? '验' : 'V'} <b>{pipeVerifyTotal}</b>
                        </span>
                        <span class="is-mint">
                          {lang === 'zh' ? '完' : 'D'} <b>{pipeDoneTotal}</b>
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          );
        })()}

        {/* Cell 5: Task Pipeline / Routes */}
        <div class="tcell" style={{ ['--stagger' as string]: 4 }}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridRoutes')}</span>
            <small class="tcell-meta">
              {visibleTasks.length} {lang === 'zh' ? '任务' : 'ITEMS'}
            </small>
          </div>
          <div class="tcell-body tcell-routes">
            <div class="route-list">
              {prioritizedRouteTasks.slice(0, 4).map((t) => {
                const ownerName = t.agent?.trim() || null;
                return (
                  <div
                    key={t.id}
                    class="route-row is-clickable"
                    title={`#${t.id} [${t.priority}] ${t.title}`}
                    onClick={() => onOpenTaskDossier(t)}
                  >
                    <span class="route-id">#{t.id}</span>
                    <em class={`route-pri ${t.priority === 'P0' ? 'is-p0' : ''}`}>{t.priority}</em>
                    <span class="route-title">{t.title}</span>
                    <span class={`route-owner ${ownerName ? '' : 'is-empty'}`}>
                      {ownerName ? `@${ownerName}` : '—'}
                    </span>
                    <span class={`route-step ${toneToCls(resolveTaskStepTone(t.step))}`}>
                      {uiStep(lang, t.step)}
                    </span>
                  </div>
                );
              })}
              {prioritizedRouteTasks.length === 0 && (
                <div class="tcell-empty-inline">{lang === 'zh' ? '暂无任务' : 'No tasks yet'}</div>
              )}
            </div>
            <div class="tcell-foot">
              <span>
                <b>{pipeline.working}</b> {lang === 'zh' ? '执行' : 'WORK'} · <b>{pipeline.dispatched}</b>{' '}
                {lang === 'zh' ? '派发' : 'DISP'} · <b>{pipeline.queued}</b> {lang === 'zh' ? '排队' : 'QUEUED'}
              </span>
              <span class="is-clickable" onClick={() => onJumpTab?.('plan')}>
                {lang === 'zh' ? '全部任务 ▸' : 'ALL TASKS ▸'}
              </span>
            </div>
          </div>
        </div>

        {/* Cell 6: Model Token Cost & Docs <-> Hub Sync (D12 — honest empty + basis) */}
        <div class="tcell is-clickable" style={{ ['--stagger' as string]: 5 }} onClick={() => onJumpTab?.('reports')}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridTelemetry')}</span>
            <small class="tcell-meta">{hasReportedTokens ? `${formatTokensShort(tokTotal)} TOK` : '— TOK'}</small>
          </div>
          <div class="tcell-body tcell-axis">
            {hasReportedTokens && tokBuckets.length > 0 ? (
              <div class="tok-rows">
                {tokBuckets.map((tb) => {
                  const pct = Math.max(8, Math.round((tb.total / tokMax) * 100));
                  return (
                    <div key={tb.name} class="tok-row">
                      <span class="tok-name">{tb.name}</span>
                      <div class="tok-bar">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                      <b>{formatTokensShort(tb.total)}</b>
                    </div>
                  );
                })}
                <div class="tok-basis-inline">
                  {lang === 'zh' ? '口径：仅计实报会话 Token' : 'Basis: reported session tokens only'}
                </div>
              </div>
            ) : (
              <div class="tok-empty-card">
                <div class="tok-empty-head">
                  <span class="tok-dash">—</span>
                  <span class="tok-empty-label">
                    {lang === 'zh' ? '暂无实报 Token 用量' : 'No reported token usage'}
                  </span>
                </div>
                <div class="tok-basis">
                  <b>{lang === 'zh' ? '统计口径' : 'Basis'}</b>：
                  {lang === 'zh'
                    ? '仅汇总会话实报 Token（token_usage），未上报时留空显示 —，不以事件字符数估算。'
                    : 'Reported session tokens only (token_usage); left empty (—) when unreported without event-text estimation.'}
                </div>
              </div>
            )}
            <div class="doc-sync-row">
              <span>docs/ ↔ hub.db</span>
              <b class={freshness?.stale ? 'is-rose' : 'is-mint'}>
                {freshness?.stale
                  ? lang === 'zh'
                    ? '待刷新'
                    : 'STALE'
                  : lang === 'zh'
                  ? `已同步 · ${freshness?.ageSec ?? 0}s`
                  : `SYNCED · ${freshness?.ageSec ?? 0}s`}
              </b>
            </div>
            <div class="tcell-foot">
              <span>
                {lang === 'zh' ? `${tokBuckets.length} 模型已上报` : `${tokBuckets.length} MODELS REPORTED`}
              </span>
              <span class="is-mint">SSE LIVE</span>
            </div>
          </div>
        </div>

        {/* Cell 7: Agent Seats & Health (D12 + D17 — single-column full names + models) */}
        <div class="tcell" style={{ ['--stagger' as string]: 6 }}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridDispatch')}</span>
            <small class="tcell-meta is-mint">
              {lang === 'zh'
                ? `${workingAgents} 运行 / ${paneHealth.length} 席`
                : `${workingAgents} RUN / ${paneHealth.length}`}
            </small>
          </div>
          <div class="tcell-body tcell-dispatch">
            <div class="seat-list">
              {seatRows.map(({ pane: ag, modelFull, modelShort }) => {
                const isErr = isAgentErrored(ag);
                const isWork = ag.status === 'working' && !isErr;
                const quietCompact = isAgentQuietNoReport(ag)
                  ? formatQuietNoReportLabel(ag.quietMinutes, lang, true)
                  : null;
                const agRgb = agentColorMap.get(ag.name) ?? '156, 163, 175';
                return (
                  <div
                    key={ag.name}
                    class={`seat-row is-clickable ${isErr ? 'is-bad' : isWork ? 'is-working' : ''}`}
                    title={`${ag.name} · ${ag.role} · ${lang === 'zh' ? '模型' : 'Model'}: ${modelFull ?? '—'}${
                      quietCompact ? ` · ${quietCompact}` : ''
                    }${ag.interrupted ? ` · ${ag.interrupted}` : ''}`}
                    onClick={() => {
                      onSelectAgent(selectedAgent === ag.name ? null : ag.name);
                      onOpenAgentDossier(ag);
                    }}
                  >
                    <i
                      class={`seat-dot ${isErr ? 'is-rose' : isWork ? 'is-work' : ''}`}
                      style={
                        isWork || isErr
                          ? undefined
                          : { background: `rgb(${agRgb})`, opacity: 0.72 }
                      }
                    />
                    <span class="seat-name">{ag.name}</span>
                    <span
                      class={`seat-model ${modelShort ? '' : 'is-empty'}`}
                      title={modelFull ?? (lang === 'zh' ? '未上报模型' : 'Model unreported')}
                    >
                      {modelShort ?? '—'}
                    </span>
                    <span class="seat-status-group">
                      {quietCompact && (
                        <span
                          class="seat-quiet-pill"
                          title={
                            lang === 'zh'
                              ? `会话运行中，已 ${ag.quietMinutes} 分钟无新事件回报`
                              : `Running normally, ${ag.quietMinutes}m without progress event`
                          }
                        >
                          {quietCompact}
                        </span>
                      )}
                      <span class={`seat-status ${isErr ? 'is-rose' : isWork ? 'is-work' : ''}`}>
                        {uiAgentStatus(lang, ag.status)}
                      </span>
                    </span>
                  </div>
                );
              })}
              {seatRows.length === 0 && (
                <div class="tcell-empty-inline">{lang === 'zh' ? '暂无席位' : 'No seats configured'}</div>
              )}
            </div>
            <div class="tcell-foot">
              <span>
                <b class="is-mint">{workingAgents}</b> {lang === 'zh' ? '运行中' : 'RUN'} ·{' '}
                <b>{Math.max(0, paneHealth.length - workingAgents)}</b> {lang === 'zh' ? '待命' : 'IDLE'}
                {singleModelIsolation ? (lang === 'zh' ? ' · 单模型隔离' : ' · 1-MODEL') : ''}
              </span>
              <span>
                {lang === 'zh' ? `按活跃排序 · 共 ${paneHealth.length} 席 ↕` : `ACTIVE FIRST · ${paneHealth.length} ↕`}
              </span>
            </div>
          </div>
        </div>

        {/* Cell 8: Milestones Progress & Quality Gates (D8 — readable titles + all items) */}
        <div class="tcell is-clickable" style={{ ['--stagger' as string]: 7 }} onClick={() => onJumpTab?.('plan')}>
          <div class="tcell-head">
            <span class="tcell-title">{uiT(lang, 'gridMatrix')}</span>
            <small class="tcell-meta is-mint">
              {overallProgress.done.toLocaleString()}/{overallProgress.total.toLocaleString()} · {overallProgress.pct}%
            </small>
          </div>
          <div class="tcell-body tcell-matrix">
            <div class="ms-list">
              {milestoneRows.map((ms) => (
                <div
                  key={ms.id}
                  class="ms-item"
                  title={`${ms.title} (${ms.done}/${ms.total} · ${ms.pct}%)`}
                >
                  <div class="ms-top">
                    <span class="ms-title">{ms.title}</span>
                    <span class="ms-nums">
                      {ms.done}/{ms.total} <b>{ms.pct}%</b>
                    </span>
                  </div>
                  <div class="ms-bar">
                    <i
                      class={ms.pct === 0 ? 'is-zero' : ms.pct === 100 ? 'is-mint' : ''}
                      style={{ width: `${ms.pct > 0 ? Math.max(ms.pct, 4) : 4}%` }}
                    />
                  </div>
                </div>
              ))}
              {milestoneRows.length === 0 && (
                <div class="tcell-empty-inline">{lang === 'zh' ? '暂无里程碑' : 'No milestones yet'}</div>
              )}
            </div>
            <div class="gate-pills">
              <span class="gate-pill is-mint">{lang === 'zh' ? 'WT 隔离' : 'WT ISO'}</span>
              <span class={`gate-pill ${reviewerCount > 0 ? 'is-mint' : 'is-amber'}`}>
                {lang === 'zh' ? `独立审 ${reviewerCount}` : `REV ${reviewerCount}`}
              </span>
              <span class={`gate-pill ${blockerIssues > 0 ? 'is-rose' : 'is-mint'}`}>
                {lang === 'zh' ? `阻塞 ${blockerIssues}` : `BLK ${blockerIssues}`}
              </span>
              <span class="gate-pill">{lang === 'zh' ? '禁Push' : 'NO-PUSH'}</span>
            </div>
            <div class="tcell-foot">
              <span>
                <b>{overallProgress.completedMilestones}</b> {lang === 'zh' ? '已完结' : 'DONE'} ·{' '}
                <b>{overallProgress.activeMilestones}</b> {lang === 'zh' ? '进行中' : 'ACTIVE'}
              </span>
              <span>{lang === 'zh' ? '计划页 ▸' : 'PLAN ▸'}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
