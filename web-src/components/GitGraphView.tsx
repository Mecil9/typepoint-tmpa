import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  buildGitGraphLayout,
  isTrunkBranch,
  type GitGraphMode,
  type GitGraphNode,
} from '../../src/core/gitGraphLayout.js';
import type { GitGraphPayload, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface GitGraphViewProps {
  lang: Language;
  fetchGitGraph: (repoId?: string) => Promise<GitGraphPayload | null>;
  onInspectCommit: (sha: string, repoId?: string) => Promise<void>;
}

const GROUP_COLORS = [
  '#34d399', // 0: main / trunk emerald
  '#38bdf8', // 1: sky cyan
  '#a78bfa', // 2: violet
  '#fbbf24', // 3: amber
  '#f472b6', // 4: rose
  '#2dd4bf', // 5: teal
  '#fb923c', // 6: orange
  '#60a5fa', // 7: blue
];

function fmtLocalMmDd(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fmtLocalHm(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function shortWorktreeLabel(wtPath: string): string {
  const parts = wtPath.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length >= 2 && (parts.at(-1) === 'TypePoint' || parts.at(-1) === 'typept')) {
    return parts.at(-2)!;
  }
  return parts.at(-1) ?? wtPath;
}

export function GitGraphView({ lang, fetchGitGraph, onInspectCommit }: GitGraphViewProps) {
  const [graph, setGraph] = useState<GitGraphPayload | null>(null);
  const [activeRepoId, setActiveRepoId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<GitGraphMode>('overview');
  const [days, setDays] = useState<number>(7);
  const [selectedLines, setSelectedLines] = useState<Set<string>>(() => new Set());
  const [openLines, setOpenLines] = useState<Set<string>>(() => new Set());
  const [expandedEdges, setExpandedEdges] = useState<Set<string>>(() => new Set());
  const [selectedSha, setSelectedSha] = useState<string>('');
  const [hoveredSha, setHoveredSha] = useState<string>('');
  const [search, setSearch] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadRepo = async (repoId?: string) => {
    setLoading(true);
    try {
      const next = await fetchGitGraph(repoId);
      setGraph(next);
      if (next?.repoId) setActiveRepoId(next.repoId);
      setSelectedLines(new Set());
      setOpenLines(new Set());
      setExpandedEdges(new Set());
      setSelectedSha('');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRepo();
  }, []);

  const layout = useMemo(() => {
    if (!graph || graph.commits.length === 0) return null;
    return buildGitGraphLayout(graph, {
      mode,
      days,
      lines: selectedLines,
      q: search,
      expand: expandedEdges,
      openLines,
      perLine: 4,
    });
  }, [graph, mode, days, selectedLines, search, expandedEdges, openLines]);

  const repos = graph?.repos ?? [];
  const currentRepoId = activeRepoId || graph?.repoId || repos[0]?.id || undefined;
  const activeRepoMeta = repos.find((r) => r.id === currentRepoId) ?? null;

  const repoSelector = repos.length > 0 && (
    <div class="seg-row" style={{ flexWrap: 'wrap' }}>
      {repos.map((r) => (
        <button
          key={r.id}
          type="button"
          class={`fx-chip ${currentRepoId === r.id ? 'is-active' : ''}`}
          title={`${r.path}${r.branch ? ` (${r.branch})` : ''}${r.valid ? '' : lang === 'zh' ? ' · 非 Git 仓或路径不存在' : ' · Not a Git repo or missing'}`}
          onClick={() => void loadRepo(r.id)}
        >
          <span
            style={{
              display: 'inline-block',
              width: '6px',
              height: '6px',
              borderRadius: '50%',
              marginRight: '5px',
              background: r.valid ? 'var(--ok)' : 'var(--danger)',
              verticalAlign: 'middle',
            }}
          />
          {r.name}
          {r.branch ? ` (${r.branch})` : ''}
        </button>
      ))}
    </div>
  );

  if (loading && !graph) {
    return (
      <div class="scroll-page is-fill-page">
        <div class="hud-panel is-fill-panel" style={{ padding: '24px', color: 'var(--text-dim)' }}>
          {lang === 'zh' ? '正在读取 Git 拓扑…' : 'Loading Git topology…'}
        </div>
      </div>
    );
  }

  if (!graph || graph.commits.length === 0 || !layout) {
    return (
      <div class="scroll-page is-fill-page">
        {repos.length > 1 && (
          <section class="filter-bar" style={{ flexShrink: 0 }}>
            <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
              {uiT(lang, 'gitTitle')}
            </strong>
            {repoSelector}
          </section>
        )}
        <div class="hud-panel is-fill-panel" style={{ padding: '28px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
            {uiT(lang, 'gitEmpty')}
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-dim)', lineHeight: 1.6, maxWidth: '720px' }}>
            {lang === 'zh'
              ? '当前检查的工作目录不是有效的 Git 仓库（或尚无提交）。如果中枢目录与代码仓库分离，或项目包含多个子仓库，请在项目配置 .tmpa/config.json（或根目录 tmpa.config.json）中添加 gitRepos 列表：'
              : 'The current workspace root is not a valid Git repository (or has no commits yet). If your hub directory is separate from your source repositories, or your project spans multiple repos, add gitRepos to .tmpa/config.json (or tmpa.config.json):'}
          </div>
          {activeRepoMeta && (
            <div style={{ fontSize: '11px', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
              {lang === 'zh' ? '当前检查路径：' : 'Checked path: '}
              <code>{activeRepoMeta.path}</code>
            </div>
          )}
          <pre
            class="report-pre"
            style={{
              margin: 0,
              maxWidth: '640px',
              padding: '12px 14px',
              fontSize: '11.5px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '6px',
            }}
          >{`{
  "gitRepos": [
    { "name": "main-repo", "path": "/path/to/main-repo" },
    { "name": "sub-repo", "path": "/path/to/sub-repo" }
  ]
}`}</pre>
        </div>
      </div>
    );
  }

  const toggleLine = (line: string) => {
    setSelectedLines((prev) => {
      if (!line) return new Set();
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  };

  const toggleOpenLine = (line: string) => {
    setOpenLines((prev) => {
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      return next;
    });
  };

  const toggleExpandEdge = (edgeKey: string) => {
    setExpandedEdges((prev) => {
      const next = new Set(prev);
      if (next.has(edgeKey)) next.delete(edgeKey);
      else next.add(edgeKey);
      return next;
    });
  };

  const handleSelectCommit = (sha: string) => {
    setSelectedSha(sha);
    void onInspectCommit(sha, currentRepoId);
  };

  // Fixed native-pixel geometry (1:1 crisp rendering, never squashed!)
  const ROW_H = mode === 'minimal' ? 32 : 28;
  const LANE_W = mode === 'minimal' ? 36 : 22;
  const LEFT_PAD = 58;
  const TOP_PAD = 46;
  const graphRightX = LEFT_PAD + layout.totalLanes * LANE_W + 76;
  const LABEL_AREA_W = 660;
  const svgW = Math.max(960, graphRightX + LABEL_AREA_W);
  const svgH = Math.max(320, TOP_PAD + layout.nodes.length * ROW_H + 30);

  const laneX = (lane: number) => LEFT_PAD + lane * LANE_W;
  const rowY = (row: number) => TOP_PAD + row * ROW_H;
  const groupColor = (gIdx: number) => GROUP_COLORS[gIdx % GROUP_COLORS.length];

  const jumpToWorktree = (sha: string) => {
    const hit = layout.nodeBySha.get(sha);
    if (hit && scrollRef.current) {
      setSelectedSha(sha);
      const targetY = Math.max(0, rowY(hit.row) - 140);
      scrollRef.current.scrollTo({ top: targetY, behavior: 'smooth' });
    } else {
      handleSelectCommit(sha);
    }
  };

  // Precompute local date dividers
  const dayDividers: Array<{ row: number; label: string }> = [];
  let lastDay = '';
  for (const n of layout.nodes) {
    const label = fmtLocalMmDd(n.ts);
    if (label !== lastDay) {
      dayDividers.push({ row: n.row, label });
      lastDay = label;
    }
  }

  return (
    <div class="scroll-page is-fill-page" style={{ gap: '8px' }}>
      {/* Top 2-Row Compact Controls */}
      <section class="hud-panel" style={{ flex: 'none', padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
            {uiT(lang, 'gitTitle')}
          </strong>
          {repoSelector}
          <span style={{ width: '1px', height: '16px', background: 'var(--border-subtle)' }} />
          <div class="seg-row">
            {(
              [
                ['minimal', lang === 'zh' ? '极简' : 'Minimal'],
                ['overview', lang === 'zh' ? '概览' : 'Overview'],
                ['all', lang === 'zh' ? '全部提交' : 'All'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                class={`fx-chip ${mode === k ? 'is-active' : ''}`}
                onClick={() => {
                  setMode(k);
                  setExpandedEdges(new Set());
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <span style={{ width: '1px', height: '16px', background: 'var(--border-subtle)' }} />
          <div class="seg-row">
            {(
              [
                [3, lang === 'zh' ? '3天' : '3d'],
                [7, lang === 'zh' ? '7天' : '7d'],
                [30, lang === 'zh' ? '30天' : '30d'],
                [0, lang === 'zh' ? '全部时间' : 'All'],
              ] as const
            ).map(([dVal, label]) => (
              <button
                key={dVal}
                type="button"
                class={`fx-chip ${days === dVal ? 'is-active' : ''}`}
                onClick={() => {
                  setDays(dVal);
                  setExpandedEdges(new Set());
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            class="hud-search-input"
            style={{ marginLeft: 'auto', minWidth: '200px' }}
            value={search}
            onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
            placeholder={uiT(lang, 'gitSearchPlaceholder')}
          />
        </div>

        {/* Row 2: Branch-Line Swimlane Filters + Stats Summary */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
          <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
            {lang === 'zh' ? '分支线:' : 'Lines:'}
          </small>
          <button
            type="button"
            class={`fx-chip ${selectedLines.size === 0 ? 'is-active' : ''}`}
            style={{ padding: '2px 8px', fontSize: '11px' }}
            onClick={() => toggleLine('')}
          >
            {lang === 'zh' ? '全部' : 'All'}
          </button>
          {layout.allLines.slice(0, 10).map(([lineName, cnt]) => {
            const gMatch = layout.groups.find((g) => g.name === lineName);
            const dotColor = gMatch ? groupColor(gMatch.colorIndex) : 'var(--text-muted)';
            const isOn = selectedLines.has(lineName);
            return (
              <button
                key={lineName}
                type="button"
                class={`fx-chip ${isOn ? 'is-active' : ''}`}
                style={{ padding: '2px 8px', fontSize: '11px' }}
                onClick={() => toggleLine(lineName)}
              >
                <span
                  style={{
                    display: 'inline-block',
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    background: dotColor,
                    marginRight: '5px',
                  }}
                />
                {lineName === 'main' || lineName === 'master' ? lineName : `${lineName}/`} ({cnt})
              </button>
            );
          })}
          <small style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
            {lang === 'zh'
              ? `${layout.totals.branches} 分支 · ${layout.totals.commits} 提交 · ${layout.totals.tags} 标签 · ${layout.totals.worktrees} worktree · 当前显示 ${layout.nodes.length} 节点`
              : `${layout.totals.branches} branches · ${layout.totals.commits} commits · ${layout.totals.tags} tags · ${layout.totals.worktrees} worktrees · ${layout.nodes.length} nodes`}
          </small>
        </div>
      </section>

      {/* Main Split: Left Topological Swimlane SVG + Right Worktree Sidebar */}
      <div style={{ display: 'flex', gap: '10px', flex: 1, minHeight: 0, overflow: 'hidden' }}>
        <section class="hud-panel is-fill-panel" style={{ flex: 1, minWidth: 0 }}>
          <div ref={scrollRef} class="panel-body" style={{ padding: '8px 10px', overflow: 'auto', display: 'block' }}>
            {layout.nodes.length === 0 ? (
              <div style={{ padding: '28px', color: 'var(--text-dim)', fontSize: '12.5px' }}>
                {lang === 'zh'
                  ? '当前时间范围或分支线过滤下没有节点。请点击「全部时间」或清除筛选。'
                  : 'No commits in the selected time range or branch filter. Try selecting "All" time or clearing filters.'}
              </div>
            ) : (
              <svg
                width={svgW}
                height={svgH}
                viewBox={`0 0 ${svgW} ${svgH}`}
                style={{ display: 'block', flexShrink: 0 }}
              >
                {/* 1. Subtle vertical swimlane column tints & column headers */}
                {layout.groups.map((grp) => {
                  const col = groupColor(grp.colorIndex);
                  const gx = laneX(grp.fromLane);
                  const gw = Math.max(LANE_W, grp.width * LANE_W);
                  const hiddenCnt = layout.hiddenHeads.get(grp.name) ?? 0;
                  const isOpen = openLines.has(grp.name);
                  const label = grp.name === 'main' || grp.name === 'master' ? grp.name : `${grp.name}/`;
                  return (
                    <g key={grp.name}>
                      <rect
                        x={gx - LANE_W * 0.45}
                        y={28}
                        width={gw}
                        height={svgH - 36}
                        fill={col}
                        fill-opacity="0.035"
                        rx="4"
                      />
                      <text
                        x={gx - 2}
                        y={16}
                        fill={col}
                        font-size="11"
                        font-weight="700"
                        font-family="JetBrains Mono, monospace"
                      >
                        {label}
                      </text>
                      {hiddenCnt > 0 && (
                        <g
                          style={{ cursor: 'pointer' }}
                          onClick={() => toggleOpenLine(grp.name)}
                        >
                          <title>
                            {lang === 'zh'
                              ? `展开 ${grp.name} 线上较早的 ${hiddenCnt} 个分支头`
                              : `Expand ${hiddenCnt} older branch heads on ${grp.name}`}
                          </title>
                          <rect
                            x={gx - 2}
                            y={21}
                            width={String(hiddenCnt).length * 6 + 44}
                            height={15}
                            rx="7"
                            fill="rgba(34, 211, 238, 0.14)"
                            stroke={col}
                            stroke-opacity="0.55"
                            stroke-width="1"
                          />
                          <text
                            x={gx + 4}
                            y={31.5}
                            fill={col}
                            font-size="9.5"
                            font-family="JetBrains Mono, monospace"
                          >
                            +{hiddenCnt} ▸
                          </text>
                        </g>
                      )}
                      {isOpen && hiddenCnt === 0 && (
                        <g style={{ cursor: 'pointer' }} onClick={() => toggleOpenLine(grp.name)}>
                          <rect
                            x={gx - 2}
                            y={21}
                            width={42}
                            height={15}
                            rx="7"
                            fill="rgba(148, 163, 184, 0.14)"
                            stroke={col}
                            stroke-opacity="0.45"
                          />
                          <text x={gx + 4} y={31.5} fill="#cbd5e1" font-size="9.5" font-family="JetBrains Mono, monospace">
                            ▾ {lang === 'zh' ? '收起' : 'Fold'}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* 2. Local calendar date horizontal dividers */}
                {dayDividers.map((dd) => {
                  const yLine = rowY(dd.row) - ROW_H / 2;
                  return (
                    <g key={`${dd.row}-${dd.label}`}>
                      <line
                        x1={0}
                        x2={svgW}
                        y1={yLine}
                        y2={yLine}
                        stroke="rgba(148, 163, 184, 0.12)"
                        stroke-dasharray="3 4"
                      />
                      <text
                        x={4}
                        y={rowY(dd.row) + 4}
                        fill="#64748b"
                        font-size="10"
                        font-family="JetBrains Mono, monospace"
                      >
                        {dd.label}
                      </text>
                    </g>
                  );
                })}

                {/* 3. Hover / Selected horizontal row highlight band */}
                {layout.nodes.map((n) => {
                  const isSel = n.sha === selectedSha;
                  const isHov = n.sha === hoveredSha;
                  if (!isSel && !isHov) return null;
                  return (
                    <rect
                      key={`bg-${n.sha}`}
                      x={LEFT_PAD - 12}
                      y={rowY(n.row) - ROW_H / 2}
                      width={svgW - LEFT_PAD + 12}
                      height={ROW_H}
                      rx="4"
                      fill={isSel ? 'rgba(56, 189, 248, 0.13)' : 'rgba(255, 255, 255, 0.04)'}
                      pointer-events="none"
                    />
                  );
                })}

                {/* 4. Topological branch rails & smooth Bezier fork/merge curves */}
                {layout.edges.map((e) => {
                  const a = layout.nodeBySha.get(e.from);
                  if (!a) return null;
                  const b = e.to ? layout.nodeBySha.get(e.to) : null;
                  const col = groupColor(a.group);
                  const x1 = laneX(a.lane);
                  const y1 = rowY(a.row);
                  if (!b) {
                    return (
                      <path
                        key={e.key}
                        d={`M ${x1} ${y1} V ${y1 + ROW_H * 0.72}`}
                        fill="none"
                        stroke={col}
                        stroke-width="2"
                        stroke-opacity="0.35"
                        stroke-dasharray="3 3"
                        pointer-events="none"
                      />
                    );
                  }
                  const x2 = laneX(b.lane);
                  const y2 = rowY(b.row);
                  const isStraight = x1 === x2;
                  const bendY = Math.max(y1, y2 - ROW_H * 1.15);
                  const dPath = isStraight
                    ? `M ${x1} ${y1} V ${y2}`
                    : `M ${x1} ${y1} V ${bendY} C ${x1} ${y2 - ROW_H * 0.25}, ${x2} ${bendY + ROW_H * 0.25}, ${x2} ${y2}`;
                  return (
                    <path
                      key={e.key}
                      d={dPath}
                      fill="none"
                      stroke={col}
                      stroke-width={a.group === b.group ? '2.1' : '1.7'}
                      stroke-opacity={a.group === b.group ? '0.82' : '0.62'}
                      pointer-events="none"
                    />
                  );
                })}

                {/* 5. Clickable "+N" folded plain-commit pills on edges */}
                {layout.edges.map((e) => {
                  if (e.skipped <= 0) return null;
                  const a = layout.nodeBySha.get(e.from);
                  if (!a) return null;
                  const b = e.to ? layout.nodeBySha.get(e.to) : null;
                  const yMid = rowY(a.row) + Math.min(ROW_H * 0.6, ((b ? rowY(b.row) : rowY(a.row) + ROW_H * 1.5) - rowY(a.row)) * 0.48);
                  const x = laneX(a.lane) + 6;
                  const text = `+${e.skipped}`;
                  const pillW = text.length * 6 + 10;
                  return (
                    <g
                      key={`fold-${e.key}`}
                      style={{ cursor: 'pointer' }}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggleExpandEdge(e.key);
                      }}
                    >
                      <title>
                        {lang === 'zh'
                          ? `点击展开折叠的 ${e.skipped} 个普通提交`
                          : `Click to expand ${e.skipped} folded commits`}
                      </title>
                      <rect
                        x={x}
                        y={yMid - 7}
                        width={pillW}
                        height={14}
                        rx="7"
                        fill="#0f172a"
                        stroke="rgba(148, 163, 184, 0.55)"
                        stroke-width="1"
                      />
                      <text
                        x={x + pillW / 2}
                        y={yMid + 3}
                        text-anchor="middle"
                        fill="#cbd5e1"
                        font-size="9"
                        font-family="JetBrains Mono, monospace"
                      >
                        {text}
                      </text>
                    </g>
                  );
                })}

                {/* 6. Commit nodes + crisp inline branch/tag/worktree badges + subject + author/time */}
                {layout.nodes.map((n: GitGraphNode) => {
                  const col = groupColor(n.group);
                  const x = laneX(n.lane);
                  const y = rowY(n.row);
                  const isSel = n.sha === selectedSha;
                  const heads = n.refs.filter((r) => r.kind === 'head');
                  const tags = n.refs.filter((r) => r.kind === 'tag');
                  const textStartX = Math.max(x + 14, graphRightX);

                  // Inline pills laid out cleanly left-to-right before commit subject
                  let cursorX = textStartX;
                  const pills: Array<{ text: string; bg: string; border: string; color: string; x: number; w: number }> = [];
                  const pushPill = (raw: string, bg: string, border: string, color: string) => {
                    const txt = raw.length > 28 ? `${raw.slice(0, 27)}…` : raw;
                    const estW = Math.round(txt.length * 6.4 + 12);
                    pills.push({ text: txt, bg, border, color, x: cursorX, w: estW });
                    cursorX += estW + 6;
                  };

                  for (const t of tags.slice(0, 2)) {
                    pushPill(`⚑ ${t.name}`, 'rgba(251, 191, 36, 0.14)', 'rgba(251, 191, 36, 0.55)', '#fde68a');
                  }
                  for (const h of heads.slice(0, 2)) {
                    const trunk = isTrunkBranch(h.name);
                    pushPill(
                      h.name,
                      trunk ? 'rgba(52, 211, 153, 0.18)' : 'rgba(56, 189, 248, 0.14)',
                      trunk ? 'rgba(52, 211, 153, 0.65)' : col,
                      trunk ? '#6ee7b7' : col,
                    );
                  }
                  if (heads.length > 2) {
                    pushPill(`+${heads.length - 2}`, 'rgba(148, 163, 184, 0.14)', 'rgba(148, 163, 184, 0.4)', '#cbd5e1');
                  }
                  for (const w of n.worktrees.slice(0, 1)) {
                    pushPill(
                      `📍 ${shortWorktreeLabel(w.path)}`,
                      'rgba(16, 185, 129, 0.16)',
                      'rgba(52, 211, 153, 0.55)',
                      '#a7f3d0',
                    );
                  }

                  const subjectX = cursorX + 2;
                  const metaLeftX = svgW - 156;
                  const availPx = Math.max(0, metaLeftX - subjectX - 10);
                  const maxSubjChars = Math.max(12, Math.floor(availPx / 8.8));
                  const cleanSubj = n.subject.replace(/\s+/g, ' ').trim();
                  const shownSubj =
                    availPx < 70
                      ? ''
                      : cleanSubj.length > maxSubjChars
                        ? `${cleanSubj.slice(0, maxSubjChars - 1)}…`
                        : cleanSubj;

                  return (
                    <g
                      key={n.sha}
                      style={{ cursor: 'pointer' }}
                      onMouseEnter={() => setHoveredSha(n.sha)}
                      onMouseLeave={() => setHoveredSha((prev) => (prev === n.sha ? '' : prev))}
                      onClick={() => handleSelectCommit(n.sha)}
                    >
                      <title>{`${n.sha.slice(0, 10)} · ${n.author} · ${fmtLocalMmDd(n.ts)} ${fmtLocalHm(n.ts)}\n${n.subject}`}</title>

                      {/* Subtle dotted connector from node dot to label column */}
                      {textStartX - x > 20 && (
                        <line
                          x1={x + 7}
                          x2={textStartX - 6}
                          y1={y}
                          y2={y}
                          stroke={col}
                          stroke-opacity={isSel || hoveredSha === n.sha ? '0.45' : '0.14'}
                          stroke-dasharray="2 3"
                          pointer-events="none"
                        />
                      )}

                      {isSel && (
                        <circle cx={x} cy={y} r={9} fill="none" stroke="#ffffff" stroke-width="1.5" stroke-opacity="0.8" />
                      )}
                      <circle
                        cx={x}
                        cy={y}
                        r={n.isMain ? 5.6 : n.merge ? 5 : n.refs.length > 0 ? 4.6 : 3.8}
                        fill={n.isMain ? '#ffffff' : n.merge ? '#050914' : col}
                        stroke={col}
                        stroke-width={n.merge || n.isMain ? '2.2' : '1.6'}
                      />

                      {/* Short SHA next to label area */}
                      <text
                        x={textStartX - 58}
                        y={y + 4}
                        fill="#64748b"
                        font-size="10.5"
                        font-family="JetBrains Mono, monospace"
                      >
                        {n.sha.slice(0, 7)}
                      </text>

                      {/* Inline Ref / Tag / Worktree Pills */}
                      {pills.map((p, idx) => (
                        <g key={idx}>
                          <rect
                            x={p.x}
                            y={y - 8.5}
                            width={p.w}
                            height={17}
                            rx="4"
                            fill={p.bg}
                            stroke={p.border}
                            stroke-width="1"
                          />
                          <text
                            x={p.x + 6}
                            y={y + 3.5}
                            fill={p.color}
                            font-size="10.5"
                            font-weight="600"
                            font-family="JetBrains Mono, monospace"
                          >
                            {p.text}
                          </text>
                        </g>
                      ))}

                      {/* Commit Subject */}
                      <text
                        x={subjectX}
                        y={y + 4}
                        fill={isSel ? '#ffffff' : '#e2e8f0'}
                        font-size="12"
                        font-family="system-ui, -apple-system, sans-serif"
                      >
                        {shownSubj}
                      </text>

                      {/* Author & Local Time */}
                      <text
                        x={svgW - 12}
                        y={y + 4}
                        text-anchor="end"
                        fill="#94a3b8"
                        font-size="10.5"
                        font-family="JetBrains Mono, monospace"
                      >
                        {n.author.slice(0, 14)} · {fmtLocalHm(n.ts)}
                      </text>

                      {/* Full-row click target */}
                      <rect x={LEFT_PAD - 12} y={y - ROW_H / 2} width={svgW - LEFT_PAD + 12} height={ROW_H} fill="transparent" />
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </section>

        {/* Right Sidebar: Worktrees ("worktree 现停在哪") */}
        {graph.worktrees.length > 0 && (
          <aside class="hud-panel is-fill-panel" style={{ width: '270px', flex: 'none' }}>
            <div class="panel-head">
              <span>{lang === 'zh' ? 'Worktree 现停在哪' : 'Active Worktrees'}</span>
              <small>{graph.worktrees.length}</small>
            </div>
            <div class="panel-body" style={{ gap: '6px', padding: '8px' }}>
              {graph.worktrees.map((w, i) => {
                const inView = layout.nodeBySha.has(w.sha);
                const isSel = selectedSha === w.sha;
                return (
                  <button
                    key={`${w.path}-${i}`}
                    type="button"
                    class={`task-card is-clickable ${isSel ? 'is-selected-card' : ''}`}
                    style={{ textAlign: 'left', width: '100%', padding: '8px 10px' }}
                    title={w.path}
                    onClick={() => jumpToWorktree(w.sha)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                      <b style={{ color: 'var(--accent-bright)', fontSize: '12px' }}>
                        📍 {shortWorktreeLabel(w.path)}
                      </b>
                      <small style={{ fontFamily: 'var(--font-mono)', color: inView ? 'var(--ok)' : 'var(--text-muted)' }}>
                        {w.sha.slice(0, 7)}
                      </small>
                    </div>
                    <div
                      style={{
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        color: 'var(--text-dim)',
                        marginTop: '3px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {w.branch || (lang === 'zh' ? `游离 ${w.sha.slice(0, 8)}` : `detached ${w.sha.slice(0, 8)}`)}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
