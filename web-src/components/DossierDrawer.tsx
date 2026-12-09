import { useEffect, useState } from 'preact/hooks';
import { formatShortSessionId } from '../../src/core/homeMetrics.js';
import type {
  Event,
  FieldTestCard,
  IssueRecord,
  KbDocRecord,
  Language,
  PaneHealthRow,
  PlanItem,
  Task,
  VerifyItem,
} from '../../src/types.js';
import type { GitCommitDetail } from '../lib/api.js';
import { uiAgentStatus, uiEventKind, uiIssueStatus, uiStep, uiT, uiVerifyMeta } from '../lib/i18n.js';

export type DossierEntity =
  | {
      kind: 'agent';
      agent: PaneHealthRow;
      tasks: Task[];
      queuedTasks?: Task[];
      doneTasks?: Task[];
      events: Event[];
    }
  | {
      kind: 'task';
      task: Task;
      events: Event[];
      planItem?: PlanItem | null;
      depTasks?: Task[];
      ownerPane?: PaneHealthRow | null;
    }
  | { kind: 'verify'; item: VerifyItem; task?: Task; events: Event[]; queueIndex: number; queueTotal: number }
  | { kind: 'fieldTest'; card: FieldTestCard }
  | { kind: 'issue'; issue: IssueRecord }
  | { kind: 'kb'; doc: KbDocRecord }
  | { kind: 'commit'; detail: GitCommitDetail };

interface DossierDrawerProps {
  entity: DossierEntity | null;
  lang: Language;
  onClose: () => void;
  onAskLead: (prefill: string) => void;
  onVerifySubmit?: (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => Promise<void>;
  onToggleFieldTestStep?: (cardId: string, stepIndex: number, checked: boolean) => Promise<void>;
  onSubmitFieldTestResult?: (cardId: string, decision: 'passed' | 'failed' | 'pending', note?: string) => Promise<void>;
  onSelectTask?: (task: Task) => void;
  onSelectAgent?: (agent: PaneHealthRow) => void;
  onSelectTaskId?: (taskId: number) => void;
  onSelectKbDoc?: (kbDocId: string) => void;
}

export function DossierDrawer({
  entity,
  lang,
  onClose,
  onAskLead,
  onVerifySubmit,
  onToggleFieldTestStep,
  onSubmitFieldTestResult,
  onSelectTask,
  onSelectAgent,
  onSelectTaskId,
  onSelectKbDoc,
}: DossierDrawerProps) {
  const [verifyNote, setVerifyNote] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);

  const verifyItemId = entity?.kind === 'verify' ? entity.item.id : null;
  const fieldCardId = entity?.kind === 'fieldTest' ? entity.card.id : null;
  useEffect(() => {
    setVerifyNote(entity?.kind === 'fieldTest' ? (entity.card.resultNote ?? '') : '');
    setVerifyBusy(false);
  }, [verifyItemId, fieldCardId]);

  if (!entity) return null;

  let title = uiT(lang, 'dossierTitle');
  let promptSeed = '';

