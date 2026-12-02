import { useEffect, useRef, useState } from 'preact/hooks';
import type { KbDocRecord, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface KnowledgeViewProps {
  docs: KbDocRecord[];
  lang: Language;
  onInspectDoc: (doc: KbDocRecord) => void;
  onAskLead: (prefill: string) => void;
}

const KIND_COLOR: Record<KbDocRecord['kind'], string> = {
  spec: '#22d3ee',
  rule: '#a855f7',
  analysis: '#f59e0b',
  delivery: '#34d399',
  review: '#60a5fa',
  evidence: '#f472b6',
  doc: '#94a3b8',
};

export function KnowledgeView({ docs, lang, onInspectDoc, onAskLead }: KnowledgeViewProps) {
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | KbDocRecord['kind']>('all');
  const [question, setQuestion] = useState('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const q = search.trim().toLowerCase();
  const visible = docs.filter((d) => {
    if (kindFilter !== 'all' && d.kind !== kindFilter) return false;
    if (q && !`${d.id} ${d.title} ${d.path} ${d.tags.join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const totalCitations = docs.reduce((sum, d) => sum + d.citedCount, 0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const positions = new Map<string, { x: number; y: number; doc: KbDocRecord }>();

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(320, rect.width || 540);
      const h = Math.max(260, rect.height || 420);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const cx = w * 0.5;
      const cy = h * 0.5;
      const R = Math.min(w, h) * 0.36;

      positions.clear();
      docs.forEach((doc, idx) => {
        const a = (idx / Math.max(1, docs.length)) * Math.PI * 2 - Math.PI / 2;
        const dist = doc.citedCount >= 10 ? R * 0.48 : R * (0.88 + (idx % 3) * 0.14);
        positions.set(doc.id, {
          x: cx + Math.cos(a) * dist,
          y: cy + Math.sin(a) * dist,
          doc,
        });
      });

      // Citation edges
      ctx.lineWidth = 1;
      for (const [id, p] of positions.entries()) {
        for (const ref of p.doc.refs) {
          const target = positions.get(ref);
          if (!target) continue;
          const lit = !q || p.doc.title.toLowerCase().includes(q) || id.toLowerCase().includes(q);
          ctx.strokeStyle = lit ? 'rgba(34, 211, 238, 0.38)' : 'rgba(148, 163, 184, 0.12)';
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(target.x, target.y);
          ctx.stroke();
        }
      }

      // Nodes
      for (const [id, p] of positions.entries()) {
        const color = KIND_COLOR[p.doc.kind] ?? '#22d3ee';
        const hit = visible.some((v) => v.id === id);
        const rad = 5 + Math.min(8, Math.sqrt(p.doc.citedCount) * 1.8);
        ctx.globalAlpha = hit ? 1 : 0.25;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.fillText(id, p.x, p.y + rad + 12);
      }
      ctx.globalAlpha = 1;
    };

    draw();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => draw());
      ro.observe(canvas);
    }

    const handleClick = (ev: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const mx = ev.clientX - r.left;
      const my = ev.clientY - r.top;
      for (const p of positions.values()) {
        if (Math.hypot(mx - p.x, my - p.y) <= 18) {
          onInspectDoc(p.doc);
          return;
        }
      }
    };
    canvas.onclick = handleClick;
    return () => {
      canvas.onclick = null;
      ro?.disconnect();
    };
  }, [docs, visible, q]);

  const askDocs = () => {
    if (!question.trim()) return;
    onAskLead(`[KB Search] ${question.trim()}`);
    setQuestion('');
  };

  return (
    <div class="scroll-page is-fill-page">
      <div class="split-2col">
        {/* Left: Citation Graph */}
        <section class="hud-panel is-fill-panel">
          <div class="panel-head">
            <span>{uiT(lang, 'kbGraphTitle')}</span>
            <small>
              {docs.length} {uiT(lang, 'kbDocsCount')} · {totalCitations} {uiT(lang, 'kbCitationsCount')}
            </small>
          </div>
          <div class="panel-body" style={{ padding: '6px', overflow: 'hidden', display: 'flex' }}>
            <canvas ref={canvasRef} style={{ width: '100%', height: '100%', flex: 1, minHeight: '280px', cursor: 'pointer' }} />
          </div>
        </section>

        {/* Right: KB Q&A + Document Search */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', minHeight: 0, height: '100%' }}>
          <section class="hud-panel" style={{ flex: 'none' }}>
            <div class="panel-head">
              <span>{uiT(lang, 'kbQaTitle')}</span>
            </div>
            <div class="panel-body" style={{ flexDirection: 'row', alignItems: 'center', gap: '8px' }}>
              <input
                class="hud-search-input"
                style={{ flex: 1 }}
                value={question}
                onInput={(e) => setQuestion((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') askDocs();
                }}
                placeholder={uiT(lang, 'kbQaPlaceholder')}
              />
              <button type="button" class="btn btn-pass" onClick={askDocs}>
                {uiT(lang, 'kbAskBtn')}
              </button>
            </div>
          </section>

          <section class="hud-panel is-fill-panel">
            <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
              <input
                class="hud-search-input"
                style={{ flex: 1 }}
                value={search}
                onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
                placeholder={uiT(lang, 'kbTagsFilter')}
              />
              <div class="seg-row">
                {(['all', 'spec', 'analysis', 'delivery', 'review', 'rule'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    class={`fx-chip ${kindFilter === k ? 'is-active' : ''}`}
                    onClick={() => setKindFilter(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
            <div class="panel-body" style={{ maxHeight: '300px' }}>
              {visible.map((doc) => (
                <div key={doc.id} class="task-card is-clickable" onClick={() => onInspectDoc(doc)}>
                  <div class="task-card-top">
                    <span class="badge working">{doc.id} · {doc.kind.toUpperCase()}</span>
                    <small style={{ color: 'var(--accent-bright)', fontFamily: 'var(--font-mono)' }}>
                      {uiT(lang, 'kbCitationsCount')}: {doc.citedCount}
                    </small>
                  </div>
                  <div style={{ fontWeight: 500 }}>{doc.title}</div>
                  <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{doc.path}</small>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
