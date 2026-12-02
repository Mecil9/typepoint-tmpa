import { useState } from 'preact/hooks';
import type { IssueRecord, Language } from '../../src/types.js';
import { uiIssueStatus, uiT } from '../lib/i18n.js';

interface IssuesViewProps {
  issues: IssueRecord[];
  lang: Language;
  onInspectIssue: (issue: IssueRecord) => void;
  onAskLead: (prefill: string) => void;
}

export function IssuesView({ issues, lang, onInspectIssue, onAskLead }: IssuesViewProps) {
  const [showSolved, setShowSolved] = useState(false);
  const [severity, setSeverity] = useState<'all' | IssueRecord['severity']>('all');
  const [search, setSearch] = useState('');

  const q = search.trim().toLowerCase();
  const visible = issues.filter((i) => {
    if (showSolved !== i.closed) return false;
    if (severity !== 'all' && i.severity !== severity) return false;
    if (q && !`${i.id} ${i.title} ${i.owner ?? ''} ${i.group}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const groups = new Map<string, IssueRecord[]>();
  for (const iss of visible) {
    const list = groups.get(iss.group) ?? [];
    list.push(iss);
    groups.set(iss.group, list);
  }

  const groupEntries = Array.from(groups.entries());

  return (
    <div class="scroll-page is-fill-page">
      <section class="filter-bar" style={{ flexShrink: 0 }}>
        <div class="seg-row">
          <button
            type="button"
            class={`fx-chip ${!showSolved ? 'is-active' : ''}`}
            onClick={() => setShowSolved(false)}
          >
            {uiT(lang, 'issuesOpen')} ({issues.filter((i) => !i.closed).length})
          </button>
          <button
            type="button"
            class={`fx-chip ${showSolved ? 'is-active' : ''}`}
            onClick={() => setShowSolved(true)}
          >
            {uiT(lang, 'issuesSolved')} ({issues.filter((i) => i.closed).length})
          </button>
        </div>

        <div class="seg-row">
          {(
            [
              ['all', uiT(lang, 'sevAll')],
              ['blocker', uiT(lang, 'sevBlocker')],
              ['high', uiT(lang, 'sevHigh')],
              ['medium', uiT(lang, 'sevMedium')],
              ['low', uiT(lang, 'sevLow')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              class={`fx-chip ${severity === k ? 'is-active' : ''}`}
              onClick={() => setSeverity(k)}
            >
              {label}
            </button>
          ))}
        </div>

        <input
          class="hud-search-input"
          style={{ marginLeft: 'auto' }}
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
          placeholder={uiT(lang, 'searchPlaceholder')}
        />
      </section>

      <div style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {groupEntries.length === 0 ? (
          <section class="hud-panel is-fill-panel">
            <div class="panel-body" style={{ color: 'var(--text-dim)', padding: '24px' }}>
              0
            </div>
          </section>
        ) : (
          groupEntries.map(([groupName, rows], idx) => {
            const isLast = idx === groupEntries.length - 1;
            return (
              <section key={groupName} class={isLast ? 'hud-panel is-grow-panel' : 'hud-panel'} style={isLast ? undefined : { flex: 'none' }}>
                <div class="panel-head">
                  <span>{groupName}</span>
                  <small>{rows.length}</small>
                </div>
                <div class="panel-body" style={{ gap: '7px' }}>
                  {rows.map((iss) => (
                    <div key={iss.id} class={`issue-card sev-${iss.severity}`}>
                      <div class="issue-card-main" onClick={() => onInspectIssue(iss)}>
                        <div class="task-card-top">
                          <span class={`badge ${iss.severity === 'blocker' ? 'p0' : iss.severity === 'high' ? 'verify' : 'p1'}`}>
                            {iss.id} · {iss.severity.toUpperCase()}
                          </span>
                          <span class={`badge ${iss.closed ? 'done' : 'working'}`}>{uiIssueStatus(lang, iss.status)}</span>
                          {iss.owner && <span class="badge">@{iss.owner}</span>}
                          {iss.milestone && <span class="badge">{iss.milestone}</span>}
                        </div>
                        <div style={{ fontWeight: 500, fontSize: '13px', marginBottom: '4px' }}>{iss.title}</div>
                        {iss.rootCause && (
                          <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                            <b>{uiT(lang, 'rootCause')}:</b> {iss.rootCause}
                          </div>
                        )}
                      </div>
                      <div class="issue-card-actions">
                        <button
                          type="button"
                          class="btn btn-hud"
                          onClick={() => onAskLead(`Investigate issue ${iss.id}: ${iss.title}`)}
                        >
                          {uiT(lang, 'askLeadBtn')}
                        </button>
                        {!iss.closed && (
                          <button
                            type="button"
                            class="btn"
                            onClick={() => onAskLead(`Dispatch fix for ${iss.id} (${iss.owner ?? 'unassigned'}): ${iss.title}`)}
                          >
                            {uiT(lang, 'dispatchBtn')}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
