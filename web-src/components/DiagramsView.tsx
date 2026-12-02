import { useEffect, useState } from 'preact/hooks';
import type { DiagramItem, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface DiagramsViewProps {
  lang: Language;
  fetchDiagrams: () => Promise<DiagramItem[]>;
  onRedraw: (name: string) => Promise<void>;
}

export function DiagramsView({ lang, fetchDiagrams, onRedraw }: DiagramsViewProps) {
  const [items, setItems] = useState<DiagramItem[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    const list = await fetchDiagrams();
    setItems(list);
    if (list.length > 0 && !list.some((d) => d.name === selected)) {
      setSelected(list[0].name);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const active = items.find((d) => d.name === selected) ?? items[0] ?? null;

  const redraw = async (name: string) => {
    setBusy(name);
    try {
      await onRedraw(name);
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="scroll-page is-fill-page">
      <div class="rep-split">
        <section class="hud-panel is-fill-panel">
          <div class="panel-head">
            <span>{uiT(lang, 'diagTitle')}</span>
            <small>{items.length}</small>
          </div>
          <div class="panel-body" style={{ gap: '8px' }}>
            {items.length === 0 ? (
              <div style={{ color: 'var(--text-dim)', padding: '12px' }}>{uiT(lang, 'diagEmpty')}</div>
            ) : (
              items.map((d) => (
                <div
                  key={d.name}
                  class={`task-card is-clickable ${active?.name === d.name ? 'is-selected-card' : ''}`}
                  onClick={() => setSelected(d.name)}
                >
                  <div class="task-card-top">
                    <b style={{ color: 'var(--accent-bright)' }}>{d.title}</b>
                    {d.stale && <span class="badge verify">{uiT(lang, 'diagNeedsRedraw')}</span>}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginBottom: '6px' }}>
                    {d.name} {d.sources.length > 0 ? `← ${d.sources[0].name}` : ''}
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
            {active && <small>{active.name}</small>}
          </div>
          <div class="panel-body" style={{ padding: 0, overflow: 'hidden', display: 'flex' }}>
            {active ? (
              <iframe
                title={active.title}
                src={`${active.path}?v=${active.mtime}`}
                sandbox="allow-scripts allow-downloads"
                style={{ width: '100%', height: '100%', flex: 1, border: 0, background: '#050914' }}
              />
            ) : (
              <div style={{ padding: '24px', color: 'var(--text-dim)' }}>{uiT(lang, 'diagEmpty')}</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
