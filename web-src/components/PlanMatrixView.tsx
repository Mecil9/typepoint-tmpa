import { useMemo, useState } from 'preact/hooks';
import type {
  FeatureMatrix,
  Language,
  PaneHealthRow,
  Plan,
  Priority,
  Task,
  WorkflowGateKey,
  WorkflowGatesReport,
} from '../../src/types.js';
import { uiAgentStatus, uiStep, uiT } from '../lib/i18n.js';
import {
  derivePlanItemDisplayStatus,
  indexPlanItemTasks,
  resolveTaskOwner,
  taskPhaseLabel,
} from '../lib/taskLinkage.js';

interface PlanMatrixViewProps {
  plan: Plan;
  matrix: FeatureMatrix;
  workflowGates?: WorkflowGatesReport;
  tasks?: Task[];
  paneHealth?: PaneHealthRow[];
  lang: Language;
  onOpenTaskDossier?: (task: Task) => void;
  onOpenAgentDossier?: (agent: PaneHealthRow) => void;
}

const GATE_LABELS: Record<WorkflowGateKey, { zh: string; en: string }> = {
  project_init: { zh: '1. 建库立项', en: '1. Project Init' },
  prd_ready: { zh: '2. PRD 文档', en: '2. PRD Doc' },
  arch_ready: { zh: '3. 系统架构图', en: '3. Architecture' },
  features_ready: { zh: '4. V1 功能点', en: '4. V1 Features' },
  team_staffed: { zh: '5. 子代理分工', en: '5. Subagent Roster' },
  tasks_compiled: { zh: '6. 计划任务 DAG', en: '6. Compiled Tasks' },
};

