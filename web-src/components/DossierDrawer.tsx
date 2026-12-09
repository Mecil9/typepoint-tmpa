import { useEffect, useState } from 'preact/hooks';
import { formatShortSessionId } from '../../src/core/homeMetrics.js';
import type {
  Event,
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
  | { kind: 'issue'; issue: IssueRecord }
  | { kind: 'kb'; doc: KbDocRecord }
  | { kind: 'commit'; detail: GitCommitDetail };

interface DossierDrawerProps {
  entity: DossierEntity | null;
  lang: Language;
  onClose: () => void;
  onAskLead: (prefill: string) => void;
  onVerifySubmit?: (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => Promise<void>;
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
  onSelectTask,
  onSelectAgent,
  onSelectTaskId,
  onSelectKbDoc,
}: DossierDrawerProps) {
  const [verifyNote, setVerifyNote] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);

  const verifyItemId = entity?.kind === 'verify' ? entity.item.id : null;
  useEffect(() => {
    setVerifyNote('');
    setVerifyBusy(false);
  }, [verifyItemId]);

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
