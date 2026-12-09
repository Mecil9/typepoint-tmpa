import { useMemo, useState } from 'preact/hooks';
import { computeMilestoneProgress } from '../../src/core/homeMetrics.js';
import type {
  Language,
  NodePlanOverview,
  NodePlanRow,
  PaneHealthRow,
  Plan,
  PlanCheckRecord,
  PlanItem,
  TargetStatus,
  Task,
} from '../../src/types.js';
import { uiAgentStatus, uiPlanStatus, uiStep, uiT } from '../lib/i18n.js';
import {
  derivePlanItemDisplayStatus,
  indexPlanItemTasks,
  matchesFeatureStepFilter,
  matchesPlanStepFilter,
  resolveTaskOwner,
  shouldShowUncompiledHint,
  stepDotTone,
  taskPhaseLabel,
  type PlanStepFilter,
} from '../lib/taskLinkage.js';

interface NodePlanViewProps {
  plan?: Plan;
  tasks?: Task[];
  paneHealth?: PaneHealthRow[];
  nodePlan?: NodePlanOverview | null;
  planChecks: Record<string, PlanCheckRecord>;
  lang: Language;
  onToggleCheck: (rowId: string, checked: boolean) => Promise<void>;
  onUpdateGoal?: (goal: string) => Promise<void>;
  onOpenTaskDossier?: (task: Task) => void;
  onOpenAgentDossier?: (agent: PaneHealthRow) => void;
}

type PlanViewMode = 'live' | 'alignment';
type StepFilter = PlanStepFilter;
type AlignmentFilter = 'all' | 'unaligned' | 'sync' | 'doing' | 'future' | 'diff';

function isTargetDone(t?: TargetStatus): boolean {
  return Boolean(t && (t.state === 'done' || t.state === 'synced' || t.state === 'diff' || t.state === 'only'));
}

function matchesAlignmentFilter(row: NodePlanRow, targetNames: string[], filter: AlignmentFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'doing') return row.status === 'doing' || Object.values(row.targets).some((t) => t.state === 'doing' || t.state === 'testing');
  if (filter === 'future') return row.status === 'future' || Object.values(row.targets).some((t) => t.state === 'future');
  if (filter === 'diff') return Object.values(row.targets).some((t) => t.state === 'diff');
  if (filter === 'sync') {
    const t0 = targetNames[0] ? row.targets[targetNames[0]] : undefined;
    const t1 = targetNames[1] ? row.targets[targetNames[1]] : undefined;
    return Boolean(t0?.state === 'done' && t1 && !isTargetDone(t1));
  }
  const states = targetNames.map((n) => row.targets[n]).filter(Boolean);
  return states.some((t) => !isTargetDone(t) && t.state !== 'future');
}

function targetChipClass(t?: TargetStatus): string {
  if (!t) return '';
  if (t.state === 'done' || t.state === 'synced') return 'done';
  if (t.state === 'doing' || t.state === 'testing' || t.state === 'verify') return 'working';
  if (t.state === 'diff' || t.state === 'only') return 'p1';
  if (t.state === 'defect') return 'blocked';
  return '';
}

