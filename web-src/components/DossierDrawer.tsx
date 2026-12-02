import type {
  Event,
  IssueRecord,
  KbDocRecord,
  Language,
  PaneHealthRow,
  Task,
} from '../../src/types.js';
import type { GitCommitDetail } from '../lib/api.js';
import { uiAgentStatus, uiEventKind, uiIssueStatus, uiStep, uiT } from '../lib/i18n.js';

export type DossierEntity =
  | { kind: 'agent'; agent: PaneHealthRow; tasks: Task[]; events: Event[] }
  | { kind: 'task'; task: Task; events: Event[] }
  | { kind: 'issue'; issue: IssueRecord }
  | { kind: 'kb'; doc: KbDocRecord }
  | { kind: 'commit'; detail: GitCommitDetail };

interface DossierDrawerProps {
  entity: DossierEntity | null;
  lang: Language;
  onClose: () => void;
  onAskLead: (prefill: string) => void;
}

export function DossierDrawer({ entity, lang, onClose, onAskLead }: DossierDrawerProps) {
  if (!entity) return null;

  let title = uiT(lang, 'dossierTitle');
  let promptSeed = '';

  if (entity.kind === 'agent') {
    title = `@${entity.agent.name} · ${entity.agent.role}`;
    promptSeed = `Check status and workload for @${entity.agent.name}`;
  } else if (entity.kind === 'task') {
    title = `#${entity.task.id} · ${entity.task.title}`;
    promptSeed = `Review task #${entity.task.id}: ${entity.task.title}`;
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
                {entity.agent.paneId && (
                  <span class="badge">
                    {uiT(lang, 'panePrefix')} {entity.agent.paneId}
                  </span>
                )}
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
                <div key={t.id} class="task-card">
                  <div class="task-card-top">
                    <span class={`badge ${t.priority.toLowerCase()}`}>#{t.id} · {t.priority}</span>
                    <span class={`badge ${t.step}`}>{uiStep(lang, t.step)}</span>
                  </div>
                  <div>{t.title}</div>
                </div>
              ))}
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
                <span class="badge">{entity.task.agent ? `@${entity.task.agent}` : uiT(lang, 'unassigned')}</span>
                {entity.task.milestoneId && <span class="badge">{entity.task.milestoneId}</span>}
              </div>
              {entity.task.acceptanceCriteria && (
                <div class="dossier-box">
                  <small>Acceptance Criteria</small>
                  <div>{entity.task.acceptanceCriteria}</div>
                </div>
              )}
              <div class="dossier-section">History</div>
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

          {entity.kind === 'issue' && (
            <>
              <div class="dossier-meta">
                <span class={`badge ${entity.issue.severity === 'blocker' ? 'p0' : 'p1'}`}>
                  {entity.issue.severity.toUpperCase()}
                </span>
                <span class="badge">{uiIssueStatus(lang, entity.issue.status)}</span>
                <span class="badge">{entity.issue.group}</span>
                {entity.issue.owner && <span class="badge">@{entity.issue.owner}</span>}
              </div>
              {entity.issue.foundAt && (
                <div class="dossier-box">
                  <small>Found</small>
                  <div>{entity.issue.foundAt}</div>
                </div>
              )}
              <div class="dossier-box">
                <small>{uiT(lang, 'rootCause')}</small>
                <div>{entity.issue.rootCause || 'Pending investigation'}</div>
              </div>
              <div class="dossier-box">
                <small>{uiT(lang, 'resolution')}</small>
                <div>{entity.issue.resolution || '—'}</div>
              </div>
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
      </aside>
    </div>
  );
}
