import { useEffect, useState } from 'preact/hooks';
import { getPagesEmptyGuide } from '../../src/core/emptyGuides.js';
import type { DiagramItem, DiagramSourceMeta, Language, PageProgressRecord, PaneHealthRow } from '../../src/types.js';
import { uiPageStatus, uiT } from '../lib/i18n.js';

interface PagesViewProps {
  pages: PageProgressRecord[];
  paneHealth: PaneHealthRow[];
  lang: Language;
  fetchPrototypes?: () => Promise<{ items: DiagramItem[]; sources: DiagramSourceMeta[]; configured: boolean }>;
}

export function PagesView({ pages, paneHealth, lang, fetchPrototypes }: PagesViewProps) {
  const [roundFilter, setRoundFilter] = useState<number>(0);
  const [prototypes, setPrototypes] = useState<DiagramItem[]>([]);
  const [protoSources, setProtoSources] = useState<DiagramSourceMeta[]>([]);
  const [selectedProto, setSelectedProto] = useState<string>('');
  const [viewMode, setViewMode] = useState<'progress' | 'prototypes'>(pages.length > 0 ? 'progress' : 'prototypes');

  useEffect(() => {
    if (!fetchPrototypes) return;
    void fetchPrototypes().then((res) => {
      setPrototypes(res.items);
      setProtoSources(res.sources.filter((s) => s.category === 'prototype'));
      if (res.items.length > 0 && !selectedProto) {
        setSelectedProto(res.items[0].name);
      }
      if (pages.length === 0 && res.items.length > 0) {
        setViewMode('prototypes');
      } else if (pages.length > 0) {
        setViewMode('progress');
      }
    });
  }, [pages.length]);

  const healthByName = new Map(paneHealth.map((p) => [p.name, p]));
  const visible = pages.filter((p) => roundFilter === 0 || p.round === roundFilter);
  const rounds = Array.from(new Set(pages.map((p) => p.round))).sort((a, b) => a - b);

  const statusCounts = new Map<string, number>();
  for (const p of visible) {
    statusCounts.set(p.status, (statusCounts.get(p.status) ?? 0) + 1);
  }

  const guide = getPagesEmptyGuide(lang);
  const activeProto = prototypes.find((p) => p.name === selectedProto) ?? prototypes[0] ?? null;

  // D18: Explicit empty state when neither page_progress rows nor HTML prototypes exist
  if (pages.length === 0 && prototypes.length === 0) {
    return (
      <div class="scroll-page is-fill-page">
        <section class="filter-bar" style={{ flexShrink: 0 }}>
          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
            {uiT(lang, 'pagesTitle')}
          </strong>
          <small style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            0 {lang === 'zh' ? '个页面 · 0 个原型' : 'screens · 0 prototypes'}
          </small>
        </section>

        <section
          class="hud-panel is-fill-panel"
          style={{ padding: '28px', display: 'flex', flexDirection: 'column', gap: '14px', overflow: 'auto' }}
        >
          <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>{guide.title}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '720px', fontSize: '12.5px', lineHeight: 1.65 }}>
            <div>
              <strong style={{ color: 'var(--warn)' }}>{lang === 'zh' ? '缺少什么：' : 'What is missing: '}</strong>
              <span style={{ color: 'var(--text-dim)' }}>{guide.missingWhat}</span>
            </div>
            <div>
              <strong style={{ color: 'var(--accent-bright)' }}>{lang === 'zh' ? '去哪里配：' : 'Where to configure: '}</strong>
              <span style={{ color: 'var(--text-dim)' }}>{guide.whereToConfig}</span>
            </div>
          </div>

          {protoSources.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11.5px', fontFamily: 'var(--font-mono)' }}>
              <span style={{ color: 'var(--text-muted)' }}>
                {lang === 'zh' ? '已配置的原型目录（未扫描到 .html）：' : 'Configured prototype directories (no .html found):'}
              </span>
              {protoSources.map((s) => (
                <div key={s.id} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <span
                    style={{
                      width: '6px',
                      height: '6px',
                      borderRadius: '50%',
                      background: s.exists ? 'var(--ok)' : 'var(--danger)',
                      display: 'inline-block',
                    }}
                  />
                  <code>{s.path}</code>
                  {!s.exists && <span style={{ color: 'var(--danger)' }}>{lang === 'zh' ? '(目录不存在)' : '(missing)'}</span>}
                </div>
              ))}
            </div>
          )}

          <pre
            class="report-pre"
            style={{
              margin: 0,
              maxWidth: '680px',
              padding: '12px 14px',
              fontSize: '11.5px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '6px',
            }}
          >
            {guide.snippet}
          </pre>
        </section>
      </div>
    );
  }

  return (
    <div class="scroll-page is-fill-page">
      <section class="filter-bar" style={{ flexShrink: 0, flexWrap: 'wrap', gap: '8px' }}>
        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
          {uiT(lang, 'pagesTitle')}
        </strong>

        {prototypes.length > 0 && (
          <div class="seg-row">
            <button
              type="button"
              class={`fx-chip ${viewMode === 'progress' ? 'is-active' : ''}`}
              onClick={() => setViewMode('progress')}
            >
              {lang === 'zh' ? `交付进度 (${pages.length})` : `Delivery Table (${pages.length})`}
            </button>
            <button
              type="button"
              class={`fx-chip ${viewMode === 'prototypes' ? 'is-active' : ''}`}
              onClick={() => setViewMode('prototypes')}
            >
              {lang === 'zh' ? `界面原型 (${prototypes.length})` : `UI Prototypes (${prototypes.length})`}
            </button>
          </div>
        )}

        {viewMode === 'progress' && (
          <>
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
          </>
        )}
      </section>

      {viewMode === 'prototypes' && prototypes.length > 0 ? (
        <div class="rep-split">
          <section class="hud-panel is-fill-panel">
            <div class="panel-head">
              <span>{lang === 'zh' ? '界面原型列表' : 'HTML Prototypes'}</span>
              <small>{prototypes.length}</small>
            </div>
            <div class="panel-body" style={{ gap: '8px' }}>
              {prototypes.map((p) => (
                <div
                  key={p.name}
                  class={`task-card is-clickable ${activeProto?.name === p.name ? 'is-selected-card' : ''}`}
                  onClick={() => setSelectedProto(p.name)}
                >
                  <div class="task-card-top">
                    <b style={{ color: 'var(--accent-bright)' }}>{p.title}</b>
                    <a
                      class="btn"
                      href={p.path}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {uiT(lang, 'diagOpenTab')}
                    </a>
                  </div>
                  <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {p.sourceLabel ? `[${p.sourceLabel}] ` : ''}
                    {p.relPath ?? p.name}
                  </small>
                </div>
              ))}
            </div>
          </section>
          <section class="hud-panel is-fill-panel" style={{ overflow: 'hidden' }}>
            <div class="panel-head">
              <span>{activeProto?.title ?? ''}</span>
              {activeProto && <small>{activeProto.relPath ?? activeProto.name}</small>}
            </div>
            <div class="panel-body" style={{ padding: 0, overflow: 'hidden', display: 'flex' }}>
              {activeProto && (
                <iframe
                  title={activeProto.title}
                  src={`${activeProto.path}?v=${activeProto.mtime}`}
                  sandbox="allow-scripts allow-downloads"
                  style={{ width: '100%', height: '100%', flex: 1, border: 0, background: '#050914' }}
                />
              )}
            </div>
          </section>
        </div>
      ) : pages.length === 0 ? (
        <section class="hud-panel is-fill-panel" style={{ padding: '24px', color: 'var(--text-dim)', fontSize: '12.5px', lineHeight: 1.6 }}>
          <strong style={{ color: 'var(--text-primary)' }}>
            {lang === 'zh' ? '暂无页面交付进度表（page_progress）' : 'No screen delivery rows (page_progress) yet'}
          </strong>
          <p style={{ margin: '8px 0 0' }}>{guide.whereToConfig}</p>
        </section>
      ) : (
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
                                  ? 'var(--ok)'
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
      )}
    </div>
  );
}
