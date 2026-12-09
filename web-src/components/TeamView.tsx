import {
  formatQuietNoReportLabel,
  formatShortSessionId,
  isAgentQuietNoReport,
  resolveAgentCardTone,
} from '../../src/core/homeMetrics.js';
import type { Language, PaneHealthRow } from '../../src/types.js';
import { uiAgentStatus, uiT } from '../lib/i18n.js';

interface TeamViewProps {
  paneHealth: PaneHealthRow[];
  lang: Language;
}

export function TeamView({ paneHealth, lang }: TeamViewProps) {
  return (
    <div class="scroll-page">
      <div class="panel-head" style={{ background: 'var(--panel)', borderRadius: 'var(--radius)', border: '1px solid var(--line)' }}>
        <span>{uiT(lang, 'teamRoster')}</span>
        <small>
          {paneHealth.length} {uiT(lang, 'membersUnit')}
        </small>
      </div>
      <div class="team-grid">
        {paneHealth.map((member) => {
          const cardTone = resolveAgentCardTone(member);
          const quietText = isAgentQuietNoReport(member)
            ? formatQuietNoReportLabel(member.quietMinutes, lang)
            : null;
          return (
          <div key={member.name} class={`agent-card ${cardTone === 'danger' ? 'bad' : cardTone === 'ok' ? 'is-working' : ''}`}>
            <div class="task-card-top">
              <strong style={{ fontSize: '15px', color: 'var(--cyan)' }}>@{member.name}</strong>
              <div style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
                {quietText && <span class="badge quiet-no-report">{quietText}</span>}
                <span class={`badge ${member.status}`}>{uiAgentStatus(lang, member.status)}</span>
              </div>
            </div>
            <div style={{ color: 'var(--text-dim)', marginBottom: '6px' }}>{member.role}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
              <span class="badge">{member.kind}</span>
              <span class="badge">{member.runtime}</span>
              {member.model && <span class="badge">{member.model}</span>}
              {(() => {
                const sid = formatShortSessionId(member.paneId);
                return sid ? (
                  <span class="badge" title={sid.full}>
                    {uiT(lang, 'panePrefix')} {sid.short}
                  </span>
                ) : null;
              })()}
            </div>
            {member.currentTaskId && (
              <div style={{ fontSize: '12px', marginBottom: '4px' }}>
                {uiT(lang, 'activePrefix')} <b>#{member.currentTaskId}</b> {member.currentTaskTitle}
              </div>
            )}
            <div style={{ fontSize: '11px', color: member.quietLevel === 'ok' ? 'var(--text-muted)' : 'var(--amber)' }}>
              {member.quietMinutes !== null ? `${uiT(lang, 'quietWarn')}: ${member.quietMinutes}m` : uiT(lang, 'noEventsYet')}
            </div>
            {member.interrupted && (
              <div style={{ fontSize: '11px', color: 'var(--crimson)', marginTop: '4px' }}>
                {uiT(lang, 'interruptedPrefix')} {member.interrupted}
              </div>
            )}
          </div>
          );
        })}
      </div>
    </div>
  );
}
