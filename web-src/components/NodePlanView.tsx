import { useState } from 'preact/hooks';
import type { Language, NodePlanOverview, NodePlanRow, PlanCheckRecord, TargetStatus } from '../../src/types.js';
import { uiPlanStatus, uiT } from '../lib/i18n.js';

interface NodePlanViewProps {
  nodePlan?: NodePlanOverview | null;
  planChecks: Record<string, PlanCheckRecord>;
  lang: Language;
  onToggleCheck: (rowId: string, checked: boolean) => Promise<void>;
}

type AlignmentFilter = 'all' | 'unaligned' | 'sync' | 'doing' | 'future' | 'diff';

function isTargetDone(t?: TargetStatus): boolean {
  return Boolean(t && (t.state === 'done' || t.state === 'synced' || t.state === 'diff' || t.state === 'only'));
}

function matchesFilter(row: NodePlanRow, targetNames: string[], filter: AlignmentFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'doing') return row.status === 'doing' || Object.values(row.targets).some((t) => t.state === 'doing' || t.state === 'testing');
  if (filter === 'future') return row.status === 'future' || Object.values(row.targets).some((t) => t.state === 'future');
  if (filter === 'diff') return Object.values(row.targets).some((t) => t.state === 'diff');
  if (filter === 'sync') {
    const t0 = targetNames[0] ? row.targets[targetNames[0]] : undefined;
    const t1 = targetNames[1] ? row.targets[targetNames[1]] : undefined;
    return Boolean(t0?.state === 'done' && t1 && !isTargetDone(t1));
  }
  // unaligned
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

export function NodePlanView({ nodePlan, planChecks, lang, onToggleCheck }: NodePlanViewProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<string>(nodePlan?.currentNodeId ?? nodePlan?.nodes[0]?.id ?? '');
  const [allNodes, setAllNodes] = useState(false);
  const [filter, setFilter] = useState<AlignmentFilter>('all');
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [busyRow, setBusyRow] = useState<string | null>(null);

  if (!nodePlan || nodePlan.nodes.length === 0) {
    return (
      <div class="scroll-page">
        <div class="hud-panel" style={{ padding: '24px', color: 'var(--text-dim)' }}>
          {uiT(lang, 'noGoal')}
        </div>
      </div>
    );
  }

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
              class={`fx-chip ${filter === k ? 'is-active' : ''}`}
              onClick={() => setFilter(k)}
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
            const visibleRows = sec.rows.filter((r) => matchesFilter(r, targetNames, filter));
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
