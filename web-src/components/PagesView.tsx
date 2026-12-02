import { useState } from 'preact/hooks';
import type { Language, PageProgressRecord, PaneHealthRow } from '../../src/types.js';
import { uiPageStatus, uiT } from '../lib/i18n.js';

interface PagesViewProps {
  pages: PageProgressRecord[];
  paneHealth: PaneHealthRow[];
  lang: Language;
}

export function PagesView({ pages, paneHealth, lang }: PagesViewProps) {
  const [roundFilter, setRoundFilter] = useState<number>(0);

  const healthByName = new Map(paneHealth.map((p) => [p.name, p]));
  const visible = pages.filter((p) => roundFilter === 0 || p.round === roundFilter);
  const rounds = Array.from(new Set(pages.map((p) => p.round))).sort((a, b) => a - b);

  const statusCounts = new Map<string, number>();
  for (const p of visible) {
    statusCounts.set(p.status, (statusCounts.get(p.status) ?? 0) + 1);
  }

  return (
    <div class="scroll-page is-fill-page">
      <section class="filter-bar" style={{ flexShrink: 0 }}>
        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
          {uiT(lang, 'pagesTitle')}
        </strong>
        <div class="seg-row">
          <button
            type="button"
            class={`fx-chip ${roundFilter === 0 ? 'is-active' : ''}`}
            onClick={() => setRoundFilter(0)}
          >
            {uiT(lang, 'pagesAllRounds')}
          </button>
          {rounds.map((r) => (
            <button
              key={r}
              type="button"
              class={`fx-chip ${roundFilter === r ? 'is-active' : ''}`}
              onClick={() => setRoundFilter(r)}
            >
              {lang === 'zh' ? uiT(lang, 'pagesRound').replace('%d', String(r)) : `${uiT(lang, 'pagesRound')} ${r}`}
            </button>
          ))}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {Array.from(statusCounts.entries()).map(([st, cnt]) => (
            <span key={st} class={`badge ${st === 'ok' || st === 'done' ? 'done' : st === 'dev' || st === 'test' ? 'working' : ''}`}>
              {uiPageStatus(lang, st)} {cnt}
            </span>
          ))}
        </div>
      </section>

      <section class="hud-panel is-fill-panel">
        <div class="panel-body">
          <table class="matrix-table">
            <thead>
              <tr>
                <th>{uiT(lang, 'pagesColPage')}</th>
                <th>{uiT(lang, 'pagesColOwner')}</th>
                <th>{uiT(lang, 'pagesColPartners')}</th>
                <th>{uiT(lang, 'pagesColStatus')}</th>
                <th>{uiT(lang, 'pagesColTestable')}</th>
                <th>{uiT(lang, 'pagesColNote')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const ownerHealth = healthByName.get(row.owner);
                return (
                  <tr key={row.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{row.name}</div>
                      <small style={{ color: 'var(--text-muted)' }}>
                        {row.stepName} · R{row.round}
                      </small>
                    </td>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span
                          class="status-dot-sm"
                          style={{
                            background:
                              ownerHealth?.status === 'working'
                                ? 'var(--accent)'
                                : ownerHealth?.status === 'blocked'
                                ? 'var(--danger)'
                                : 'var(--text-muted)',
                          }}
                        />
                        <b>@{row.owner}</b>
                      </div>
                      {ownerHealth?.worktree && (
                        <small style={{ color: 'var(--text-muted)' }}>{ownerHealth.worktree}</small>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                        {row.partners.map((pt, i) => (
                          <span key={i} class="badge">
                            @{pt.pane} · {pt.role}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <span class={`badge ${row.status === 'ok' || row.status === 'done' ? 'done' : row.status === 'dev' || row.status === 'test' ? 'working' : ''}`}>
                        {uiPageStatus(lang, row.status)}
                      </span>
                    </td>
                    <td style={{ color: 'var(--accent-bright)' }}>{row.testable || '—'}</td>
                    <td style={{ color: 'var(--text-dim)', fontSize: '11px' }}>{row.note || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
