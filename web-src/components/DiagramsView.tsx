import { useEffect, useMemo, useState } from 'preact/hooks';
import { getDiagramsEmptyGuide } from '../../src/core/emptyGuides.js';
import type { DiagramItem, DiagramSourceMeta, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface DiagramsPayload {
  items: DiagramItem[];
  sources: DiagramSourceMeta[];
  configured: boolean;
}

interface DiagramsViewProps {
  lang: Language;
  fetchDiagrams: () => Promise<DiagramsPayload>;
  onRedraw: (name: string) => Promise<void>;
}

export function DiagramsView({ lang, fetchDiagrams, onRedraw }: DiagramsViewProps) {
  const [items, setItems] = useState<DiagramItem[]>([]);
  const [sources, setSources] = useState<DiagramSourceMeta[]>([]);
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string>('');
  const [category, setCategory] = useState<'all' | 'diagram' | 'prototype'>('diagram');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const payload = await fetchDiagrams();
      setItems(payload.items);
      setSources(payload.sources);
      setConfigured(payload.configured);
      const hasDiagrams = payload.items.some((d) => (d.category ?? 'diagram') === 'diagram');
      const initialCat = hasDiagrams ? 'diagram' : 'all';
      setCategory((prev) => (prev === 'diagram' && !hasDiagrams ? 'all' : prev));
      const candidates = initialCat === 'diagram'
        ? payload.items.filter((d) => (d.category ?? 'diagram') === 'diagram')
        : payload.items;
      if (candidates.length > 0 && !candidates.some((d) => d.name === selected)) {
        setSelected(candidates[0].name);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const counts = useMemo(() => {
    let diag = 0;
    let proto = 0;
    for (const item of items) {
      if (item.category === 'prototype') proto += 1;
      else diag += 1;
    }
    return { all: items.length, diagram: diag, prototype: proto };
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((d) => {
      if (category !== 'all' && (d.category ?? 'diagram') !== category) return false;
      if (q) {
        const hay = `${d.title} ${d.name} ${d.relPath ?? ''} ${d.sourceLabel ?? ''} ${d.folder ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, category, search]);

  const active = filtered.find((d) => d.name === selected) ?? filtered[0] ?? null;

  const redraw = async (name: string) => {
    setBusy(name);
    try {
      await onRedraw(name);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const guide = getDiagramsEmptyGuide(lang);

  const renderEmptyGuide = () => (
    <div style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '12px', color: 'var(--text-dim)' }}>
      <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>{guide.title}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '680px', fontSize: '12.5px', lineHeight: 1.65 }}>
        <div>
          <strong style={{ color: 'var(--warn)' }}>{lang === 'zh' ? '缺少什么：' : 'What is missing: '}</strong>
          <span>{guide.missingWhat}</span>
        </div>
        <div>
          <strong style={{ color: 'var(--accent-bright)' }}>{lang === 'zh' ? '去哪里配：' : 'Where to configure: '}</strong>
          <span>{guide.whereToConfig}</span>
        </div>
      </div>
      {sources.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', fontFamily: 'var(--font-mono)' }}>
          <span style={{ color: 'var(--text-muted)' }}>
            {lang === 'zh'
              ? `当前已扫描目录（${configured ? '来自配置' : '默认回退'}）：`
              : `Scanned directories (${configured ? 'configured' : 'default fallback'}):`}
          </span>
          {sources.map((s) => (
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
              <span style={{ color: 'var(--text-muted)' }}>
                [{s.category === 'prototype' ? (lang === 'zh' ? '原型' : 'prototype') : lang === 'zh' ? '图' : 'diagram'}]
                {s.exists ? '' : lang === 'zh' ? ' (目录不存在)' : ' (missing)'}
              </span>
            </div>
          ))}
        </div>
      )}
      <pre
        class="report-pre"
        style={{
          margin: 0,
          maxWidth: '620px',
          padding: '12px 14px',
          fontSize: '11.5px',
          background: 'rgba(255,255,255,0.03)',
          border: '1px solid var(--border-subtle)',
          borderRadius: '6px',
        }}
      >
        {guide.snippet}
      </pre>
    </div>
  );

  return (
    <div class="scroll-page is-fill-page">
      <div class="rep-split">
        <section class="hud-panel is-fill-panel">
          <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <span>{uiT(lang, 'diagTitle')}</span>
            <small>{filtered.length} / {items.length}</small>
          </div>
          {items.length > 0 && (
            <div
              style={{
                padding: '8px 10px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              {(counts.diagram > 0 && counts.prototype > 0) && (
                <div class="seg-row">
                  <button
                    type="button"
                    class={`fx-chip ${category === 'all' ? 'is-active' : ''}`}
                    onClick={() => setCategory('all')}
                  >
                    {lang === 'zh' ? `全部 (${counts.all})` : `All (${counts.all})`}
                  </button>
                  <button
                    type="button"
                    class={`fx-chip ${category === 'diagram' ? 'is-active' : ''}`}
                    onClick={() => setCategory('diagram')}
                  >
                    {lang === 'zh' ? `图表 (${counts.diagram})` : `Diagrams (${counts.diagram})`}
                  </button>
                  <button
                    type="button"
                    class={`fx-chip ${category === 'prototype' ? 'is-active' : ''}`}
                    onClick={() => setCategory('prototype')}
                  >
                    {lang === 'zh' ? `原型 (${counts.prototype})` : `Prototypes (${counts.prototype})`}
                  </button>
                </div>
              )}
              <input
                class="hud-search-input"
                value={search}
                onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
                placeholder={lang === 'zh' ? '搜索图名、子目录或原型…' : 'Search title, folder, or prototype…'}
              />
            </div>
          )}
          <div class="panel-body" style={{ gap: '8px' }}>
            {loading && items.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', padding: '12px' }}>
                {lang === 'zh' ? '正在扫描图与原型目录…' : 'Scanning diagram & prototype directories…'}
              </div>
            ) : items.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', padding: '12px', fontSize: '12px', lineHeight: 1.5 }}>
                {lang === 'zh'
                  ? '暂无图表/原型。请在右侧查看 .tmpa/config.json 配置说明。'
                  : 'No diagrams or prototypes yet. See .tmpa/config.json setup guide on the right.'}
              </div>
            ) : filtered.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', padding: '12px', fontSize: '12px' }}>
                {lang === 'zh' ? '没有匹配的图表或原型。' : 'No matching diagrams or prototypes.'}
              </div>
            ) : (
              filtered.map((d) => (
                <div
                  key={d.name}
                  class={`task-card is-clickable ${active?.name === d.name ? 'is-selected-card' : ''}`}
                  onClick={() => setSelected(d.name)}
                >
                  <div class="task-card-top">
                    <b style={{ color: 'var(--accent-bright)' }}>{d.title}</b>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <span class={`badge ${d.category === 'prototype' ? 'working' : ''}`}>
                        {d.category === 'prototype'
                          ? lang === 'zh'
                            ? '原型'
                            : 'PROTO'
                          : lang === 'zh'
                            ? '图'
                            : 'DIAG'}
                      </span>
                      {d.stale && <span class="badge verify">{uiT(lang, 'diagNeedsRedraw')}</span>}
                    </div>
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginBottom: '6px' }}>
                    {d.sourceLabel ? `[${d.sourceLabel}] ` : ''}
                    {d.relPath ?? d.name}
                    {d.sources.length > 0 ? ` ← ${d.sources[0].name}` : ''}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <a
                      class="btn"
                      href={d.path}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {uiT(lang, 'diagOpenTab')}
                    </a>
                    {d.rendererType && (
                      <button
                        type="button"
                        class="btn btn-hud"
                        disabled={busy === d.name}
                        onClick={(e) => {
                          e.stopPropagation();
                          void redraw(d.name);
                        }}
                      >
                        {uiT(lang, 'diagRedraw')}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section class="hud-panel is-fill-panel" style={{ overflow: 'hidden' }}>
          <div class="panel-head">
            <span>{active ? active.title : uiT(lang, 'diagTitle')}</span>
            {active && <small>{active.relPath ?? active.name}</small>}
          </div>
          <div class="panel-body" style={{ padding: 0, overflow: 'auto', display: 'flex' }}>
            {active ? (
              <iframe
                title={active.title}
                src={`${active.path}?v=${active.mtime}`}
                sandbox="allow-scripts allow-downloads"
                style={{ width: '100%', height: '100%', flex: 1, border: 0, background: '#050914' }}
              />
            ) : (
              renderEmptyGuide()
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
