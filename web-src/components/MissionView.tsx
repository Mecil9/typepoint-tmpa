import { useState } from 'preact/hooks';
import type {
  Agent,
  Event,
  FreshnessReport,
  IssueRecord,
  Language,
  Milestone,
  NodePlanOverview,
  PaneHealthRow,
  PipelineCounts,
  PlanItem,
  ReplaySnapshot,
  Task,
  TokenUsageReport,
  VerifyItem,
} from '../../src/types.js';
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
  tasks: Task[];
  milestones: Milestone[];
  paneHealth: PaneHealthRow[];
  verifyQueue: VerifyItem[];
  events: Event[];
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
  onOpenTaskDossier: (task: Task) => void;
  onOpenAgentDossier: (agent: PaneHealthRow) => void;
  onOpenVerifyDossier?: (item: VerifyItem) => void;
  onVerifySubmit: (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => Promise<void>;
}

function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

type PipeStageKey = 'you' | 'queued' | 'working' | 'review' | 'final' | 'verify' | 'done';

function stepProgressBlocks(step: string | undefined, agentStatus: string): number {
  if (step === 'done' || step === 'verify' || step === 'accepted') return 5;
  if (step === 'delivered' || step === 'in_review' || step === 'reviewed') return 4;
  if (step === 'working') return 3;
  if (step === 'dispatched') return 2;
  if (step === 'queued') return 1;
  if (agentStatus === 'done') return 5;
  if (agentStatus === 'working') return 3;
  return 1;
}

