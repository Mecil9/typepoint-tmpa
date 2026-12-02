import { useState } from 'preact/hooks';
import type { FeatureMatrix, Language, Plan, Priority } from '../../src/types.js';
import { uiPlanStatus, uiT } from '../lib/i18n.js';

interface PlanMatrixViewProps {
  plan: Plan;
  matrix: FeatureMatrix;
  lang: Language;
}

export function PlanMatrixView({ plan, matrix, lang }: PlanMatrixViewProps) {
  const [filterMs, setFilterMs] = useState<string | null>(null);
  const [filterPri, setFilterPri] = useState<Priority | null>(null);
  const [search, setSearch] = useState('');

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
                  {items.map((it) => (
                    <button
                      key={it.id}
                      type="button"
                      class={`micro-dot ${it.status} ${it.priority === 'P0' ? 'is-p0' : ''}`}
                      title={`${it.id} (${it.priority}) · ${it.title}`}
                      onClick={() => setSearch(it.id)}
                    />
                  ))}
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
          {visibleItems.map((item) => (
            <div key={item.id} class="task-card">
              <div class="task-card-top">
                <span class={`badge ${item.priority.toLowerCase()}`}>
                  {item.id} · {item.priority}
                </span>
                <span class={`badge ${item.status === 'done' ? 'done' : item.status === 'in_progress' ? 'working' : ''}`}>
                  {uiPlanStatus(lang, item.status)}
                </span>
              </div>
              <div style={{ fontWeight: 500 }}>{item.title}</div>
              {item.source && <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{item.source}</small>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
