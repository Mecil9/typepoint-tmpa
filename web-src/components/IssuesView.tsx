import { useState } from 'preact/hooks';
import type { IssueRecord, Language } from '../../src/types.js';
import { uiIssueStatus, uiT } from '../lib/i18n.js';

interface IssuesViewProps {
  issues: IssueRecord[];
  teamMembers?: string[];
  lang: Language;
  onInspectIssue: (issue: IssueRecord) => void;
  onAskLead: (prefill: string) => void;
  onCloseIssue?: (payload: {
    id: string;
    note?: string;
    notifyTarget?: string | null;
  }) => Promise<{ issue: IssueRecord; inboxId: number | null } | null>;
  onOpenKbDoc?: (kbDocId: string) => void;
  onOpenTask?: (taskId: number) => void;
}

export function IssuesView({
  issues,
  teamMembers = [],
  lang,
  onInspectIssue,
  onAskLead,
  onCloseIssue,
  onOpenKbDoc,
  onOpenTask,
}: IssuesViewProps) {
  const [showSolved, setShowSolved] = useState(false);
  const [severity, setSeverity] = useState<'all' | IssueRecord['severity']>('all');
  const [search, setSearch] = useState('');
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closeTarget, setCloseTarget] = useState<string>('');
  const [closeNote, setCloseNote] = useState<string>('');
  const [submittingClose, setSubmittingClose] = useState(false);
  const [closeToast, setCloseToast] = useState<{ text: string; isError?: boolean } | null>(null);

  const openCloseDrawer = (iss: IssueRecord) => {
    if (closingId === iss.id) {
      setClosingId(null);
      return;
    }
    setClosingId(iss.id);
    setCloseTarget(iss.owner ?? '');
    setCloseNote('');
    setCloseToast(null);
  };

  const confirmCloseIssue = async (iss: IssueRecord) => {
    if (!onCloseIssue || submittingClose) return;
    setSubmittingClose(true);
    setCloseToast(null);
    try {
      const target = closeTarget.trim() || null;
      const res = await onCloseIssue({
        id: iss.id,
        note: closeNote.trim(),
        notifyTarget: target,
      });
      if (res) {
        const whoLabel = target
          ? lang === 'zh'
            ? `并通知 @${target}`
            : `and notified @${target}`
          : lang === 'zh'
          ? '并写入总控收件箱'
          : 'and notified orchestrator';
        setCloseToast({
          text:
            lang === 'zh'
              ? `已关闭 ${iss.id} ${whoLabel}${res.inboxId ? `（收件箱 #${res.inboxId}）` : ''}`
              : `Closed ${iss.id} ${whoLabel}${res.inboxId ? ` (inbox #${res.inboxId})` : ''}`,
        });
        setClosingId(null);
        setCloseNote('');
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? `（${err.message}）` : '';
      setCloseToast({
        text: lang === 'zh' ? `关闭失败${msg}` : `Failed to close issue${msg}`,
        isError: true,
      });
    } finally {
      setSubmittingClose(false);
    }
  };

  const q = search.trim().toLowerCase();
  const visible = issues.filter((i) => {
    if (showSolved !== i.closed) return false;
    if (severity !== 'all' && i.severity !== severity) return false;
    if (
      q &&
      !`${i.id} ${i.title} ${i.owner ?? ''} ${i.group} ${i.rootCause ?? ''} ${i.resolution ?? ''} ${i.effect ?? ''} ${i.kbDocId ?? ''}`
        .toLowerCase()
        .includes(q)
    ) {
      return false;
    }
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

      {closeToast && (
        <div class={`issue-close-toast ${closeToast.isError ? 'is-error' : ''}`} style={{ flexShrink: 0 }}>
          <span>{closeToast.text}</span>
          <button type="button" class="issue-close-toast-x" onClick={() => setCloseToast(null)}>
            ×
          </button>
        </div>
      )}

      <div style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {groupEntries.length === 0 ? (
          <section class="hud-panel is-fill-panel">
            <div class="panel-body" style={{ color: 'var(--text-dim)', padding: '24px' }}>
              {lang === 'zh'
                ? '暂无问题记录：总控/子代理发现 Bug 时须调用 tmpa_issue_upsert 登记，修复后通过 tmpa_issue_resolve 录入「原因 / 方案 / 验证效果」自动沉淀至知识库。'
                : 'No issues recorded here yet — log bugs with tmpa_issue_upsert and close them via tmpa_issue_resolve (rootCause + resolution + effect) to auto-promote to Knowledge Base.'}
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
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                            <span class={`badge ${iss.closed ? 'done' : 'working'}`}>{uiIssueStatus(lang, iss.status)}</span>
                            {iss.owner && <span class="badge">@{iss.owner}</span>}
                            {iss.milestone && <span class="badge">{iss.milestone}</span>}
                            {iss.taskId != null && (
                              <button
                                type="button"
                                class="badge is-clickable"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenTask?.(iss.taskId!);
                                }}
                              >
                                #{iss.taskId}
                              </button>
                            )}
                            {iss.kbDocId && (
                              <button
                                type="button"
                                class="badge done is-clickable"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenKbDoc?.(iss.kbDocId!);
                                }}
                              >
                                {lang === 'zh' ? `知识库 ${iss.kbDocId}` : `KB ${iss.kbDocId}`}
                              </button>
                            )}
                          </div>
                        </div>
                        <div style={{ fontWeight: 500, fontSize: '13px', marginBottom: '4px' }}>{iss.title}</div>
                        {iss.rootCause && (
                          <div style={{ fontSize: '11px', color: 'var(--text-dim)' }}>
                            <b>{uiT(lang, 'rootCause')}:</b> {iss.rootCause}
                          </div>
                        )}
                        {iss.resolution && (
                          <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                            <b>{uiT(lang, 'resolution')}:</b> {iss.resolution}
                          </div>
                        )}
                        {iss.effect && (
                          <div style={{ fontSize: '11px', color: 'var(--ok)', marginTop: '2px' }}>
                            <b>{lang === 'zh' ? '验证效果' : 'Effect'}:</b> {iss.effect}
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
                        {!iss.closed && onCloseIssue && (
                          <button
                            type="button"
                            data-testid={`issue-close-btn-${iss.id}`}
                            class={`btn issue-close-trigger ${closingId === iss.id ? 'is-active' : ''}`}
                            onClick={() => openCloseDrawer(iss)}
                          >
                            {lang === 'zh' ? '✓ 关闭并通知' : '✓ Close & Notify'}
                          </button>
                        )}
                      </div>
                      {closingId === iss.id && !iss.closed && (
                        <div class="issue-close-drawer" onClick={(e) => e.stopPropagation()}>
                          <label class="issue-close-field">
                            <span>{lang === 'zh' ? '通知智能体' : 'Notify'}</span>
                            <select
                              class="issue-close-select"
                              value={closeTarget}
                              onChange={(e) => setCloseTarget((e.target as HTMLSelectElement).value)}
                            >
                              <option value="">
                                {lang === 'zh' ? '总控收件箱（默认）' : 'Orchestrator inbox (default)'}
                              </option>
                              {Array.from(
                                new Set([
                                  ...(iss.owner ? [iss.owner] : []),
                                  ...teamMembers,
                                ]),
                              ).map((m) => (
                                <option key={m} value={m}>
                                  @{m}
                                  {iss.owner === m ? (lang === 'zh' ? '（负责人）' : ' (owner)') : ''}
                                </option>
                              ))}
                            </select>
                          </label>
                          <input
                            type="text"
                            class="issue-close-note"
                            value={closeNote}
                            placeholder={lang === 'zh' ? '关闭说明（选填，例如：已实测通过 / 重复问题）...' : 'Close reason (optional)...'}
                            onInput={(e) => setCloseNote((e.target as HTMLInputElement).value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void confirmCloseIssue(iss);
                              }
                            }}
                          />
                          <div class="issue-close-btns">
                            <button
                              type="button"
                              class="proto-btn proto-btn-approve"
                              disabled={submittingClose}
                              onClick={() => void confirmCloseIssue(iss)}
                            >
                              {submittingClose
                                ? lang === 'zh'
                                  ? '提交中...'
                                  : 'Closing...'
                                : lang === 'zh'
                                ? '确认关闭并通知'
                                : 'Confirm Close'}
                            </button>
                            <button
                              type="button"
                              class="btn"
                              disabled={submittingClose}
                              onClick={() => setClosingId(null)}
                            >
                              {lang === 'zh' ? '取消' : 'Cancel'}
                            </button>
                          </div>
                        </div>
                      )}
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