export function MissionView(props: MissionViewProps) {
  const {
    subView,
    onChangeSubView,
    pipeline,
    nodePlan,
    planItems = [],
    tasks,
    milestones,
    paneHealth,
    verifyQueue,
    events,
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
    onOpenTaskDossier,
    onOpenAgentDossier,
    onOpenVerifyDossier,
    onVerifySubmit,
  } = props;

  const [selectedPipeStage, setSelectedPipeStage] = useState<PipeStageKey | null>(null);
  const visibleTasks = replay ? replay.tasks : tasks;
  const openTasks = visibleTasks.filter((t) => t.step !== 'done');
  const doneCount = visibleTasks.filter((t) => t.step === 'done').length;

  const pendingVerify = verifyQueue.filter((v) => v.status === 'pending');
  const focusVerify = pendingVerify[0] ?? null;
  const activeTask =
    (selectedAgent && visibleTasks.find((t) => t.agent === selectedAgent && t.step !== 'done')) ||
    openTasks[0] ||
    visibleTasks[0] ||
    null;

  const workingAgents = paneHealth.filter((p) => p.status === 'working').length;
  const recentEvents = [...events].slice(-10).reverse();
  const agentColorMap = buildAgentColorMap(paneHealth);

  const maxSlots = Math.max(1, maxConcurrentWorkers);
  const openIssues = issues.filter((i) => !i.closed);
  const blockerIssues = openIssues.filter((i) => i.severity === 'blocker').length;
  const todoBubblesCount = pipeline.queued + openIssues.length;
  const badQuietCount = paneHealth.filter((p) => p.quietLevel === 'bad' || p.status === 'blocked').length;
  const warnQuietCount = paneHealth.filter((p) => p.quietLevel === 'warn').length;

  const orchName = teamAgents.find((a) => a.role.toLowerCase().includes('orchestrator'))?.name ?? 'lead';
  const workerAgentsList = teamAgents.filter((a) => !isOrchestratorAgent(a, orchName) && !isDeputyAgent(a, orchName));
  const reviewerCount = teamAgents.filter((a) => a.review).length;
  const uniqueCliCount = new Set(workerAgentsList.map((a) => a.kind)).size;
  const singleModelIsolation = uniqueCliCount === 1 && reviewerCount >= 1;

  const activeOwnerPane = activeTask?.agent ? paneHealth.find((p) => p.name === activeTask.agent) : undefined;
  const activeTeamAgent = activeTask?.agent ? teamAgents.find((a) => a.name === activeTask.agent) : undefined;
  const worktreeLabel =
    activeOwnerPane?.worktree ||
    activeTeamAgent?.worktree ||
    (activeTask ? `tmpa/t-${activeTask.id}` : 'main');
  const latestTaskEvent =
    [...events].reverse().find((e) => (activeTask ? e.task === activeTask.id : true)) ?? null;
  const latestTaskFile =
    [...events].reverse().find((e) => (activeTask ? e.task === activeTask.id && Boolean(e.file) : Boolean(e.file)))
      ?.file ??
    activeOwnerPane?.deliverable ??
    activeTeamAgent?.deliverable ??
    'src/ · docs/';

  const tokBuckets = (tokenUsage?.byTool ?? []).slice(0, 3).map((b) => ({
    name: b.name,
    total: b.input + b.cacheRead + b.cacheWrite + b.output,
  }));
  const tokTotal = tokenUsage?.total
    ? tokenUsage.total.input +
      tokenUsage.total.cacheRead +
      tokenUsage.total.cacheWrite +
      tokenUsage.total.output
    : tokBuckets.reduce((acc, b) => acc + b.total, 0);
  const tokMax = Math.max(1, ...tokBuckets.map((b) => b.total));

  const milestoneRows = milestones.slice(0, 3).map((m) => {
    const mTasks = visibleTasks.filter((t) => t.milestoneId === m.id);
    const mItems = planItems.filter((p) => p.milestone === m.id);
    const total = mTasks.length > 0 ? mTasks.length : mItems.length;
    const done =
      mTasks.length > 0
        ? mTasks.filter((t) => t.step === 'done').length
        : mItems.filter((p) => p.status === 'done').length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return { id: m.id, title: m.title, done, total, pct };
  });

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
              class={`pipe7-station ${(pipeline.working + pipeline.dispatched) > 0 ? 'is-on' : ''} ${selectedPipeStage === 'working' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('working')}
            >
              <b>{uiT(lang, 'pipeWorking')}</b>
              <em>{pipeline.working + pipeline.dispatched}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.delivered + pipeline.inReview > 0 ? 'is-on' : ''} ${selectedPipeStage === 'review' ? 'is-selected' : ''}`}
              onClick={() => toggleStage('review')}
            >
              <b>{uiT(lang, 'pipeReview')}</b>
              <em>{pipeline.delivered + pipeline.inReview}</em>
            </button>
            <button
              type="button"
              class={`pipe7-station ${pipeline.reviewed + pipeline.accepted > 0 ? 'is-on' : ''} ${selectedPipeStage === 'final' ? 'is-selected' : ''}`}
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
              <em>{pipeline.done}/{pipeline.total}</em>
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
                  ? `未归属排队任务 ${unassignedQueued.length} 项（点击查看详情）`
                  : `${unassignedQueued.length} unassigned queued task(s)`}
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
                        <span class="pipe7-detail-title">{item.title}</span>
                        <span class="badge">@{item.sourceAgent ?? 'lead'}</span>
                      </div>
                    ))}
                  </div>
                )
              ) : selectedTasks.length === 0 ? (
                <div class="pipe7-detail-empty">
                  {lang === 'zh' ? '当前阶段暂无任务' : 'No tasks in this stage'}
                </div>
              ) : (
                <div class="pipe7-detail-list">
                  {selectedTasks.map((t) => {
                    const target = t.agent ?? extractTaskOwnerTag(t.title, paneHealth);
                    const unmet = unmetDepsOf(t);
                    return (
                      <div
                        key={t.id}
                        class="pipe7-detail-row is-clickable"
                        onClick={() => onOpenTaskDossier(t)}
                      >
                        <span class={`badge ${t.step}`}>#{t.id}</span>
                        <span class={`badge ${t.priority.toLowerCase()}`}>{t.priority}</span>
                        <span class="badge">{uiStep(lang, t.step)}</span>
                        <span class="pipe7-detail-title">{t.title}</span>
                        {unmet.length > 0 && (
                          <span class="badge queued">
                            {lang === 'zh'
                              ? `等 ${unmet.map((d) => `#${d}`).join(',')}`
                              : `waits ${unmet.map((d) => `#${d}`).join(',')}`}
                          </span>
                        )}
                        <span class="badge">
                          {target ? `@${target}` : uiT(lang, 'unassigned')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {milestones.length > 0 ? (
            <section class="node-strip-grid">
              {milestones.map((m) => {
                const mTasks = visibleTasks.filter((t) => t.milestoneId === m.id);
                const mItems = planItems.filter((p) => p.milestone === m.id);
                const total = mTasks.length > 0 ? mTasks.length : mItems.length;
                const done =
                  mTasks.length > 0
                    ? mTasks.filter((t) => t.step === 'done').length
                    : mItems.filter((p) => p.status === 'done').length;
                const active = mTasks.filter((t) => t.step !== 'done' && t.step !== 'queued').length;
                const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                const isDone = total > 0 && done === total;
                return (
                  <div
                    key={m.id}
                    class={`node-mini-card is-clickable ${active > 0 && !isDone ? 'is-cur' : ''} ${isDone ? 'is-done' : ''}`}
                    onClick={() => onJumpTab?.('plan')}
                  >
                    <div class="task-card-top">
                      <b>{m.title}</b>
                      <span class={`badge ${isDone ? 'done' : active > 0 ? 'working' : ''}`}>
                        {done}/{total} · {pct}%
                      </span>
                    </div>
                    <div class="progress-track" style={{ margin: '5px 0 4px' }}>
                      <div class="progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <div style={{ fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
                      {lang === 'zh'
                        ? `${mItems.length} 功能 · ${active} 进行中 · ${mTasks.filter((t) => t.step === 'queued').length} 排队`
                        : `${mItems.length} features · ${active} active · ${mTasks.filter((t) => t.step === 'queued').length} queued`}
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
                    return (
                      <div
                        key={member.name}
                        class={`agent-card is-clickable ${member.quietLevel === 'bad' ? 'bad' : member.quietLevel === 'warn' ? 'warn' : ''}`}
                        onClick={() => onOpenAgentDossier(member)}
                      >
                        <div class="task-card-top">
                          <strong style={{ fontSize: '13px', color: 'var(--accent-bright)' }}>
                            @{member.name}
                          </strong>
                          <span class={`badge ${member.status}`}>{uiAgentStatus(lang, member.status)}</span>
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
              {doneCount} / {visibleTasks.length}
            </b>{' '}
            {uiT(lang, 'pipeDone').toUpperCase()} · <span class="is-rose">{pendingVerify.length}</span>{' '}
            {uiT(lang, 'pipeVerify').toUpperCase()}
          </div>
          <div class="hero-sub-line">{uiT(lang, 'heroSubCaption')}</div>
        </div>
      </section>

      {/* Lower ~37% 4x2 Editorial Hairline Telemetry Grid */}
      <section class="telemetry-grid-8" aria-label="Mission Telemetry Grid">
        {/* Cell 1: Real-time Event Bus */}
        <div class="tcell" style={{ ['--stagger' as string]: 0 }}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridFeed')}</span>
            <small>{events.length}</small>
          </div>
          <div class="tcell-body tcell-feed">
            {recentEvents.slice(0, 5).map((e, idx) => {
              const tone =
                e.kind === 'blocked' || e.kind === 'verify_reject'
                  ? 'is-rose'
                  : e.kind === 'verify_pass' || e.kind === 'done' || e.kind === 'accept'
                  ? 'is-mint'
                  : '';
              const evRgb = agentColorMap.get(e.who) ?? '156, 163, 175';
              const linkedTask = e.task != null ? visibleTasks.find((t) => t.id === e.task) : undefined;
              return (
                <div
                  key={e.n}
                  class={`feed-row ${idx === 0 ? 'is-new' : ''} ${linkedTask ? 'is-clickable' : ''}`}
                  onClick={() => {
                    if (linkedTask) onOpenTaskDossier(linkedTask);
                  }}
                >
                  <span class="feed-seq">{String(e.n).padStart(3, '0')}</span>
                  <span class={`feed-kind ${tone}`}>{uiEventKind(lang, e.kind)}</span>
                  <span class="feed-msg">
                    <i class="agent-dot-sm" style={{ background: `rgb(${evRgb})` }} />
                    <span>
                      @{e.who}
                      {e.task ? ` #${e.task}` : ''}: {e.text}
                    </span>
                  </span>
                </div>
              );
            })}
            <div class="feed-foot">
              <span>LATEST {Math.min(5, recentEvents.length)}</span>
              <span>BUS #{events.at(-1)?.n ?? 0}</span>
            </div>
          </div>
        </div>

        {/* Cell 2: @deputy Watcher Telemetry + Replay Controls */}
        <div class="tcell" style={{ ['--stagger' as string]: 1 }}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridVector')}</span>
            <small>{todoBubblesCount} BUBBLES</small>
          </div>
          <div class="tcell-body tcell-vector">
            <div class="deputy-rows">
              <div class="deputy-row">
                <span>{lang === 'zh' ? '守护心跳' : 'HEARTBEAT'}</span>
                <b class="is-mint">
                  <i class="fresh-dot is-mint" /> WATCHER LIVE
                </b>
              </div>
              <div class="deputy-row">
                <span>{lang === 'zh' ? '并发槽位' : 'CONCURRENCY'}</span>
                <div class="deputy-slot-wrap">
                  <span class="slot-segs">
                    {Array.from({ length: maxSlots }, (_, i) => (
                      <i
                        key={i}
                        class={
                          i < workingAgents
                            ? workingAgents >= maxSlots
                              ? 'is-rose'
                              : 'is-mint'
                            : ''
                        }
                      />
                    ))}
                  </span>
                  <b class={workingAgents >= maxSlots ? 'is-rose' : 'is-mint'}>
                    {workingAgents}/{maxSlots}
                  </b>
                </div>
              </div>
              <div class="deputy-row">
                <span>{lang === 'zh' ? '静默巡检' : 'SILENCE WATCH'}</span>
                <b class={badQuietCount > 0 ? 'is-rose' : warnQuietCount > 0 ? 'is-amber' : 'is-mint'}>
                  {badQuietCount > 0
                    ? `${badQuietCount} ${lang === 'zh' ? '红警 >90m' : 'BAD >90m'}`
                    : warnQuietCount > 0
                    ? `${warnQuietCount} ${lang === 'zh' ? '黄警 >45m' : 'WARN >45m'}`
                    : lang === 'zh'
                    ? '全员正常 · <45m'
                    : 'CLEAR · <45m'}
                </b>
              </div>
            </div>
            <div class="vec-mode-row">
              <button
                type="button"
                class={`vec-pill ${replayTs === null ? 'is-on' : ''}`}
                onClick={() => onResetLive?.()}
              >
                {uiT(lang, 'replayLive')}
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

        {/* Cell 3: Active Task & Worktree Live Context */}
        <div
          class="tcell is-clickable"
          style={{ ['--stagger' as string]: 2 }}
          onClick={() => {
            if (activeTask) onOpenTaskDossier(activeTask);
          }}
        >
          <div class="tcell-head">
            <span>{uiT(lang, 'gridWorkspace')}</span>
            <small>{activeTask ? `#${activeTask.id}` : 'IDLE'}</small>
          </div>
          <div class="tcell-body tcell-code">
            <div class="code-lines">
              <div class="code-line">
                <em>001</em>
                <span>
                  task = <b>&quot;{activeTask ? activeTask.title : lang === 'zh' ? '等待立项派单' : 'awaiting kickoff'}&quot;</b>
                </span>
              </div>
              <div class="code-line">
                <em>002</em>
                <span>
                  wt = <b class="is-mint">{worktreeLabel}</b> · owner{' '}
                  <b>@{activeTask?.agent ?? 'lead'}</b>
                </span>
              </div>
              <div class="code-line">
                <em>003</em>
                <span>
                  files = <b>{latestTaskFile}</b> ·{' '}
                  <b class="is-rose">{activeTask ? uiStep(lang, activeTask.step) : 'idle'}</b>
                </span>
              </div>
              <div class="code-line">
                <em>004</em>
                <span>
                  log ={' '}
                  <b class="is-mint">
                    &quot;{(latestTaskEvent?.text ?? 'monitoring').slice(0, 32)}&quot;
                  </b>
                  <span class="mono-cursor">█</span>
                </span>
              </div>
            </div>
            <div class="code-foot">
              <span>
                {activeTask?.priority ?? 'P0'} · {activeTask?.milestoneId ?? 'M1'}
              </span>
              <span>{uiT(lang, 'dossierTitle').toUpperCase()} ▸</span>
            </div>
          </div>
        </div>

        {/* Cell 4: Human Focus Verify Queue + Real 5-Stage Pipeline Strip */}
        <div class="tcell" style={{ ['--stagger' as string]: 3 }}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridVerify')}</span>
            <small style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <span>{pendingVerify.length} PEND</span>
              {focusVerify && onOpenVerifyDossier && (
                <button
                  type="button"
                  class="verify-detail-btn"
                  onClick={() => onOpenVerifyDossier(focusVerify)}
                >
                  {lang === 'zh' ? '详情 ▸' : 'DETAILS ▸'}
                </button>
              )}
            </small>
          </div>
          <div class="tcell-body tcell-verify">
            {focusVerify ? (
              <div class="verify-inline">
                <div
                  class={`verify-inline-preview ${onOpenVerifyDossier ? 'is-clickable' : ''}`}
                  title={focusVerify.summary}
                  onClick={() => onOpenVerifyDossier?.(focusVerify)}
                >
                  <div class="verify-inline-title">
                    {focusVerify.sourceAgent && (
                      <i
                        class="agent-dot-sm"
                        style={{
                          background: `rgb(${agentColorMap.get(focusVerify.sourceAgent) ?? '156, 163, 175'})`,
                        }}
                      />
                    )}
                    <span>{focusVerify.title}</span>
                  </div>
                  {focusVerify.summary && (
                    <div class="verify-inline-summary">{focusVerify.summary}</div>
                  )}
                </div>
                <div class="verify-inline-btns">
                  <button
                    type="button"
                    class="btn-mono is-mint"
                    onClick={() => void onVerifySubmit(focusVerify.id, 'pass')}
                  >
                    {uiT(lang, 'passBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn-mono is-rose"
                    onClick={() => void onVerifySubmit(focusVerify.id, 'reject')}
                  >
                    {uiT(lang, 'rejectBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn-mono"
                    onClick={() => void onVerifySubmit(focusVerify.id, 'skip')}
                  >
                    {uiT(lang, 'skipBtn')}
                  </button>
                </div>
              </div>
            ) : (
              <div class="verify-inline-empty">{uiT(lang, 'verifyEmpty')}</div>
            )}
            <div class="pipe-mini-strip" title="Live 5-stage task breakdown">
              <span>
                {lang === 'zh' ? '待' : 'Q'} <b>{pipeline.queued}</b>
              </span>
              <span class="is-mint">
                {lang === 'zh' ? '开' : 'W'} <b>{pipeline.working + pipeline.dispatched}</b>
              </span>
              <span>
                {lang === 'zh' ? '审' : 'R'} <b>{pipeline.delivered + pipeline.inReview + pipeline.reviewed}</b>
              </span>
              <span class="is-rose">
                {lang === 'zh' ? '验' : 'V'} <b>{pipeline.verify}</b>
              </span>
              <span class="is-mint">
                {lang === 'zh' ? '完' : 'D'} <b>{pipeline.done}</b>
              </span>
            </div>
          </div>
        </div>

        {/* Cell 5: Task Pipeline / Routes */}
        <div class="tcell" style={{ ['--stagger' as string]: 4 }}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridRoutes')}</span>
            <small>{visibleTasks.length} ITEMS</small>
          </div>
          <div class="tcell-body tcell-routes">
            {visibleTasks.slice(0, 4).map((t) => {
              const agRgb = t.agent ? agentColorMap.get(t.agent) : undefined;
              return (
                <div key={t.id} class="route-row is-clickable" onClick={() => onOpenTaskDossier(t)}>
                  <span class="route-id">#{t.id}</span>
                  <span class="route-title">
                    <em class={`route-pri ${t.priority === 'P0' ? 'is-p0' : ''}`}>{t.priority}</em>
                    <span>{t.title}</span>
                  </span>
                  <span class="route-agent">
                    <i
                      class="agent-dot-sm"
                      style={{ background: agRgb ? `rgb(${agRgb})` : 'var(--text-muted)' }}
                    />
                    <span>@{t.agent ?? '—'}</span>
                  </span>
                  <span class={`route-step ${t.step === 'done' ? 'is-mint' : t.step === 'verify' || t.step === 'blocked' ? 'is-rose' : ''}`}>
                    {uiStep(lang, t.step)}
                  </span>
                </div>
              );
            })}
            <div class="routes-foot">
              <span>{doneCount}/{visibleTasks.length} {uiT(lang, 'pipeDone').toUpperCase()}</span>
              <span>{openTasks.length} ACTIVE</span>
            </div>
          </div>
        </div>

        {/* Cell 6: Model Token Cost & Docs <-> Hub Sync */}
        <div class="tcell is-clickable" style={{ ['--stagger' as string]: 5 }} onClick={() => onJumpTab?.('reports')}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridTelemetry')}</span>
            <small>{formatTokensShort(tokTotal)} TOK</small>
          </div>
          <div class="tcell-body tcell-axis">
            <div class="tok-rows">
              {tokBuckets.length > 0 ? (
                tokBuckets.map((tb) => {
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
                })
              ) : (
                <div class="tok-empty">{lang === 'zh' ? '暂无模型 Token 记录' : 'No token records yet'}</div>
              )}
            </div>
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
            <div class="axis-foot">
              <span>{tokBuckets.length} MODELS</span>
              <span>SSE LIVE</span>
            </div>
          </div>
        </div>

        {/* Cell 7: Agent Seats, Real Task Step Bars & Health */}
        <div class="tcell" style={{ ['--stagger' as string]: 6 }}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridDispatch')}</span>
            <small>{paneHealth.length}</small>
          </div>
          <div class="tcell-body tcell-dispatch">
            <div class="dispatch-cols">
              {paneHealth.slice(0, 8).map((ag, idx) => {
                const agTask =
                  ag.currentTaskId != null ? visibleTasks.find((t) => t.id === ag.currentTaskId) : undefined;
                const isWork = ag.status === 'working';
                const isBad = ag.status === 'blocked' || ag.quietLevel === 'bad';
                const isWarn = ag.quietLevel === 'warn';
                const filled = stepProgressBlocks(agTask?.step, ag.status);
                const agRgb = agentColorMap.get(ag.name) ?? '156, 163, 175';
                return (
                  <div
                    key={ag.name}
                    class="dispatch-item is-clickable"
                    onClick={() => {
                      onSelectAgent(selectedAgent === ag.name ? null : ag.name);
                      onOpenAgentDossier(ag);
                    }}
                  >
                    <span class="disp-idx">{String(idx + 1).padStart(2, '0')}</span>
                    <span class="disp-name">
                      <i
                        class="agent-dot-sm"
                        style={{ background: `rgb(${agRgb})`, boxShadow: `0 0 6px rgba(${agRgb}, 0.6)` }}
                      />
                      <span>{ag.name}</span>
                    </span>
                    <span class="seg-blocks">
                      {[0, 1, 2, 3, 4].map((b) => (
                        <i
                          key={b}
                          class={
                            b < filled
                              ? isBad
                                ? 'is-rose'
                                : isWarn
                                ? 'is-amber'
                                : isWork
                                ? 'is-mint'
                                : 'is-on'
                              : ''
                          }
                        />
                      ))}
                    </span>
                    <span class={`disp-st ${isBad ? 'is-rose' : isWarn ? 'is-amber' : isWork ? 'is-mint' : ''}`}>
                      {uiAgentStatus(lang, ag.status)}
                    </span>
                  </div>
                );
              })}
            </div>
            <div class="dispatch-foot">
              <span>
                {workingAgents} {uiT(lang, 'pipeWorking').toUpperCase()}
                {singleModelIsolation ? (lang === 'zh' ? ' · 单模型隔离' : ' · 1-MODEL') : ''}
              </span>
              <span>{Math.max(0, paneHealth.length - workingAgents)} IDLE</span>
            </div>
          </div>
        </div>

        {/* Cell 8: Milestones Progress & Quality Gates */}
        <div class="tcell is-clickable" style={{ ['--stagger' as string]: 7 }} onClick={() => onJumpTab?.('plan')}>
          <div class="tcell-head">
            <span>{uiT(lang, 'gridMatrix')}</span>
            <small>{milestones.length} MS</small>
          </div>
          <div class="tcell-body tcell-matrix">
            <div class="ms-rows">
              {milestoneRows.map((ms) => (
                <div key={ms.id} class="ms-row">
                  <span class="ms-id">{ms.id.toUpperCase()}</span>
                  <div class="ms-bar">
                    <i
                      class={ms.pct === 100 ? 'is-mint' : ''}
                      style={{ width: `${Math.max(ms.pct, ms.total > 0 ? 6 : 0)}%` }}
                    />
                  </div>
                  <b>{ms.pct}%</b>
                </div>
              ))}
            </div>
            <div class="gate-pills">
              <span class="gate-pill is-mint">{lang === 'zh' ? 'WT 隔离' : 'WT ISO'}</span>
              <span class={`gate-pill ${reviewerCount > 0 ? 'is-mint' : 'is-rose'}`}>
                {lang === 'zh' ? `独立审 ${reviewerCount}` : `REV ${reviewerCount}`}
              </span>
              <span class={`gate-pill ${blockerIssues > 0 ? 'is-rose' : 'is-mint'}`}>
                {lang === 'zh' ? `阻塞 ${blockerIssues}` : `BLK ${blockerIssues}`}
              </span>
              <span class="gate-pill">{lang === 'zh' ? '禁Push' : 'NO-PUSH'}</span>
            </div>
            <div class="matrix-foot">
              <span>{doneCount} DONE</span>
              <span class="is-mint">{openTasks.length} OPEN</span>
              <span class="is-rose">{pendingVerify.length} REVIEW</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
