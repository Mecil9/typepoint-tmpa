import { useEffect, useState } from 'preact/hooks';
import type { GitGraphPayload, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface GitGraphViewProps {
  lang: Language;
  fetchGitGraph: (repoId?: string) => Promise<GitGraphPayload | null>;
  onInspectCommit: (sha: string, repoId?: string) => Promise<void>;
}

const LANE_COLORS = ['#22d3ee', '#3b82f6', '#a855f7', '#34d399', '#f59e0b', '#f472b6'];

export function GitGraphView({ lang, fetchGitGraph, onInspectCommit }: GitGraphViewProps) {
  const [graph, setGraph] = useState<GitGraphPayload | null>(null);
  const [activeRepoId, setActiveRepoId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'overview' | 'minimal' | 'all'>('overview');
  const [search, setSearch] = useState('');

  const loadRepo = async (repoId?: string) => {
    setLoading(true);
    try {
      const next = await fetchGitGraph(repoId);
      setGraph(next);
      if (next?.repoId) {
        setActiveRepoId(next.repoId);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRepo();
  }, []);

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

  if (!graph || graph.commits.length === 0) {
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

  const refsBySha = new Map<string, GitGraphPayload['refs']>();
  for (const r of graph.refs) {
    const arr = refsBySha.get(r.sha) ?? [];
    arr.push(r);
    refsBySha.set(r.sha, arr);
  }

  const q = search.trim().toLowerCase();
  const commits = graph.commits.filter(([sha, parents, _ts, author, subject]) => {
    if (mode === 'minimal' && parents.length <= 1 && !refsBySha.has(sha) && sha !== graph.main) return false;
    if (q) {
      const refNames = (refsBySha.get(sha) ?? []).map((r) => r.name).join(' ');
      if (!`${sha} ${author} ${subject} ${refNames}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const limitCommits = mode === 'all' ? commits : commits.slice(0, 60);
  const shaRow = new Map<string, number>();
  limitCommits.forEach(([sha], idx) => shaRow.set(sha, idx));

  const rowH = 34;
  const svgH = Math.max(240, limitCommits.length * rowH + 24);

  return (
    <div class="scroll-page is-fill-page">
      <section class="filter-bar" style={{ flexShrink: 0, flexWrap: 'wrap', gap: '8px' }}>
        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
          {uiT(lang, 'gitTitle')}
        </strong>
        {repoSelector}
        <div class="seg-row">
          {(
            [
              ['overview', uiT(lang, 'gitOverview')],
              ['minimal', uiT(lang, 'gitMinimal')],
              ['all', uiT(lang, 'gitAll')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              class={`fx-chip ${mode === k ? 'is-active' : ''}`}
              onClick={() => setMode(k)}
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
          placeholder={uiT(lang, 'gitSearchPlaceholder')}
        />
      </section>

      {graph.worktrees.length > 0 && (
        <section class="hud-panel" style={{ flex: 'none', padding: '8px 12px' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <small style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>{uiT(lang, 'gitWorktrees')}:</small>
            {graph.worktrees.map((w, i) => (
              <span key={i} class="badge working">
                {w.branch || w.sha.slice(0, 7)} · {w.path.split('/').slice(-2).join('/')}
              </span>
            ))}
          </div>
        </section>
      )}

      <section class="hud-panel is-fill-panel">
        <div class="panel-body" style={{ padding: '8px 12px', overflow: 'auto' }}>
          <svg
            viewBox={`0 0 980 ${svgH}`}
            style={{ width: '100%', minWidth: '720px', height: `${svgH}px`, flexShrink: 0, display: 'block' }}
          >
            {limitCommits.map(([sha, parents, ts, author, subject], rowIdx) => {
              const isMerge = parents.length > 1;
              const lane = isMerge ? 0 : rowIdx % 3 === 0 ? 0 : 1 + (parseInt(sha.slice(0, 2), 16) % 3);
              const x = 36 + lane * 26;
              const y = 22 + rowIdx * rowH;
              const color = LANE_COLORS[lane % LANE_COLORS.length];
              const refs = refsBySha.get(sha) ?? [];
              const d = new Date(ts * 1000);
              const pad = (n: number) => String(n).padStart(2, '0');
              const dStr = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

              return (
                <g key={sha} style={{ cursor: 'pointer' }} onClick={() => void onInspectCommit(sha, currentRepoId)}>
                  {parents.map((pSha, pIdx) => {
                    const pRow = shaRow.get(pSha);
                    if (pRow === undefined) return null;
                    const pLane = pIdx === 0 && !isMerge ? lane : 0;
                    const px = 36 + pLane * 26;
                    const py = 22 + pRow * rowH;
                    return (
                      <path
                        key={pSha}
                        d={`M ${x} ${y} C ${x} ${(y + py) / 2}, ${px} ${(y + py) / 2}, ${px} ${py}`}
                        fill="none"
                        stroke={color}
                        stroke-width="1.8"
                        stroke-opacity="0.55"
                        pointer-events="none"
                      />
                    );
                  })}

                  <circle cx={x} cy={y} r={isMerge ? 5.5 : 4.2} fill={sha === graph.main ? '#ffffff' : color} stroke={color} stroke-width="2" />

                  <text x="158" y={y + 4} fill="var(--accent-bright)" font-size="11" font-family="monospace">
                    {sha.slice(0, 7)}
                  </text>
                  <text x="225" y={y + 4} fill="var(--text-primary)" font-size="12" font-family="sans-serif">
                    {subject.slice(0, 62)}
                  </text>
                  {refs.length > 0 && (
                    <text x="680" y={y + 4} fill="#fde68a" font-size="10.5" font-family="monospace">
                      {refs.map((r) => (r.kind === 'tag' ? `⚑ ${r.name}` : r.name)).join(' · ')}
                    </text>
                  )}
                  <text x="965" y={y + 4} text-anchor="end" fill="var(--text-muted)" font-size="10.5" font-family="monospace">
                    {author} · {dStr}
                  </text>
                  <rect x="0" y={y - rowH / 2} width="980" height={rowH} fill="transparent" />
                </g>
              );
            })}
          </svg>
        </div>
      </section>
    </div>
  );
}