export function PlanMatrixView({
  plan,
  matrix,
  workflowGates,
  tasks = [],
  paneHealth = [],
  lang,
  onOpenTaskDossier,
  onOpenAgentDossier,
}: PlanMatrixViewProps) {
  const [filterMs, setFilterMs] = useState<string | null>(null);
  const [filterPri, setFilterPri] = useState<Priority | null>(null);
  const [search, setSearch] = useState('');

  const paneByName = new Map(paneHealth.map((p) => [p.name, p]));
  const itemById = new Map(plan.items.map((it) => [it.id, it]));
  const taskIndex = useMemo(() => indexPlanItemTasks(plan.items, tasks), [plan.items, tasks]);

  const q = search.trim().toLowerCase();
  const visibleItems = plan.items.filter((item) => {
    const msKey = item.milestone ?? '_unassigned';
    if (filterMs && msKey !== filterMs) return false;
    if (filterPri && item.priority !== filterPri) return false;
    if (q && !`${item.id} ${item.title} ${item.source ?? ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const toggleCell = (msId: string, pri: Priority) => {
    if (filterMs === msId && filterPri === pri) {
      setFilterMs(null);
      setFilterPri(null);
    } else {
      setFilterMs(msId);
      setFilterPri(pri);
    }
  };

  // Group items into feature-node grid by milestone/domain
  const domainGroups = new Map<string, typeof plan.items>();
  for (const item of plan.items) {
    const ms = matrix.milestones.find((m) => m.id === item.milestone)?.title ?? '_unassigned';
    const arr = domainGroups.get(ms) ?? [];
    arr.push(item);
    domainGroups.set(ms, arr);
  }

  return (
    <div class="scroll-page">
      {workflowGates && (
        <section class="workflow-gates-strip" aria-label="Workflow Gates">
          <div class="workflow-gates-head">
            <b>
              {lang === 'zh' ? '立项六步强制门禁（按序推进，禁止跳步派单）' : '6-Gate Kickoff & Delivery Flow'}
            </b>
            {workflowGates.uncompiledPlanItemIds.length > 0 ? (
              <span class="badge warn">
                {lang === 'zh'
                  ? `有 ${workflowGates.uncompiledPlanItemIds.length} 个功能点尚未编译为子代理可认领任务`
                  : `${workflowGates.uncompiledPlanItemIds.length} feature(s) pending compile`}
              </span>
            ) : workflowGates.readyForExecution ? (
              <span class="badge done">
                {lang === 'zh' ? '6/6 门禁就绪 · 可按 DAG 认领执行' : '6/6 Ready for Execution'}
              </span>
            ) : null}
          </div>
          <div class="workflow-gates-grid">
            {workflowGates.gates.map((g, idx) => {
              const firstPendingIdx = workflowGates.gates.findIndex((x) => !x.done);
              const isNext = !g.done && idx === firstPendingIdx;
              const label = GATE_LABELS[g.key]?.[lang] ?? g.key;
              return (
                <div
                  key={g.key}
                  class={`workflow-gate-pill ${g.done ? 'is-done' : isNext ? 'is-next' : ''}`}
                  title={g.detail}
                >
                  <span class="workflow-gate-title">
                    {g.done ? '✓' : isNext ? '▸' : '○'} {label}
                  </span>
                  <small class="workflow-gate-detail">{g.detail}</small>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <div class="split-2col">
        {/* Left: Stage x Priority Heatmap Matrix */}
        <section class="hud-panel" style={{ flex: 'none' }}>
          <div class="panel-head">
            <span>{uiT(lang, 'matrixTitle')}</span>
            <small>{plan.goal || uiT(lang, 'noGoal')}</small>
          </div>
          <div class="panel-body">
            <table class="matrix-table">
              <thead>
                <tr>
                  <th>{uiT(lang, 'colMilestone')}</th>
                  {matrix.priorities.map((p) => (
                    <th key={p}>{p}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.milestones.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{m.title}</div>
                      {m.due && (
                        <small style={{ color: 'var(--text-muted)' }}>
                          {uiT(lang, 'duePrefix')} {m.due}
                        </small>
                      )}
                    </td>
                    {matrix.priorities.map((p) => {
                      const cell = matrix.cells.find((c) => c.milestoneId === m.id && c.priority === p);
                      if (!cell || cell.total === 0) {
                        return <td key={p} style={{ color: 'var(--text-muted)' }}>·</td>;
                      }
                      const isOn = filterMs === m.id && filterPri === p;
                      return (
                        <td key={p}>
                          <button type="button" class={`matrix-cell-btn ${isOn ? 'on' : ''}`} onClick={() => toggleCell(m.id, p)}>
                            {cell.done}/{cell.total}
                            {cell.inProgress > 0 ? ` · ${cell.inProgress} ${uiT(lang, 'wipSuffix')}` : ''}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right: Feature Node Micro-Grid */}
        <section class="hud-panel" style={{ flex: 'none' }}>
          <div class="panel-head">
            <span>{uiT(lang, 'featureNodes')}</span>
            <small>{plan.items.length} total</small>
          </div>
          <div class="panel-body">
            {Array.from(domainGroups.entries()).map(([dom, items]) => (
              <div key={dom} class="micro-grid-row">
                <span class="micro-domain">{dom}</span>
                <div class="micro-dots">
                  {items.map((it) => {
                    const linked = taskIndex.byItemId.get(it.id) ?? [];
                    const derived = derivePlanItemDisplayStatus(it, linked);
                    return (
                      <button
                        key={it.id}
                        type="button"
                        class={`micro-dot ${derived.status} ${it.priority === 'P0' ? 'is-p0' : ''}`}
                        title={`${it.id} (${it.priority}) · ${it.title}`}
                        onClick={() => setSearch(it.id)}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Filtered Plan Item List */}
      <section class="hud-panel is-grow-panel">
        <div class="panel-head" style={{ gap: '10px', flexWrap: 'wrap' }}>
          <span>{uiT(lang, 'planItems')}</span>
          <input
            class="hud-search-input"
            value={search}
            onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
            placeholder={uiT(lang, 'searchPlaceholder')}
          />
          {(filterMs || filterPri || search) && (
            <button
              type="button"
              class="btn"
              onClick={() => {
                setFilterMs(null);
                setFilterPri(null);
                setSearch('');
              }}
            >
              {uiT(lang, 'clearFilters')}
            </button>
          )}
          <small style={{ marginLeft: 'auto' }}>
            {visibleItems.length} / {plan.items.length}
            {filterMs || filterPri ? ` ${uiT(lang, 'filteredTag')}` : ''}
          </small>
        </div>
        <div class="panel-body">
          {visibleItems.map((item) => {
            const linked = taskIndex.byItemId.get(item.id) ?? [];
            const derived = derivePlanItemDisplayStatus(item, linked);
            const primaryTask = linked.find((t) => t.id === item.taskId || t.planItemId === item.id || t.externalId?.endsWith(':dev')) ?? linked[0];
            const primaryOwner = primaryTask ? resolveTaskOwner(primaryTask, paneHealth) : { name: null, role: null };
            const ownerPane = primaryOwner.name ? paneByName.get(primaryOwner.name) : undefined;

            const statusBadgeLabel =
              derived.status === 'done'
                ? lang === 'zh' ? '已完成' : 'DONE'
                : derived.status === 'uncompiled'
                ? lang === 'zh' ? '未拆任务' : 'Uncompiled'
                : uiStep(lang, derived.status);
            const statusBadgeClass =
              derived.status === 'done'
                ? 'done'
                : derived.status === 'uncompiled'
                ? 'warn'
                : derived.status;

            return (
              <div key={item.id} class="task-card">
                <div class="task-card-top">
                  <span class={`badge ${item.priority.toLowerCase()}`}>
                    {item.id} · {item.priority}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                    {(item.dependsOn ?? []).map((depId) => {
                      const depItem = itemById.get(depId);
                      const depDone = depItem
                        ? derivePlanItemDisplayStatus(depItem, taskIndex.byItemId.get(depItem.id) ?? []).status === 'done'
                        : false;
                      return (
                        <span key={depId} class={`badge ${depDone ? 'done' : 'queued'}`}>
                          {lang === 'zh' ? `依赖 ${depId}${depDone ? ' ✓' : ''}` : `dep ${depId}${depDone ? ' ✓' : ''}`}
                        </span>
                      );
                    })}
                    {primaryTask ? (
                      <button
                        type="button"
                        class={`badge ${primaryTask.step} is-clickable`}
                        onClick={() => onOpenTaskDossier?.(primaryTask)}
                      >
                        #{primaryTask.id} · {uiStep(lang, primaryTask.step)}
                      </button>
                    ) : null}
                    <span class={`badge ${statusBadgeClass}`}>
                      {statusBadgeLabel}
                    </span>
                  </div>
                </div>
                <div style={{ fontWeight: 500 }}>{item.title}</div>
                <div class="feature-links-row">
                  {linked.map((lt) => {
                    const phase = taskPhaseLabel(lt, lang);
                    const ltOwner = resolveTaskOwner(lt, paneHealth);
                    return (
                      <button
                        key={lt.id}
                        type="button"
                        class="agent-queued-chip"
                        title={lt.title}
                        onClick={() => onOpenTaskDossier?.(lt)}
                      >
                        {phase ? `${phase} ` : ''}#{lt.id} · {uiStep(lang, lt.step)}
                        {ltOwner.name ? ` · @${ltOwner.name}` : ''}
                      </button>
                    );
                  })}
                  {primaryOwner.name && (
                    <button
                      type="button"
                      class={`agent-live-pill is-${ownerPane?.status ?? 'idle'}`}
                      style={{ marginLeft: 'auto' }}
                      onClick={() => {
                        if (ownerPane && onOpenAgentDossier) onOpenAgentDossier(ownerPane);
                        else if (primaryTask) onOpenTaskDossier?.(primaryTask);
                      }}
                    >
                      <i class={`agent-live-dot is-${ownerPane?.status ?? 'idle'}`} />
                      <span>@{primaryOwner.name}</span>
                      {ownerPane && <small>{uiAgentStatus(lang, ownerPane.status)}</small>}
                    </button>
                  )}
                </div>
                {item.source && <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{item.source}</small>}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