export function NodePlanView({
  plan,
  tasks = [],
  paneHealth = [],
  nodePlan,
  planChecks,
  lang,
  onToggleCheck,
  onUpdateGoal,
  onOpenTaskDossier,
  onOpenAgentDossier,
}: NodePlanViewProps) {
  const hasLivePlan = Boolean(plan && (plan.milestones.length > 0 || plan.items.length > 0 || tasks.length > 0));
  const hasAlignNodes = Boolean(nodePlan && nodePlan.nodes.length > 0);

  const [mode, setMode] = useState<PlanViewMode>(hasLivePlan ? 'live' : 'alignment');
  const [selectedMsId, setSelectedMsId] = useState<string | null>(null);
  const [stepFilter, setStepFilter] = useState<StepFilter>('all');
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalDraft, setGoalDraft] = useState('');
  const [savingGoal, setSavingGoal] = useState(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string>(nodePlan?.currentNodeId ?? nodePlan?.nodes[0]?.id ?? '');
  const [allNodes, setAllNodes] = useState(false);
  const [alignFilter, setAlignFilter] = useState<AlignmentFilter>('all');
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [busyRow, setBusyRow] = useState<string | null>(null);

  const taskIndex = useMemo(
    () => indexPlanItemTasks(plan?.items ?? [], tasks),
    [plan?.items, tasks],
  );

  if (!hasLivePlan && !hasAlignNodes) {
    return (
      <div class="scroll-page">
        <div class="hud-panel" style={{ padding: '24px', color: 'var(--text-dim)' }}>
          {uiT(lang, 'noGoal')}
        </div>
      </div>
    );
  }

  const activeMode: PlanViewMode =
    mode === 'live' && hasLivePlan ? 'live' : hasAlignNodes ? 'alignment' : 'live';

  const taskById = new Map<number, Task>(tasks.map((t) => [t.id, t]));
  const paneByName = new Map<string, PaneHealthRow>(paneHealth.map((p) => [p.name, p]));
  const itemById = new Map<string, PlanItem>((plan?.items ?? []).map((it) => [it.id, it]));
  const milestoneSet = new Set((plan?.milestones ?? []).map((m) => m.id));

  const renderModeBar = hasAlignNodes && hasLivePlan && (
    <section class="filter-bar" style={{ justifyContent: 'space-between' }}>
      <div class="seg-row">
        <button
          type="button"
          class={`fx-chip ${activeMode === 'live' ? 'is-active' : ''}`}
          onClick={() => setMode('live')}
        >
          {lang === 'zh' ? '实时任务计划（功能 → 任务 → Agent）' : 'Live Execution Plan (Feature → Task → Agent)'}
        </button>
        <button
          type="button"
          class={`fx-chip ${activeMode === 'alignment' ? 'is-active' : ''}`}
          onClick={() => setMode('alignment')}
        >
          {lang === 'zh' ? '跨端节点对齐矩阵' : 'Target Alignment Matrix'}
        </button>
      </div>
      <small style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
        {lang === 'zh'
          ? `${tasks.filter((t) => t.step === 'done').length}/${tasks.length} 任务完成`
          : `${tasks.filter((t) => t.step === 'done').length}/${tasks.length} tasks done`}
      </small>
    </section>
  );

  if (activeMode === 'live' && plan) {
    const hasUnassigned =
      plan.items.some((it) => !it.milestone || !milestoneSet.has(it.milestone)) ||
      tasks.some((t) => !t.milestoneId || !milestoneSet.has(t.milestoneId));

    const milestoneBuckets = [
      ...plan.milestones.map((m) => ({ id: m.id, title: m.title, due: m.due })),
      ...(hasUnassigned ? [{ id: '_unassigned', title: lang === 'zh' ? '未归属里程碑 / 待排期' : 'Backlog / Unassigned', due: null }] : []),
    ];

    const stepFilters: Array<[StepFilter, string]> = [
      ['all', lang === 'zh' ? '全部状态' : 'All Steps'],
      ['working', lang === 'zh' ? '开发中' : 'Working'],
      ['review', lang === 'zh' ? '评审中' : 'Review'],
      ['verify', lang === 'zh' ? '待验收' : 'Verify'],
      ['queued', lang === 'zh' ? '排队中' : 'Queued'],
      ['blocked', lang === 'zh' ? '阻塞' : 'Blocked'],
      ['done', lang === 'zh' ? '已完成' : 'Done'],
    ];

    const visibleMilestones = selectedMsId
      ? milestoneBuckets.filter((m) => m.id === selectedMsId)
      : milestoneBuckets;

    const renderTaskRow = (task: Task, isIndented = false) => {
      const ownerInfo = resolveTaskOwner(task, paneHealth);
      const ownerPane = ownerInfo.name ? paneByName.get(ownerInfo.name) : undefined;
      const unmetDeps = (task.dependsOn ?? []).filter((depId) => taskById.get(depId)?.step !== 'done');
      const phaseTag = taskPhaseLabel(task, lang);
      const tone = stepDotTone(task.step);

      return (
        <div
          key={task.id}
          class={`live-task-row is-clickable tone-${tone} ${isIndented ? 'is-indented' : ''}`}
          onClick={() => onOpenTaskDossier?.(task)}
        >
          <span class={`live-step-dot tone-${tone}`} />
          <span class={`badge ${task.step}`}>#{task.id}</span>
          {phaseTag && <span class="badge">{phaseTag}</span>}
          <span class={`badge ${task.priority.toLowerCase()}`}>{task.priority}</span>
          <span class="live-task-title" title={task.title}>{task.title}</span>
          <span class="live-task-right">
            {unmetDeps.length > 0 && (
              <span class="badge queued" title={lang === 'zh' ? '等待前置任务完成' : 'Waiting on dependencies'}>
                {lang === 'zh'
                  ? `等 ${unmetDeps.map((d) => `#${d}`).join(',')}`
                  : `waits ${unmetDeps.map((d) => `#${d}`).join(',')}`}
              </span>
            )}
            <span class={`badge ${task.step}`}>{uiStep(lang, task.step)}</span>
            {ownerInfo.name ? (
              <button
                type="button"
                class={`agent-live-pill is-${ownerPane?.status ?? 'idle'}`}
                title={
                  ownerPane
                    ? `@${ownerInfo.name} · ${uiAgentStatus(lang, ownerPane.status)}`
                    : `@${ownerInfo.name}`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  if (ownerPane && onOpenAgentDossier) {
                    onOpenAgentDossier(ownerPane);
                  } else {
                    onOpenTaskDossier?.(task);
                  }
                }}
              >
                <i class={`agent-live-dot is-${ownerPane?.status ?? 'idle'}`} />
                <span>@{ownerInfo.name}</span>
                {ownerPane && <small>{uiAgentStatus(lang, ownerPane.status)}</small>}
              </button>
            ) : (
              <span class="badge unassigned">{lang === 'zh' ? '待分派' : 'Unassigned'}</span>
            )}
          </span>
        </div>
      );
    };

    return (
      <div class="scroll-page">
        {renderModeBar}

        {/* Goal Summary Banner */}
        <section class="hud-panel" style={{ flex: 'none', padding: '10px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span class="badge working">{lang === 'zh' ? '项目总目标' : 'GOAL'}</span>
            {editingGoal && onUpdateGoal ? (
              <form
                style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 280px' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  setSavingGoal(true);
                  void onUpdateGoal(goalDraft.trim()).finally(() => {
                    setSavingGoal(false);
                    setEditingGoal(false);
                  });
                }}
              >
                <input
                  class="hud-search-input"
                  style={{ flex: 1, minWidth: '180px' }}
                  value={goalDraft}
                  disabled={savingGoal}
                  placeholder={lang === 'zh' ? '输入项目目标（将写入配置 .tmpa/config.json）' : 'Enter project goal (saved to .tmpa/config.json)'}
                  onInput={(e) => setGoalDraft((e.target as HTMLInputElement).value)}
                />
                <button type="submit" class="btn primary" disabled={savingGoal}>
                  {lang === 'zh' ? '保存' : 'Save'}
                </button>
                <button type="button" class="btn" disabled={savingGoal} onClick={() => setEditingGoal(false)}>
                  {lang === 'zh' ? '取消' : 'Cancel'}
                </button>
              </form>
            ) : (
              <>
                <strong style={{ fontSize: '13px', color: 'var(--text-primary)' }}>
                  {plan.goal || uiT(lang, 'noGoal')}
                </strong>
                {onUpdateGoal && (
                  <button
                    type="button"
                    class="btn"
                    style={{ padding: '2px 8px', fontSize: '11px' }}
                    onClick={() => {
                      setGoalDraft(plan.goal ?? '');
                      setEditingGoal(true);
                    }}
                  >
                    {lang === 'zh' ? '编辑目标' : 'Edit Goal'}
                  </button>
                )}
              </>
            )}
            <small style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
              {lang === 'zh'
                ? `${plan.items.length} 功能点 · ${tasks.length} 计划任务 · ${paneHealth.filter((p) => p.status === 'working').length} Agent 运行中`
                : `${plan.items.length} features · ${tasks.length} tasks · ${paneHealth.filter((p) => p.status === 'working').length} working`}
            </small>
          </div>
        </section>

        {/* Live Milestone Progress Cards (D8: full-item progress) */}
        <section class="node-timeline-row">
          {(() => {
            const msSummary = computeMilestoneProgress(plan.milestones, plan.items, tasks, {
              currentMilestone: plan.currentMilestone ?? null,
              nodePlan: nodePlan ?? null,
            });
            const summaryById = new Map(msSummary.rows.map((r) => [r.id, r]));
            return milestoneBuckets.map((ms) => {
              const msTasks = tasks.filter((t) =>
                ms.id === '_unassigned' ? !t.milestoneId || !milestoneSet.has(t.milestoneId) : t.milestoneId === ms.id,
              );
              const msItems = plan.items.filter((it) =>
                ms.id === '_unassigned' ? !it.milestone || !milestoneSet.has(it.milestone) : it.milestone === ms.id,
              );
              const calc = summaryById.get(ms.id);
              const total = calc ? calc.total : msItems.length > 0 ? msItems.length : msTasks.length;
              const done = calc
                ? calc.done
                : msItems.length > 0
                ? msItems.filter((it) => it.status === 'done').length
                : msTasks.filter((t) => t.step === 'done').length;
              const working = msTasks.filter((t) => t.step === 'working' || t.step === 'dispatched').length;
              const reviewing = msTasks.filter((t) => t.step === 'delivered' || t.step === 'in_review' || t.step === 'verify').length;
              const queued = msTasks.filter((t) => t.step === 'queued').length;
              const blocked = msTasks.filter((t) => t.step === 'blocked').length;
              const pct = calc ? calc.pct : total > 0 ? Math.round((done / total) * 100) : 0;
              const isDone = total > 0 && done >= total;
              const isSel = selectedMsId === ms.id;
              return (
                <button
                  key={ms.id}
                  type="button"
                  class={`node-tl-card ${isSel ? 'is-sel' : ''} ${isDone ? 'is-done' : working + reviewing > 0 || calc?.status === 'in_progress' ? 'is-cur' : ''}`}
                  onClick={() => setSelectedMsId((prev) => (prev === ms.id ? null : ms.id))}
                >
                  <div class="task-card-top">
                    <b>{ms.title}</b>
                    <span class={`badge ${isDone ? 'done' : working + reviewing > 0 || calc?.status === 'in_progress' ? 'working' : ''}`}>
                      {done}/{total} · {pct}%
                    </span>
                  </div>
                  <div class="progress-track" style={{ margin: '6px 0' }}>
                    <div class="progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                    <span>{lang === 'zh' ? `${msItems.length} 功能` : `${msItems.length} feat`}</span>
                    {working > 0 && <span style={{ color: 'var(--ok)' }}>{lang === 'zh' ? `${working} 执行` : `${working} run`}</span>}
                    {reviewing > 0 && <span style={{ color: 'var(--warn)' }}>{lang === 'zh' ? `${reviewing} 审/验` : `${reviewing} rev`}</span>}
                    {queued > 0 && <span>{lang === 'zh' ? `${queued} 排队` : `${queued} q`}</span>}
                    {blocked > 0 && <span style={{ color: 'var(--danger)' }}>{lang === 'zh' ? `${blocked} 阻塞` : `${blocked} blk`}</span>}
                  </div>
                </button>
              );
            });
          })()}
        </section>

        {/* Step Filter Bar */}
        <section class="filter-bar">
          <div class="seg-row">
            {stepFilters.map(([k, label]) => (
              <button
                key={k}
                type="button"
                class={`fx-chip ${stepFilter === k ? 'is-active' : ''}`}
                onClick={() => setStepFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
          {selectedMsId && (
            <button type="button" class="btn" style={{ marginLeft: 'auto' }} onClick={() => setSelectedMsId(null)}>
              {lang === 'zh' ? '显示全部里程碑' : 'All Milestones'}
            </button>
          )}
        </section>

        {/* Milestone -> Feature -> Linked Tasks Tree */}
        {visibleMilestones.map((ms) => {
          const msItems = plan.items.filter((it) =>
            ms.id === '_unassigned' ? !it.milestone || !milestoneSet.has(it.milestone) : it.milestone === ms.id,
          );
          const msTasks = tasks.filter((t) =>
            ms.id === '_unassigned' ? !t.milestoneId || !milestoneSet.has(t.milestoneId) : t.milestoneId === ms.id,
          );
          const featureNodes = msItems.map((item) => {
            const linked = taskIndex.byItemId.get(item.id) ?? [];
            const filtered = linked.filter((lt) => matchesPlanStepFilter(lt.step, stepFilter));
            const derived = derivePlanItemDisplayStatus(item, linked);
            return { item, linked, filtered, derived };
          });
          const unlinkedTasks = msTasks
            .filter((t) => !taskIndex.claimedTaskIds.has(t.id))
            .filter((t) => matchesPlanStepFilter(t.step, stepFilter));

          const visibleFeatureNodes = featureNodes.filter(({ linked, filtered, derived }) =>
            matchesFeatureStepFilter(linked, filtered, derived.status, stepFilter),
          );

          if (visibleFeatureNodes.length === 0 && unlinkedTasks.length === 0) {
            return null;
          }

          return (
            <section key={ms.id} class="hud-panel" style={{ flex: 'none' }}>
              <div class="panel-head">
                <span>{ms.title}</span>
                <small>
                  {lang === 'zh'
                    ? `${msItems.length} 功能点 · ${msTasks.filter((t) => t.step === 'done').length}/${msTasks.length} 任务完成`
                    : `${msItems.length} features · ${msTasks.filter((t) => t.step === 'done').length}/${msTasks.length} tasks done`}
                </small>
              </div>
              <div class="panel-body" style={{ gap: '10px' }}>
                {visibleFeatureNodes.map(({ item, linked, filtered, derived }) => {
                  const statusLabel =
                    derived.status === 'done'
                      ? lang === 'zh' ? '已完成' : 'DONE'
                      : derived.status === 'uncompiled'
                      ? lang === 'zh' ? '未拆任务' : 'UNCOMPILED'
                      : uiStep(lang, derived.status);
                  const badgeTone =
                    derived.status === 'done'
                      ? 'done'
                      : derived.status === 'uncompiled'
                      ? 'warn'
                      : derived.status;
                  const rowsToRender = stepFilter === 'all' ? linked : filtered;

                  return (
                    <div key={item.id} class="feature-plan-group">
                      <div class="feature-plan-head">
                        <span class={`badge ${item.priority.toLowerCase()}`}>{item.id} · {item.priority}</span>
                        <span class="feature-plan-title">{item.title}</span>
                        {(item.dependsOn ?? []).map((depPlanId) => {
                          const depItem = itemById.get(depPlanId);
                          const depDone = depItem
                            ? derivePlanItemDisplayStatus(depItem, taskIndex.byItemId.get(depItem.id) ?? []).status === 'done'
                            : false;
                          return (
                            <span key={depPlanId} class={`badge ${depDone ? 'done' : 'queued'}`}>
                              {lang === 'zh' ? `依赖 ${depPlanId}${depDone ? ' ✓' : ''}` : `dep ${depPlanId}${depDone ? ' ✓' : ''}`}
                            </span>
                          );
                        })}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginLeft: 'auto' }}>
                          {derived.totalCount > 0 && (
                            <span class="badge">
                              {derived.doneCount}/{derived.totalCount} {lang === 'zh' ? '任务' : 'tasks'}
                            </span>
                          )}
                          <span class={`badge ${badgeTone}`}>{statusLabel}</span>
                        </div>
                      </div>
                      {rowsToRender.length > 0 ? (
                        <div class="feature-plan-tasks">
                          {rowsToRender.map((t) => renderTaskRow(t, true))}
                        </div>
                      ) : shouldShowUncompiledHint(item, linked, derived.status) ? (
                        <div class="feature-plan-empty">
                          {lang === 'zh'
                            ? '尚未编译为可执行任务，请运行 tmpa_plan_compile'
                            : 'No tasks compiled yet — run tmpa_plan_compile'}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {unlinkedTasks.length > 0 && (
                  <div class="feature-plan-group">
                    <div class="feature-plan-head">
                      <span class="badge working">{lang === 'zh' ? '里程碑门禁 / 独立任务' : 'Milestone / Standalone'}</span>
                      <span class="feature-plan-title">
                        {lang === 'zh' ? `${ms.title} 集成验收与专项任务` : `${ms.title} milestone gates & tasks`}
                      </span>
                      <span class="badge" style={{ marginLeft: 'auto' }}>{unlinkedTasks.length}</span>
                    </div>
                    <div class="feature-plan-tasks">
                      {unlinkedTasks.map((t) => renderTaskRow(t, true))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  // Fallback / Alignment Matrix Mode (nodePlan)
  if (!nodePlan) return null;
  const activeNode = nodePlan.nodes.find((n) => n.id === selectedNodeId) ?? nodePlan.nodes[0];
  const scopeNodes = allNodes ? nodePlan.nodes : [activeNode];
  const targetNames = nodePlan.targetNames;

  const toggleExpand = (id: string) => {
    setExpandedRows((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCheck = async (rowId: string, checked: boolean) => {
    setBusyRow(rowId);
    try {
      await onToggleCheck(rowId, checked);
    } finally {
      setBusyRow(null);
    }
  };

  const filters: Array<[AlignmentFilter, string]> = [
    ['all', uiT(lang, 'filterAll')],
    ['unaligned', uiT(lang, 'filterUnaligned')],
    ['sync', uiT(lang, 'filterSync')],
    ['doing', uiT(lang, 'filterDoing')],
    ['diff', uiT(lang, 'filterDiff')],
    ['future', uiT(lang, 'filterFuture')],
  ];

  return (
    <div class="scroll-page">
      {renderModeBar}

      {/* Now / Next Banner */}
      <section class="hud-panel" style={{ flex: 'none', padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '4px' }}>
          <span class="badge working">{uiT(lang, 'nowLabel')}</span>
          <strong style={{ fontSize: '13px', color: 'var(--text-primary)' }}>{nodePlan.now}</strong>
        </div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', fontSize: '12px', color: 'var(--text-dim)' }}>
          <span class="badge">{uiT(lang, 'nextLabel')}</span>
          <span>{nodePlan.next}</span>
          <small style={{ marginLeft: 'auto', fontFamily: 'var(--font-mono)' }}>{nodePlan.updatedAt}</small>
        </div>
      </section>

      {/* Horizontal Node Timeline Cards */}
      <section class="node-timeline-row">
        {nodePlan.nodes.map((node) => {
          const rows = node.sectors.flatMap((s) => s.rows);
          const doneRows = rows.filter((r) => r.status === 'done').length;
          const pct = rows.length ? Math.round((doneRows / rows.length) * 100) : 0;
          const isSelected = !allNodes && node.id === activeNode.id;
          return (
            <button
              key={node.id}
              type="button"
              class={`node-tl-card ${isSelected ? 'is-sel' : ''} ${node.status === 'done' ? 'is-done' : node.status === 'doing' ? 'is-cur' : ''}`}
              onClick={() => {
                setAllNodes(false);
                setSelectedNodeId(node.id);
              }}
            >
              <div class="task-card-top">
                <b>{node.name}</b>
                <span class={`badge ${node.status === 'done' ? 'done' : node.status === 'doing' ? 'working' : ''}`}>
                  {uiPlanStatus(lang, node.status)}
                </span>
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-dim)', marginBottom: '6px' }}>{node.subtitle}</div>
              <div class="progress-track" style={{ marginBottom: '6px' }}>
                <div class="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                {targetNames.map((tName) => {
                  const tDone = rows.filter((r) => isTargetDone(r.targets[tName])).length;
                  return (
                    <span key={tName}>
                      {tName} {tDone}/{rows.length}
                    </span>
                  );
                })}
              </div>
            </button>
          );
        })}
      </section>

      {/* Alignment Filters + All Nodes */}
      <section class="filter-bar">
        <div class="seg-row">
          {filters.map(([k, label]) => (
            <button
              key={k}
              type="button"
              class={`fx-chip ${alignFilter === k ? 'is-active' : ''}`}
              onClick={() => setAlignFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer', marginLeft: 'auto' }}>
          <input type="checkbox" checked={allNodes} onChange={(e) => setAllNodes((e.target as HTMLInputElement).checked)} />
          <span>{uiT(lang, 'allNodesLabel')}</span>
        </label>
      </section>

      {/* Sectors & Multi-Target Alignment Rows */}
      {scopeNodes.map((node) => (
        <div key={node.id} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {node.sectors.map((sec) => {
            const visibleRows = sec.rows.filter((r) => matchesAlignmentFilter(r, targetNames, alignFilter));
            if (visibleRows.length === 0) return null;
            return (
              <section key={`${node.id}-${sec.name}`} class="hud-panel" style={{ flex: 'none' }}>
                <div class="panel-head">
                  <span>
                    {allNodes ? `${node.name} · ` : ''}
                    {sec.name}
                  </span>
                  <small>{visibleRows.length} items</small>
                </div>
                <div class="panel-body" style={{ gap: '6px' }}>
                  {visibleRows.map((row) => {
                    const isOpen = Boolean(expandedRows[row.id]);
                    const checkRec = planChecks[row.id];
                    return (
                      <div key={row.id} class={`align-row ${isOpen ? 'is-open' : ''}`}>
                        <div class="align-row-main" onClick={() => toggleExpand(row.id)}>
                          <span class="badge working" style={{ flexShrink: 0 }}>{row.id}</span>
                          <span class="align-row-title">{row.title}</span>
                          {row.priority && <span class={`badge ${row.priority.toLowerCase()}`}>{row.priority}</span>}
                          <div class="align-targets">
                            {targetNames.map((tName) => {
                              const st = row.targets[tName];
                              if (!st) return null;
                              return (
                                <span key={tName} class={`badge ${targetChipClass(st)}`}>
                                  {tName}: {st.version || st.state}
                                </span>
                              );
                            })}
                          </div>
                          {checkRec?.checked && <span class="badge done">✓</span>}
                        </div>

                        {isOpen && (
                          <div class="align-row-exp">
                            {row.testHint && (
                              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '8px' }}>
                                <b style={{ color: 'var(--accent-bright)' }}>{uiT(lang, 'howToTest')}:</b> {row.testHint}
                              </div>
                            )}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '12px' }}>
                                <input
                                  type="checkbox"
                                  disabled={busyRow === row.id}
                                  checked={Boolean(checkRec?.checked)}
                                  onChange={(e) => void handleCheck(row.id, (e.target as HTMLInputElement).checked)}
                                />
                                <span>{uiT(lang, 'markAligned')}</span>
                              </label>
                              {checkRec?.checked && (
                                <small style={{ fontFamily: 'var(--font-mono)', color: 'var(--ok)' }}>
                                  {uiT(lang, 'verifiedBy')} {checkRec.by}
                                </small>
                              )}
                            </div>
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
      ))}
    </div>
  );
}
