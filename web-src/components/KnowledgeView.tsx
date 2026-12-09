import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  buildKbGraphLayout,
  DEFAULT_KB_GRAPH_LIMIT,
  getKbNeighborhood,
  KB_KIND_COLOR,
  KB_KIND_ORDER,
  selectKbGraphNodes,
  type KbGraphLayout,
  type KbGraphNode,
} from '../../src/core/kbGraph.js';
import type { KbDocRecord, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface KnowledgeViewProps {
  docs: KbDocRecord[];
  lang: Language;
  onInspectDoc: (doc: KbDocRecord) => void;
  onAskLead: (prefill: string) => void;
}

const KIND_LABELS: Record<KbDocRecord['kind'], { zh: string; en: string }> = {
  spec: { zh: '规范', en: 'Spec' },
  rule: { zh: '规则', en: 'Rule' },
  analysis: { zh: '分析', en: 'Analysis' },
  delivery: { zh: '交付', en: 'Delivery' },
  review: { zh: '评审', en: 'Review' },
  evidence: { zh: '证据', en: 'Evidence' },
  doc: { zh: '文档', en: 'Doc' },
};

const LIST_PAGE_STEP = 60;

export function KnowledgeView({ docs, lang, onInspectDoc, onAskLead }: KnowledgeViewProps) {
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | KbDocRecord['kind']>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<{ node: KbGraphNode; x: number; y: number } | null>(null);
  const [question, setQuestion] = useState('');
  const [listCap, setListCap] = useState(LIST_PAGE_STEP);
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number }>({ w: 640, h: 480 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layoutRef = useRef<KbGraphLayout | null>(null);

  const q = search.trim().toLowerCase();

  // Count per category across the full KB
  const countsByKind = useMemo(() => {
    const map: Record<string, number> = {};
    for (const d of docs) {
      map[d.kind] = (map[d.kind] ?? 0) + 1;
    }
    return map;
  }, [docs]);

  const totalCitations = useMemo(() => docs.reduce((sum, d) => sum + d.citedCount, 0), [docs]);

  // Right-hand list filtered results (sorted by citations DESC, capped for instant DOM rendering)
  const visibleList = useMemo(() => {
    const filtered = docs.filter((d) => {
      if (kindFilter !== 'all' && d.kind !== kindFilter) return false;
      if (q && !`${d.id} ${d.title} ${d.path} ${d.tags.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return filtered;
  }, [docs, kindFilter, q]);

  useEffect(() => {
    setListCap(LIST_PAGE_STEP);
  }, [search, kindFilter]);

  // D15: Select top ~150 most-cited nodes (or search matches + their direct neighbors)
  const graphSelection = useMemo(
    () =>
      selectKbGraphNodes(docs, {
        limit: DEFAULT_KB_GRAPH_LIMIT,
        kindFilter,
        search: q,
      }),
    [docs, kindFilter, q],
  );

  // Measure canvas container via ResizeObserver
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(320, Math.round(rect.width || 640));
      const nextH = Math.max(300, Math.round(rect.height || 460));
      setCanvasSize((prev) => (prev.w === nextW && prev.h === nextH ? prev : { w: nextW, h: nextH }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [docs.length]);

  // Compute deterministic category-clustered layout
  const layout = useMemo(
    () => buildKbGraphLayout(graphSelection.nodes, canvasSize.w, canvasSize.h),
    [graphSelection.nodes, canvasSize.w, canvasSize.h],
  );
  layoutRef.current = layout;

  // Clear selection if selected node is no longer in the current graph
  useEffect(() => {
    if (selectedId && !layout.nodeById.has(selectedId)) {
      setSelectedId(null);
    }
  }, [layout, selectedId]);

  const activeNeighborhood = useMemo(
    () => getKbNeighborhood(selectedId, layout.neighbors),
    [selectedId, layout.neighbors],
  );

  // Canvas draw effect (runs only when layout / selection / hover / search changes — zero wasted idle rAF)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvasSize.w;
    const h = canvasSize.h;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const hasSelection = Boolean(selectedId && activeNeighborhood.size > 0);
    const hasSearch = q.length > 0 && graphSelection.matchIds.size > 0;
    const hoveredId = hoveredNode?.node.id ?? null;

    // 1. Category cluster halos & labels
    for (const cluster of layout.clusters) {
      const labelObj = KIND_LABELS[cluster.kind] ?? { zh: cluster.kind, en: cluster.kind };
      const clusterLabel = `${lang === 'zh' ? labelObj.zh : labelObj.en} · ${cluster.count}`;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cluster.cx, cluster.cy, cluster.radius + 8, 0, Math.PI * 2);
      ctx.fillStyle = cluster.color;
      ctx.globalAlpha = hasSelection ? 0.03 : 0.06;
      ctx.fill();

      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = cluster.color;
      ctx.globalAlpha = hasSelection ? 0.14 : 0.28;
      ctx.stroke();
      ctx.restore();

      // Cluster title positioned cleanly at top edge of cluster halo
      const labelY = Math.max(14, cluster.cy - cluster.radius - 12);
      ctx.save();
      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = cluster.color;
      ctx.globalAlpha = hasSelection ? 0.55 : 0.92;
      ctx.fillText(clusterLabel, cluster.cx, labelY);
      ctx.restore();
    }

    // 2. Citation edges (curved subtle edges; bright highlight for selected node's 1-hop edges)
    for (const edge of layout.edges) {
      const src = layout.nodeById.get(edge.from);
      const dst = layout.nodeById.get(edge.to);
      if (!src || !dst) continue;

      const isNeighborEdge = Boolean(selectedId && (edge.from === selectedId || edge.to === selectedId));
      const isHoverEdge = Boolean(hoveredId && (edge.from === hoveredId || edge.to === hoveredId));
      const isSearchEdge =
        hasSearch && (graphSelection.matchIds.has(edge.from) || graphSelection.matchIds.has(edge.to));

      if (hasSelection && !isNeighborEdge && !isHoverEdge) {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
        ctx.lineWidth = 0.7;
      } else if (isNeighborEdge || isHoverEdge) {
        ctx.strokeStyle = isNeighborEdge ? 'rgba(34, 211, 238, 0.85)' : 'rgba(251, 191, 36, 0.75)';
        ctx.lineWidth = isNeighborEdge ? 1.8 : 1.4;
      } else if (isSearchEdge) {
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
        ctx.lineWidth = 1.2;
      } else {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
        ctx.lineWidth = 0.85;
      }

      const mx = (src.x + dst.x) * 0.5 + (dst.y - src.y) * 0.08;
      const my = (src.y + dst.y) * 0.5 - (dst.x - src.x) * 0.08;
      ctx.beginPath();
      ctx.moveTo(src.x, src.y);
      ctx.quadraticCurveTo(mx, my, dst.x, dst.y);
      ctx.stroke();
    }

    // Top hubs to label when no selection is active (capped to avoid text clutter)
    const topLabelIds = new Set(
      [...layout.nodes]
        .sort((a, b) => b.doc.citedCount - a.doc.citedCount)
        .slice(0, 14)
        .map((n) => n.id),
    );

    // 3. Draw nodes
    for (const node of layout.nodes) {
      const isSelected = node.id === selectedId;
      const isNeighbor = hasSelection && activeNeighborhood.has(node.id);
      const isHovered = node.id === hoveredId;
      const isSearchHit = hasSearch && graphSelection.matchIds.has(node.id);

      let alpha = 0.88;
      if (hasSelection) {
        alpha = isSelected || isNeighbor || isHovered ? 1 : 0.14;
      } else if (hasSearch) {
        alpha = isSearchHit || isHovered ? 1 : 0.2;
      }

      ctx.save();
      ctx.globalAlpha = alpha;

      // Outer glow ring for selected, hovered, or search match
      if (isSelected || isHovered || isSearchHit) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + (isSelected ? 5 : 3.5), 0, Math.PI * 2);
        ctx.strokeStyle = isSelected ? '#ffffff' : isSearchHit ? '#fbbf24' : '#e2e8f0';
        ctx.lineWidth = isSelected ? 2 : 1.4;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
      ctx.fillStyle = node.color;
      ctx.fill();

      if (isSelected) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, Math.max(2.2, node.radius * 0.42), 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
      ctx.restore();
    }

    // 4. Draw crisp non-overlapping labels (selected + hovered first, then neighbors / search / top hubs with bbox collision check)
    const shouldLabel = (node: KbGraphNode) => {
      if (node.id === selectedId || node.id === hoveredId) return true;
      if (hasSelection) return activeNeighborhood.has(node.id);
      if (hasSearch) return graphSelection.matchIds.has(node.id) && graphSelection.matchIds.size <= 24;
      return topLabelIds.has(node.id);
    };

    const labelCandidates = layout.nodes
      .filter(shouldLabel)
      .sort((a, b) => {
        const aPrio = a.id === selectedId ? 3 : a.id === hoveredId ? 2 : 0;
        const bPrio = b.id === selectedId ? 3 : b.id === hoveredId ? 2 : 0;
        if (bPrio !== aPrio) return bPrio - aPrio;
        return b.doc.citedCount - a.doc.citedCount;
      });

    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    for (const node of labelCandidates) {
      const isSelected = node.id === selectedId;
      const isHovered = node.id === hoveredId;
      const label = isSelected
        ? `${node.id} · ${node.doc.title.slice(0, 18)}${node.doc.title.length > 18 ? '…' : ''}`
        : node.id;

      const textW = ctx.measureText(label).width;
      const boxW = textW + 8;
      const boxH = 13;
      const pillX = Math.max(4, Math.min(w - boxW - 4, node.x - boxW / 2));
      const pillY = Math.max(4, Math.min(h - boxH - 4, node.y + node.radius + 3));
      const box = { x1: pillX - 2, y1: pillY - 2, x2: pillX + boxW + 2, y2: pillY + boxH + 2 };

      if (!isSelected && !isHovered) {
        const collides = placedBoxes.some(
          (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2),
        );
        if (collides) continue;
      }
      placedBoxes.push(box);

      ctx.save();
      ctx.fillStyle = isSelected ? 'rgba(15, 23, 42, 0.94)' : 'rgba(5, 9, 20, 0.78)';
      ctx.fillRect(pillX, pillY, boxW, boxH);
      ctx.fillStyle = isSelected ? '#ffffff' : '#e2e8f0';
      ctx.fillText(label, pillX + boxW / 2, pillY + 9.5);
      ctx.restore();
    }
  }, [layout, canvasSize, selectedId, activeNeighborhood, hoveredNode, q, graphSelection.matchIds, lang]);

  const findNodeAt = (mx: number, my: number): KbGraphNode | null => {
    const cur = layoutRef.current;
    if (!cur) return null;
    let best: KbGraphNode | null = null;
    let bestDist = Infinity;
    for (const node of cur.nodes) {
      const hitR = Math.max(11, node.radius + 5);
      const d = Math.hypot(mx - node.x, my - node.y);
      if (d <= hitR && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  };

  const handleCanvasClick = (ev: MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const hit = findNodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
    if (!hit) {
      setSelectedId(null);
      return;
    }
    if (hit.id === selectedId) {
      // Clicking an already-selected node opens its full dossier
      onInspectDoc(hit.doc);
    } else {
      setSelectedId(hit.id);
    }
  };

  const handleCanvasMove = (ev: MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const hit = findNodeAt(mx, my);
    if (hit) {
      setHoveredNode({ node: hit, x: mx, y: my });
    } else if (hoveredNode !== null) {
      setHoveredNode(null);
    }
  };

  const selectedNode = selectedId ? layout.nodeById.get(selectedId) ?? null : null;
  const selectedNeighborCount = selectedId ? (layout.neighbors.get(selectedId)?.size ?? 0) : 0;

  const askDocs = () => {
    if (!question.trim()) return;
    onAskLead(`[KB Search] ${question.trim()}`);
    setQuestion('');
  };

  if (docs.length === 0) {
    return (
      <div class="scroll-page is-fill-page">
        <section class="hud-panel is-fill-panel" style={{ padding: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
            {lang === 'zh' ? '知识库尚未导入文档' : 'Knowledge Base Is Empty'}
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-dim)', lineHeight: 1.6, maxWidth: '660px' }}>
            {lang === 'zh'
              ? '当前 hub.db 的 kb_docs 表中暂无知识文档。可以在 .tmpa/config.json 中配置 kbRoots 指向知识库根目录，并通过通用导入包（kb 字段）导入索引与引用关系。'
              : 'No knowledge base documents are indexed yet. Configure kbRoots in .tmpa/config.json and import KB documents & citation references via the import bundle.'}
          </div>
          <pre
            class="report-pre"
            style={{
              margin: 0,
              maxWidth: '580px',
              padding: '12px 14px',
              fontSize: '11.5px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '6px',
            }}
          >{`{
  "kbRoots": [
    { "name": "docs-kb", "path": "/path/to/knowledge-base" }
  ]
}`}</pre>
        </section>
      </div>
    );
  }

  const displayedList = visibleList.slice(0, listCap);

  return (
    <div class="scroll-page is-fill-page">
      <div class="split-2col">
        {/* Left: Category-Clustered Top-150 Canvas Citation Graph (D15) */}
        <section class="hud-panel is-fill-panel" style={{ position: 'relative' }}>
          <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <span>{uiT(lang, 'kbGraphTitle')}</span>
            <small style={{ fontFamily: 'var(--font-mono)' }}>
              {lang === 'zh'
                ? `图谱展示 ${layout.nodes.length} / ${docs.length.toLocaleString()} 篇 · ${layout.edges.length} 条引用 · 共 ${totalCitations.toLocaleString()} 次被引用`
                : `Showing ${layout.nodes.length} / ${docs.length.toLocaleString()} docs · ${layout.edges.length} edges · ${totalCitations.toLocaleString()} citations`}
            </small>
          </div>

          {/* Category Legend */}
          <div
            style={{
              padding: '6px 10px',
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              alignItems: 'center',
              fontSize: '11px',
              fontFamily: 'var(--font-mono)',
            }}
          >
            {layout.clusters.map((c) => {
              const lbl = KIND_LABELS[c.kind] ?? { zh: c.kind, en: c.kind };
              return (
                <button
                  key={c.kind}
                  type="button"
                  class={`fx-chip ${kindFilter === c.kind ? 'is-active' : ''}`}
                  style={{ padding: '2px 7px', fontSize: '10.5px' }}
                  onClick={() => setKindFilter((prev) => (prev === c.kind ? 'all' : c.kind))}
                >
                  <span
                    style={{
                      display: 'inline-block',
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      background: c.color,
                      marginRight: '5px',
                    }}
                  />
                  {lang === 'zh' ? lbl.zh : lbl.en} ({c.count})
                </button>
              );
            })}
            <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontSize: '10.5px' }}>
              {lang === 'zh' ? '点选节点高亮邻居 · 再次点击打开详情' : 'Click node to highlight neighbors · Click again to inspect'}
            </span>
          </div>

          <div
            class="panel-body"
            style={{ padding: '6px', overflow: 'hidden', display: 'flex', position: 'relative' }}
          >
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              onMouseMove={handleCanvasMove}
              onMouseLeave={() => setHoveredNode(null)}
              style={{
                width: '100%',
                height: '100%',
                flex: 1,
                minHeight: '320px',
                cursor: hoveredNode ? 'pointer' : 'default',
              }}
            />

            {hoveredNode && (
              <div
                style={{
                  position: 'absolute',
                  left: `${Math.min(canvasSize.w - 240, Math.max(12, hoveredNode.x + 14))}px`,
                  top: `${Math.min(canvasSize.h - 90, Math.max(12, hoveredNode.y - 10))}px`,
                  maxWidth: '230px',
                  padding: '7px 10px',
                  background: 'rgba(6, 10, 22, 0.94)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: '6px',
                  pointerEvents: 'none',
                  fontSize: '11px',
                  zIndex: 5,
                }}
              >
                <div style={{ fontFamily: 'var(--font-mono)', color: hoveredNode.node.color, fontWeight: 600 }}>
                  {hoveredNode.node.id} · {hoveredNode.node.doc.kind.toUpperCase()}
                </div>
                <div style={{ color: 'var(--text-primary)', marginTop: '2px', lineHeight: 1.35 }}>
                  {hoveredNode.node.doc.title.slice(0, 80)}
                </div>
                <div style={{ color: 'var(--text-muted)', marginTop: '3px', fontFamily: 'var(--font-mono)', fontSize: '10px' }}>
                  {lang === 'zh'
                    ? `被引用 ${hoveredNode.node.doc.citedCount} · 图内邻居 ${layout.neighbors.get(hoveredNode.node.id)?.size ?? 0}`
                    : `Cited ${hoveredNode.node.doc.citedCount} · Neighbors ${layout.neighbors.get(hoveredNode.node.id)?.size ?? 0}`}
                </div>
              </div>
            )}
          </div>

          {selectedNode && (
            <div
              style={{
                padding: '8px 12px',
                borderTop: '1px solid var(--border-subtle)',
                background: 'rgba(15, 23, 42, 0.65)',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
                fontSize: '11.5px',
              }}
            >
              <span
                class="badge working"
                style={{ borderColor: selectedNode.color, color: selectedNode.color }}
              >
                {selectedNode.id}
              </span>
              <strong style={{ color: 'var(--text-primary)', flex: 1, minWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedNode.doc.title}
              </strong>
              <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
                {lang === 'zh'
                  ? `被引用 ${selectedNode.doc.citedCount} · 高亮邻居 ${selectedNeighborCount}`
                  : `Cited ${selectedNode.doc.citedCount} · ${selectedNeighborCount} neighbors`}
              </span>
              <button type="button" class="btn btn-hud" onClick={() => onInspectDoc(selectedNode.doc)}>
                {lang === 'zh' ? '查看详情' : 'Inspect'}
              </button>
              <button type="button" class="btn" onClick={() => setSelectedId(null)}>
                {lang === 'zh' ? '取消选中' : 'Clear'}
              </button>
            </div>
          )}
        </section>

        {/* Right: KB Q&A + Searchable Capped Document List */}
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
                style={{ flex: 1, minWidth: '160px' }}
                value={search}
                onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
                placeholder={uiT(lang, 'kbTagsFilter')}
              />
              <div class="seg-row" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  class={`fx-chip ${kindFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setKindFilter('all')}
                >
                  {lang === 'zh' ? '全部' : 'all'} ({docs.length.toLocaleString()})
                </button>
                {KB_KIND_ORDER.filter((k) => (countsByKind[k] ?? 0) > 0).map((k) => (
                  <button
                    key={k}
                    type="button"
                    class={`fx-chip ${kindFilter === k ? 'is-active' : ''}`}
                    onClick={() => setKindFilter(k)}
                  >
                    {lang === 'zh' ? KIND_LABELS[k].zh : k} ({countsByKind[k]})
                  </button>
                ))}
              </div>
            </div>
            <div class="panel-body" style={{ gap: '8px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                {lang === 'zh'
                  ? `匹配 ${visibleList.length.toLocaleString()} 篇（显示前 ${displayedList.length} 篇）`
                  : `${visibleList.length.toLocaleString()} matching (showing ${displayedList.length})`}
              </div>
              {displayedList.map((doc) => {
                const isSelected = selectedId === doc.id;
                const color = KB_KIND_COLOR[doc.kind] ?? '#94a3b8';
                return (
                  <div
                    key={doc.id}
                    class={`task-card is-clickable ${isSelected ? 'is-selected-card' : ''}`}
                    onClick={() => {
                      if (layout.nodeById.has(doc.id)) {
                        setSelectedId(doc.id);
                      } else {
                        onInspectDoc(doc);
                      }
                    }}
                  >
                    <div class="task-card-top">
                      <span class="badge" style={{ borderColor: color, color }}>
                        {doc.id} · {lang === 'zh' ? (KIND_LABELS[doc.kind]?.zh ?? doc.kind) : doc.kind.toUpperCase()}
                      </span>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <small style={{ color: 'var(--accent-bright)', fontFamily: 'var(--font-mono)' }}>
                          {uiT(lang, 'kbCitationsCount')}: {doc.citedCount}
                        </small>
                        <button
                          type="button"
                          class="btn"
                          style={{ padding: '2px 6px', fontSize: '10px' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onInspectDoc(doc);
                          }}
                        >
                          {lang === 'zh' ? '详情' : 'Open'}
                        </button>
                      </div>
                    </div>
                    <div style={{ fontWeight: 500 }}>{doc.title}</div>
                    <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{doc.path}</small>
                  </div>
                );
              })}
              {visibleList.length > displayedList.length && (
                <button
                  type="button"
                  class="btn"
                  style={{ alignSelf: 'center', marginTop: '4px' }}
                  onClick={() => setListCap((c) => c + LIST_PAGE_STEP)}
                >
                  {lang === 'zh'
                    ? `加载更多（剩余 ${(visibleList.length - displayedList.length).toLocaleString()} 篇）`
                    : `Load more (${(visibleList.length - displayedList.length).toLocaleString()} remaining)`}
                </button>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