  if (entity.kind === 'agent') {
    title = `@${entity.agent.name} · ${entity.agent.role}`;
    promptSeed = `Check status and workload for @${entity.agent.name}`;
  } else if (entity.kind === 'task') {
    title = `#${entity.task.id} · ${entity.task.title}`;
    promptSeed = `Review task #${entity.task.id}: ${entity.task.title}`;
  } else if (entity.kind === 'verify') {
    title = entity.item.title;
    promptSeed = `Verify #${entity.item.id}${entity.task ? ` (Task #${entity.task.id})` : ''}: ${entity.item.title}`;
  } else if (entity.kind === 'fieldTest') {
    title = entity.card.title;
    promptSeed = `Follow up on field test card "${entity.card.title}" (${entity.card.id})`;
  } else if (entity.kind === 'issue') {
    title = `${entity.issue.id} · ${entity.issue.title}`;
    promptSeed = `Follow up on issue ${entity.issue.id}: ${entity.issue.title}`;
  } else if (entity.kind === 'kb') {
    title = `${entity.doc.id} · ${entity.doc.title}`;
    promptSeed = `Summarize details and dependencies for ${entity.doc.id} (${entity.doc.path})`;
  } else if (entity.kind === 'commit') {
    title = `${entity.detail.sha.slice(0, 8)} · ${entity.detail.subject}`;
    promptSeed = `Inspect changes in commit ${entity.detail.sha.slice(0, 8)}: ${entity.detail.subject}`;
  }

  const handleVerifyDecision = async (decision: 'pass' | 'reject' | 'skip') => {
    if (entity.kind !== 'verify' || !onVerifySubmit || verifyBusy) return;
    setVerifyBusy(true);
    try {
      await onVerifySubmit(entity.item.id, decision, verifyNote.trim() || undefined);
      setVerifyNote('');
      onClose();
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleFieldTestDecision = async (decision: 'passed' | 'failed' | 'pending') => {
    if (entity.kind !== 'fieldTest' || !onSubmitFieldTestResult || verifyBusy) return;
    setVerifyBusy(true);
    try {
      await onSubmitFieldTestResult(entity.card.id, decision, verifyNote.trim());
      if (decision !== 'pending') {
        setVerifyNote('');
        onClose();
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  const renderInlineCode = (text: string) => {
    const parts = text.split(/(`[^`]+`)/g);
    return parts.map((part, idx) =>
      part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
        <code
          key={idx}
          style={{
            padding: '1px 5px',
            borderRadius: '4px',
            background: 'rgba(148, 163, 184, 0.16)',
            color: 'var(--accent-bright)',
            fontFamily: 'var(--font-mono)',
            fontSize: '12px',
          }}
        >
          {part.slice(1, -1)}
        </code>
      ) : (
        <span key={idx}>{part}</span>
      ),
    );
  };

  const verifyChangedFiles =
    entity.kind === 'verify'
      ? Array.from(new Set(entity.events.map((e) => e.file).filter((f): f is string => Boolean(f))))
      : [];

  return (
    <div class="dossier-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <aside class="dossier-drawer" aria-label={uiT(lang, 'dossierTitle')}>
        <div class="dossier-head">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '10px', color: 'var(--accent-bright)', letterSpacing: '0.1em' }}>
              {uiT(lang, 'dossierTitle').toUpperCase()}
            </div>
            <div class="dossier-title">{title}</div>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
            <button type="button" class="btn btn-hud" onClick={() => onAskLead(promptSeed)}>
              {uiT(lang, 'askLeadBtn')}
            </button>
            <button type="button" class="btn" onClick={onClose}>
              {uiT(lang, 'dossierClose')} ✕
            </button>
          </div>
        </div>

        <div class="dossier-body">
          {entity.kind === 'agent' && (
            <>
              <div class="dossier-meta">
                <span class={`badge ${entity.agent.status}`}>{uiAgentStatus(lang, entity.agent.status)}</span>
                <span class="badge">{entity.agent.kind}</span>
                <span class="badge">{entity.agent.runtime}</span>
                {entity.agent.model && <span class="badge">{entity.agent.model}</span>}
                {(() => {
                  const sid = formatShortSessionId(entity.agent.paneId);
                  return sid ? (
                    <span class="badge" title={sid.full}>
                      {uiT(lang, 'panePrefix')} {sid.short}
                    </span>
                  ) : null;
                })()}
              </div>
              {entity.agent.deliverable && (
                <div class="dossier-box">
                  <small>{uiT(lang, 'dossierDeliverable')}</small>
                  <div>{entity.agent.deliverable}</div>
                </div>
              )}
              {entity.agent.worktree && (
                <div class="dossier-box">
                  <small>{uiT(lang, 'dossierWorktree')}</small>
                  <code>{entity.agent.worktree}</code>
                </div>
              )}

              <div class="dossier-section">{uiT(lang, 'activeTasks')} ({entity.tasks.length})</div>
              {entity.tasks.map((t) => (
                <div
                  key={t.id}
                  class={`task-card ${onSelectTask ? 'is-clickable' : ''}`}
                  onClick={() => onSelectTask?.(t)}
                >
                  <div class="task-card-top">
                    <span class={`badge ${t.priority.toLowerCase()}`}>#{t.id} · {t.priority}</span>
                    <div style={{ display: 'flex', gap: '5px' }}>
                      {t.planItemId && <span class="badge">{t.planItemId}</span>}
                      <span class={`badge ${t.step}`}>{uiStep(lang, t.step)}</span>
                    </div>
                  </div>
                  <div>{t.title}</div>
                </div>
              ))}

              {(entity.queuedTasks?.length ?? 0) > 0 && (
                <>
                  <div class="dossier-section">
                    {lang === 'zh' ? '排队归属任务' : 'Queued Tasks'} ({entity.queuedTasks!.length})
                  </div>
                  {entity.queuedTasks!.map((t) => (
                    <div
                      key={t.id}
                      class={`task-card ${onSelectTask ? 'is-clickable' : ''}`}
                      onClick={() => onSelectTask?.(t)}
                    >
                      <div class="task-card-top">
                        <span class={`badge ${t.priority.toLowerCase()}`}>#{t.id} · {t.priority}</span>
                        <div style={{ display: 'flex', gap: '5px' }}>
                          {t.planItemId && <span class="badge">{t.planItemId}</span>}
                          {(t.dependsOn?.length ?? 0) > 0 && (
                            <span class="badge queued">
                              {lang === 'zh'
                                ? `等 ${t.dependsOn!.map((d) => `#${d}`).join(',')}`
                                : `deps ${t.dependsOn!.map((d) => `#${d}`).join(',')}`}
                            </span>
                          )}
                          <span class="badge queued">{uiStep(lang, t.step)}</span>
                        </div>
                      </div>
                      <div>{t.title}</div>
                    </div>
                  ))}
                </>
              )}

              {(entity.doneTasks?.length ?? 0) > 0 && (
                <>
                  <div class="dossier-section">
                    {lang === 'zh' ? '已完成任务' : 'Completed Tasks'} ({entity.doneTasks!.length})
                  </div>
                  {entity.doneTasks!.map((t) => (
                    <div
                      key={t.id}
                      class={`task-card ${onSelectTask ? 'is-clickable' : ''}`}
                      onClick={() => onSelectTask?.(t)}
                    >
                      <div class="task-card-top">
                        <span class="badge done">#{t.id} · {uiStep(lang, t.step)}</span>
                        {t.planItemId && <span class="badge">{t.planItemId}</span>}
                      </div>
                      <div>{t.title}</div>
                    </div>
                  ))}
                </>
              )}

              <div class="dossier-section">{uiT(lang, 'recentEvents')} ({entity.events.length})</div>
              {entity.events.slice(-8).reverse().map((e) => (
                <div key={e.n} class="event-line">
                  <span class={`badge ${e.kind}`}>{uiEventKind(lang, e.kind)}</span>
                  <div>{e.text}</div>
                </div>
              ))}
            </>
          )}

          {entity.kind === 'task' && (
            <>
              <div class="dossier-meta">
                <span class={`badge ${entity.task.priority.toLowerCase()}`}>{entity.task.priority}</span>
                <span class={`badge ${entity.task.step}`}>{uiStep(lang, entity.task.step)}</span>
                {entity.ownerPane && onSelectAgent ? (
                  <button
                    type="button"
                    class={`agent-live-pill is-${entity.ownerPane.status}`}
                    onClick={() => onSelectAgent(entity.ownerPane!)}
                  >
                    <i class={`agent-live-dot is-${entity.ownerPane.status}`} />
                    <span>@{entity.ownerPane.name}</span>
                    <small>{uiAgentStatus(lang, entity.ownerPane.status)}</small>
                  </button>
                ) : (
                  <span class="badge">{entity.task.agent ? `@${entity.task.agent}` : uiT(lang, 'unassigned')}</span>
                )}
                {entity.task.milestoneId && <span class="badge">{entity.task.milestoneId}</span>}
              </div>

              {entity.planItem && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '关联功能点' : 'Linked Feature'}</small>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '3px' }}>
                    <span class={`badge ${entity.planItem.priority.toLowerCase()}`}>{entity.planItem.id}</span>
                    <span>{entity.planItem.title}</span>
                  </div>
                </div>
              )}

              {(entity.depTasks?.length ?? 0) > 0 && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '前置任务依赖（点击查看）' : 'Task Dependencies'}</small>
                  <div class="dossier-meta" style={{ marginTop: '4px' }}>
                    {entity.depTasks!.map((dep) => (
                      <button
                        key={dep.id}
                        type="button"
                        class={`badge ${dep.step} ${onSelectTask ? 'is-clickable' : ''}`}
                        onClick={() => onSelectTask?.(dep)}
                      >
                        #{dep.id} · {uiStep(lang, dep.step)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {entity.task.worktreeBranch && (
                <div class="dossier-box">
                  <small>{uiT(lang, 'dossierWorktree')}</small>
                  <code>{entity.task.worktreeBranch}</code>
                </div>
              )}

              {entity.task.acceptanceCriteria && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '验收标准' : 'Acceptance Criteria'}</small>
                  <div class="dossier-summary-pre">{entity.task.acceptanceCriteria}</div>
                </div>
              )}
              <div class="dossier-section">{lang === 'zh' ? '状态流转历史' : 'History'}</div>
              {entity.task.history.map((h, i) => (
                <div key={i} class="event-line">
                  <span class={`badge ${h.step}`}>{uiStep(lang, h.step)}</span>
                  <div style={{ color: 'var(--text-dim)' }}>{h.by ? `@${h.by}` : 'system'}</div>
                </div>
              ))}
              <div class="dossier-section">{uiT(lang, 'recentEvents')}</div>
              {entity.events.slice(-8).reverse().map((e) => (
                <div key={e.n} class="event-line">
                  <span class={`badge ${e.kind}`}>{uiEventKind(lang, e.kind)}</span>
                  <div>
                    <strong style={{ color: 'var(--cyan)' }}>{e.who}</strong>: {e.text}
                  </div>
                </div>
              ))}
            </>
          )}

          {entity.kind === 'verify' && (
            <>
              <div class="dossier-meta">
                <span class="badge working">
                  {uiT(lang, 'verifyNow')} · {entity.queueIndex} / {entity.queueTotal}
                </span>
                <span class={`badge ${entity.item.urgency === 'high' ? 'p0' : 'p1'}`}>
                  {uiVerifyMeta(lang, entity.item.kind, entity.item.urgency)}
                </span>
                {entity.item.sourceAgent && <span class="badge">@{entity.item.sourceAgent}</span>}
                {entity.task && (
                  <>
                    <span class={`badge ${entity.task.priority.toLowerCase()}`}>
                      #{entity.task.id} · {entity.task.priority}
                    </span>
                    <span class={`badge ${entity.task.step}`}>{uiStep(lang, entity.task.step)}</span>
                  </>
                )}
              </div>

              <div class="dossier-box">
                <small>{lang === 'zh' ? '交付与验收摘要' : 'Verification Summary'}</small>
                <div class="dossier-summary-pre">{entity.item.summary}</div>
              </div>

              {entity.item.options && entity.item.options.length > 0 && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '预设意见（点击填入备注）' : 'Preset Options'}</small>
                  <div class="dossier-meta" style={{ marginTop: '4px' }}>
                    {entity.item.options.map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        class="btn-mono"
                        onClick={() => setVerifyNote(opt)}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {entity.task && (entity.task.worktreeBranch || entity.task.worktreePath) && (
                <div class="dossier-box">
                  <small>{uiT(lang, 'dossierWorktree')}</small>
                  <div>
                    {entity.task.worktreeBranch && <code>{entity.task.worktreeBranch}</code>}
                    {entity.task.worktreePath && (
                      <div style={{ marginTop: '3px', fontSize: '11px', color: 'var(--text-dim)', wordBreak: 'break-all' }}>
                        {entity.task.worktreePath}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {entity.task?.acceptanceCriteria && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '验收标准' : 'Acceptance Criteria'}</small>
                  <div class="dossier-summary-pre">{entity.task.acceptanceCriteria}</div>
                </div>
              )}

              {verifyChangedFiles.length > 0 && (
                <div class="dossier-box">
                  <small>{uiT(lang, 'dossierChangedFiles')}</small>
                  <div class="dossier-meta" style={{ marginTop: '4px' }}>
                    {verifyChangedFiles.map((f) => (
                      <code key={f} style={{ fontSize: '11px' }}>{f}</code>
                    ))}
                  </div>
                </div>
              )}

              {entity.events.length > 0 && (
                <>
                  <div class="dossier-section">{uiT(lang, 'recentEvents')} ({entity.events.length})</div>
                  {entity.events.slice(-10).reverse().map((e) => (
                    <div key={e.n} class="event-line">
                      <span class={`badge ${e.kind}`}>{uiEventKind(lang, e.kind)}</span>
                      <div>
                        <strong style={{ color: 'var(--cyan)' }}>@{e.who}</strong>: {e.text}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}

          {entity.kind === 'issue' && (
            <>
              <div class="dossier-meta">
                <span class={`badge ${entity.issue.severity === 'blocker' ? 'p0' : 'p1'}`}>
                  {entity.issue.severity.toUpperCase()}
                </span>
                <span class={`badge ${entity.issue.closed ? 'done' : 'working'}`}>{uiIssueStatus(lang, entity.issue.status)}</span>
                <span class="badge">{entity.issue.group}</span>
                {entity.issue.owner && <span class="badge">@{entity.issue.owner}</span>}
                {entity.issue.taskId != null && (
                  <button
                    type="button"
                    class={`badge ${onSelectTaskId ? 'is-clickable' : ''}`}
                    onClick={() => onSelectTaskId?.(entity.issue.taskId!)}
                  >
                    #{entity.issue.taskId}
                  </button>
                )}
                {entity.issue.kbDocId && (
                  <button
                    type="button"
                    class={`badge done ${onSelectKbDoc ? 'is-clickable' : ''}`}
                    onClick={() => onSelectKbDoc?.(entity.issue.kbDocId!)}
                  >
                    {lang === 'zh' ? `知识库 ${entity.issue.kbDocId}` : `KB ${entity.issue.kbDocId}`}
                  </button>
                )}
              </div>
              {entity.issue.foundAt && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '发现位置 / 环节' : 'Found At'}</small>
                  <div>{entity.issue.foundAt}</div>
                </div>
              )}
              <div class="dossier-box">
                <small>{uiT(lang, 'rootCause')}</small>
                <div class="dossier-summary-pre">{entity.issue.rootCause || 'Pending investigation'}</div>
              </div>
              <div class="dossier-box">
                <small>{uiT(lang, 'resolution')}</small>
                <div class="dossier-summary-pre">{entity.issue.resolution || '—'}</div>
              </div>
              {entity.issue.effect && (
                <div class="dossier-box">
                  <small>{lang === 'zh' ? '验证效果' : 'Verification Effect'}</small>
                  <div class="dossier-summary-pre" style={{ color: 'var(--ok)' }}>{entity.issue.effect}</div>
                </div>
              )}
              {entity.issue.refs.length > 0 && (
                <div class="dossier-meta" style={{ marginTop: '8px' }}>
                  {entity.issue.refs.map((r) => (
                    <span key={r} class="badge">{r}</span>
                  ))}
                </div>
              )}
            </>
          )}

          {entity.kind === 'kb' && (
            <>
              <div class="dossier-meta">
                <span class="badge working">{entity.doc.kind.toUpperCase()}</span>
                <span class="badge">{uiT(lang, 'kbCitationsCount')}: {entity.doc.citedCount}</span>
              </div>
              <div class="dossier-box">
                <small>Path</small>
                <code>{entity.doc.path}</code>
              </div>
              <div class="dossier-box">
                <small>Summary</small>
                <div>{entity.doc.summary}</div>
              </div>
              <div class="dossier-meta">
                {entity.doc.tags.map((tag) => (
                  <span key={tag} class="badge">#{tag}</span>
                ))}
                {entity.doc.refs.map((ref) => (
                  <span key={ref} class="badge working">→ {ref}</span>
                ))}
              </div>
            </>
          )}

          {entity.kind === 'fieldTest' && (() => {
            const card = entity.card;
            const checkedCount = card.steps.filter((s) => s.checked).length;
            const totalSteps = card.steps.length;
            const groupedSteps: Array<{ group: string; items: typeof card.steps }> = [];
            for (const step of card.steps) {
              const g = step.group || '';
              const last = groupedSteps.at(-1);
              if (last && last.group === g) last.items.push(step);
              else groupedSteps.push({ group: g, items: [step] });
            }
            const statusLabel =
              card.status === 'passed'
                ? lang === 'zh'
                  ? '已通过'
                  : 'PASSED'
                : card.status === 'failed'
                  ? lang === 'zh'
                    ? '有问题'
                    : 'FAILED'
                  : lang === 'zh'
                    ? '待实测'
                    : 'PENDING';
            const statusCls =
              card.status === 'passed' ? 'done' : card.status === 'failed' ? 'blocked' : 'working';

            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div class="dossier-meta">
                  <span class="badge working">{lang === 'zh' ? '实测卡' : 'TEST CARD'}</span>
                  <span class={`badge ${statusCls}`}>{statusLabel}</span>
                  {card.version && <span class="badge">{card.version}</span>}
                  <span class="badge" style={{ fontFamily: 'var(--font-mono)' }}>
                    {lang === 'zh' ? `已勾 ${checkedCount}/${totalSteps} 步` : `${checkedCount}/${totalSteps} steps`}
                  </span>
                </div>

                {card.intro && (
                  <div class="dossier-box" style={{ lineHeight: 1.65, color: 'var(--text-dim)', fontSize: '12.5px' }}>
                    {card.intro}
                  </div>
                )}

                {card.note && (
                  <div class="dossier-box" style={{ borderColor: 'rgba(56, 189, 248, 0.35)', fontSize: '12px', lineHeight: 1.55 }}>
                    <small>{lang === 'zh' ? '最新备注' : 'Note'}</small>
                    <div>{card.note}</div>
                  </div>
                )}

                {groupedSteps.map((grp, gIdx) => (
                  <div key={`${grp.group}-${gIdx}`} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {grp.group && (
                      <div
                        class="dossier-section"
                        style={{ marginTop: gIdx === 0 ? '2px' : '10px', fontSize: '13px', color: 'var(--text-primary)' }}
                      >
                        {grp.group}
                      </div>
                    )}
                    {grp.items.map((step) => (
                      <label
                        key={step.id}
                        style={{
                          display: 'flex',
                          gap: '10px',
                          alignItems: 'flex-start',
                          padding: '10px 12px',
                          borderRadius: '8px',
                          background: step.checked ? 'rgba(52, 211, 153, 0.06)' : 'rgba(255, 255, 255, 0.03)',
                          border: step.checked
                            ? '1px solid rgba(52, 211, 153, 0.28)'
                            : '1px solid var(--border-subtle)',
                          cursor: 'pointer',
                          lineHeight: 1.6,
                          fontSize: '13px',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={step.checked}
                          style={{ marginTop: '4px', width: '16px', height: '16px', flexShrink: 0, accentColor: '#34d399', cursor: 'pointer' }}
                          onChange={(e) => {
                            const nextChecked = (e.target as HTMLInputElement).checked;
                            void onToggleFieldTestStep?.(card.id, step.index, nextChecked);
                          }}
                        />
                        <div
                          style={{
                            flex: 1,
                            opacity: step.checked ? 0.5 : 1,
                            textDecoration: step.checked ? 'line-through' : 'none',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                          }}
                        >
                          <div style={{ color: 'var(--text-primary)' }}>
                            <strong style={{ color: 'var(--accent-bright)', fontFamily: 'var(--font-mono)', marginRight: '6px' }}>
                              {step.index + 1}.
                            </strong>
                            {renderInlineCode(step.action)}
                          </div>
                          {step.expected && (
                            <div style={{ fontSize: '12px', color: 'var(--ok)', paddingLeft: '14px' }}>
                              <span style={{ opacity: 0.85, marginRight: '4px' }}>
                                {lang === 'zh' ? '→ 应该看到：' : '→ Expected: '}
                              </span>
                              {renderInlineCode(step.expected)}
                            </div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                ))}

                {card.passCriteria && (
                  <div class="dossier-box" style={{ borderColor: 'rgba(52, 211, 153, 0.35)', fontSize: '12px', lineHeight: 1.55 }}>
                    <small style={{ color: 'var(--ok)' }}>{lang === 'zh' ? '判过标准' : 'Pass Criteria'}</small>
                    <div>{card.passCriteria}</div>
                  </div>
                )}

                {card.stopHint && (
                  <div class="dossier-box" style={{ borderColor: 'rgba(251, 191, 36, 0.35)', fontSize: '12px', lineHeight: 1.55 }}>
                    <small style={{ color: 'var(--warn)' }}>{lang === 'zh' ? '注意 / 停手' : 'Stop / Caution'}</small>
                    <div>{card.stopHint}</div>
                  </div>
                )}

                {card.resultNote && (
                  <div class="dossier-box" style={{ fontSize: '12px' }}>
                    <small>{lang === 'zh' ? '上次提交记录' : 'Last Result'}</small>
                    <div>{card.resultNote}</div>
                  </div>
                )}
              </div>
            );
          })()}

          {entity.kind === 'commit' && (
            <>
              <div class="dossier-meta">
                <span class="badge working">{entity.detail.sha.slice(0, 10)}</span>
                <span class="badge">{entity.detail.author}</span>
                <span class="badge">{entity.detail.date.slice(0, 19)}</span>
              </div>
              <div class="dossier-section">{uiT(lang, 'dossierChangedFiles')}</div>
              <pre class="dossier-pre">{entity.detail.stat}</pre>
            </>
          )}
        </div>

        {entity.kind === 'fieldTest' && onSubmitFieldTestResult && (
          <div class="dossier-verify-actions">
            <input
              class="verify-note"
              value={verifyNote}
              onInput={(e) => setVerifyNote((e.target as HTMLInputElement).value)}
              placeholder={lang === 'zh' ? '写一句实测结论或发现的问题…' : 'Write a one-line result or issue note…'}
            />
            <div class="verify-actions">
              <button
                type="button"
                class="btn btn-pass"
                disabled={verifyBusy}
                onClick={() => void handleFieldTestDecision('passed')}
              >
                ✓ {lang === 'zh' ? '过' : 'Pass'}
              </button>
              <button
                type="button"
                class="btn btn-reject"
                disabled={verifyBusy}
                onClick={() => void handleFieldTestDecision('failed')}
              >
                ✕ {lang === 'zh' ? '有问题' : 'Issue'}
              </button>
              {entity.card.status !== 'pending' && (
                <button
                  type="button"
                  class="btn btn-skip"
                  disabled={verifyBusy}
                  onClick={() => void handleFieldTestDecision('pending')}
                >
                  {lang === 'zh' ? '重开待测' : 'Reopen'}
                </button>
              )}
            </div>
          </div>
        )}

        {entity.kind === 'verify' && onVerifySubmit && (
          <div class="dossier-verify-actions">
            <input
              class="verify-note"
              value={verifyNote}
              onInput={(e) => setVerifyNote((e.target as HTMLInputElement).value)}
              placeholder={uiT(lang, 'notePlaceholder')}
            />
            <div class="verify-actions">
              <button
                type="button"
                class="btn btn-pass"
                disabled={verifyBusy}
                onClick={() => void handleVerifyDecision('pass')}
              >
                ✓ {uiT(lang, 'passBtn')}
              </button>
              <button
                type="button"
                class="btn btn-reject"
                disabled={verifyBusy}
                onClick={() => void handleVerifyDecision('reject')}
              >
                ✕ {uiT(lang, 'rejectBtn')}
              </button>
              <button
                type="button"
                class="btn btn-skip"
                disabled={verifyBusy}
                onClick={() => void handleVerifyDecision('skip')}
              >
                {uiT(lang, 'skipBtn')}
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
