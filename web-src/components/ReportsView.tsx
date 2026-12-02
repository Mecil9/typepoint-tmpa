import { useState } from 'preact/hooks';
import type { Language, ReportRecord, TokenUsageReport } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface ReportsViewProps {
  reports: ReportRecord[];
  tokenUsage?: TokenUsageReport | null;
  lang: Language;
  onCopyMd: (text: string) => void;
  onAskLead: (prefill: string) => void;
}

function fmtNum(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function ReportsView({ reports, tokenUsage, lang, onCopyMd, onAskLead }: ReportsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(reports[0]?.id ?? 'tokens');

  const isTokens = selectedId === 'tokens' || reports.length === 0;
  const activeRep = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  const totalTokens = tokenUsage
    ? tokenUsage.total.input + tokenUsage.total.cacheRead + tokenUsage.total.cacheWrite + tokenUsage.total.output
    : 0;
  const cacheShare =
    tokenUsage && totalTokens > 0 ? Math.round((tokenUsage.total.cacheRead / totalTokens) * 100) : 0;

  return (
    <div class="scroll-page is-fill-page">
      <div class="rep-split">
        {/* Sidebar */}
        <section class="hud-panel is-fill-panel">
          <div class="panel-head">
            <span>{uiT(lang, 'repTitle')}</span>
          </div>
          <div class="panel-body" style={{ padding: '6px 0' }}>
            {reports.map((rep) => (
              <button
                key={rep.id}
                type="button"
                class={`rep-nav-btn ${!isTokens && activeRep?.id === rep.id ? 'is-on' : ''}`}
                onClick={() => setSelectedId(rep.id)}
              >
                <b>{rep.title}</b>
                <small>{rep.period}</small>
              </button>
            ))}
            {tokenUsage && (
              <button
                type="button"
                class={`rep-nav-btn ${selectedId === 'tokens' ? 'is-on' : ''}`}
                onClick={() => setSelectedId('tokens')}
              >
                <b style={{ color: 'var(--warn)' }}>{uiT(lang, 'repTokensNav')}</b>
                <small>{tokenUsage.total.sessions} {uiT(lang, 'tokSessions')}</small>
              </button>
            )}
          </div>
        </section>

        {/* Main Content */}
        <section class="hud-panel is-fill-panel">
          {selectedId === 'tokens' && tokenUsage ? (
            <>
              <div class="panel-head">
                <span>{uiT(lang, 'repTokensNav')}</span>
                <small>{fmtNum(totalTokens)} total</small>
              </div>
              <div class="panel-body" style={{ gap: '14px' }}>
                <div class="kpi-grid-4">
                  <div class="kpi-box">
                    <small>{uiT(lang, 'tokSessions')}</small>
                    <b>{tokenUsage.total.sessions}</b>
                  </div>
                  <div class="kpi-box">
                    <small>{uiT(lang, 'tokInput')}</small>
                    <b>{fmtNum(tokenUsage.total.input)}</b>
                  </div>
                  <div class="kpi-box">
                    <small>{uiT(lang, 'tokCacheRead')}</small>
                    <b>{fmtNum(tokenUsage.total.cacheRead)}</b>
                  </div>
                  <div class="kpi-box">
                    <small>{uiT(lang, 'tokCacheShare')}</small>
                    <b style={{ color: 'var(--ok)' }}>{cacheShare}%</b>
                  </div>
                </div>

                <div class="split-2col">
                  <div>
                    <div class="fx-section-label">{uiT(lang, 'tokByTool')}</div>
                    {tokenUsage.byTool.map((row) => {
                      const sum = row.input + row.cacheRead + row.cacheWrite + row.output;
                      const pct = totalTokens > 0 ? Math.max(4, Math.round((sum / totalTokens) * 100)) : 0;
                      return (
                        <div key={row.name} class="token-bar-row">
                          <span class="token-name">{row.name}</span>
                          <div class="progress-track" style={{ flex: 1 }}>
                            <div class="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                          <span class="token-val">{fmtNum(sum)}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div>
                    <div class="fx-section-label">{uiT(lang, 'tokByAgent')}</div>
                    {tokenUsage.byAgent.map((row) => {
                      const sum = row.input + row.cacheRead + row.cacheWrite + row.output;
                      const pct = totalTokens > 0 ? Math.max(4, Math.round((sum / totalTokens) * 100)) : 0;
                      return (
                        <div key={row.name} class="token-bar-row">
                          <span class="token-name">@{row.name}</span>
                          <div class="progress-track" style={{ flex: 1 }}>
                            <div class="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                          <span class="token-val">{fmtNum(sum)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </>
          ) : activeRep ? (
            <>
              <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
                <span>{activeRep.title} · {activeRep.period}</span>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
                  <button type="button" class="btn" onClick={() => onCopyMd(activeRep.bodyMd)}>
                    {uiT(lang, 'repCopyMd')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-hud"
                    onClick={() => onAskLead(`Analyze report "${activeRep.title}" (${activeRep.period})`)}
                  >
                    {uiT(lang, 'repAskAbout')}
                  </button>
                </div>
              </div>
              <div class="panel-body">
                {activeRep.dailyCounts && activeRep.dailyCounts.length > 0 && (
                  <svg viewBox="0 0 420 90" style={{ width: '100%', maxWidth: '520px', height: '90px' }}>
                    {activeRep.dailyCounts.map((d, idx) => {
                      const maxVal = Math.max(1, ...activeRep.dailyCounts!.map((x) => x.count));
                      const barW = 36;
                      const x = idx * 54 + 14;
                      const bh = Math.round((d.count / maxVal) * 52);
                      const y = 66 - bh;
                      return (
                        <g key={d.day}>
                          <rect x={x} y={y} width={barW} height={bh} rx="4" fill="var(--accent)" opacity="0.75" />
                          <text x={x + barW / 2} y={y - 4} text-anchor="middle" fill="#e2e8f0" font-size="9" font-family="monospace">
                            {d.count}
                          </text>
                          <text x={x + barW / 2} y="82" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="monospace">
                            {d.day}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                )}
                <pre class="report-pre">{activeRep.bodyMd}</pre>
              </div>
            </>
          ) : null}
        </section>
      </div>
    </div>
  );
}
