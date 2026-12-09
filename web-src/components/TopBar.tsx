import { useState } from 'preact/hooks';
import { resolveConcurrencyTone } from '../../src/core/homeMetrics.js';
import type { FreshnessReport, Language, PipelineCounts } from '../../src/types.js';
import type { HaloGlow, HaloPreset } from '../canvas/HaloCoreCanvas.js';
import { uiT } from '../lib/i18n.js';

export type ActiveTab =
  | 'hub'
  | 'plan'
  | 'features'
  | 'issues'
  | 'kb'
  | 'reports'
  | 'pages'
  | 'diagrams'
  | 'git';

export interface TopBarFxConfig {
  preset: HaloPreset;
  glow: HaloGlow;
  speed: number;
  scanlines: boolean;
  cameraDrift: boolean;
}

function formatTokensShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

interface TopBarProps {
  projectName: string;
  runtimeKind?: string;
  branchName?: string;
  pipeline: PipelineCounts;
  totalTasks: number;
  doneTasks?: number;
  currentMilestone?: string;
  currentMilestoneFull?: string;
  overallDone?: number;
  overallTotal?: number;
  overallPct?: number;
  agentCount: number;
  activeAgents: number;
  abnormalAgents?: number;
  warnAgents?: number;
  maxConcurrentWorkers?: number;
  openIssues: number;
  blockerCount?: number;
  verifyCount: number;
  deliveryPct: number;
  hotIssuesCount: number;
  totalTokens?: number | null;
  freshness: FreshnessReport;
  bandText?: string;
  minimalHeader?: boolean;
  onOpenConsole?: () => void;
  onOpenRoster?: () => void;
  onOpenVerify?: () => void;
  sfxEnabled: boolean;
  onToggleSfx: () => void;
  bgmEnabled: boolean;
  onToggleBgm: () => void;
  animationsEnabled: boolean;
  onToggleAnimations: () => void;
  tab: ActiveTab;
  onTab: (tab: ActiveTab) => void;
  lang: Language;
  onToggleLang: () => void;
  demo: boolean;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  hudVisible: boolean;
  onToggleHud: () => void;
  fx: TopBarFxConfig;
  onChangeFx: (patch: Partial<TopBarFxConfig>) => void;
}

export function TopBar(props: TopBarProps) {
  const {
    projectName,
    runtimeKind = 'mcp',
    branchName = 'main',
    pipeline,
    totalTasks,
    doneTasks = 0,
    currentMilestone = '',
    currentMilestoneFull,
    overallDone,
    overallTotal,
    overallPct,
    agentCount,
    activeAgents,
    abnormalAgents = 0,
    warnAgents = 0,
    maxConcurrentWorkers = 3,
    openIssues,
    blockerCount = 0,
    verifyCount,
    deliveryPct,
    hotIssuesCount,
    totalTokens = null,
    freshness,
    minimalHeader = false,
    onOpenConsole,
    onOpenRoster,
    onOpenVerify,
    sfxEnabled,
    onToggleSfx,
    bgmEnabled,
    onToggleBgm,
    animationsEnabled,
    onToggleAnimations,
    tab,
    onTab,
    lang,
    onToggleLang,
    demo,
    fullscreen,
    onToggleFullscreen,
    onToggleHud,
    fx,
    onChangeFx,
  } = props;

  const [fxOpen, setFxOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);

  const freshLabel = freshness.stale
    ? `${uiT(lang, 'freshStale')}`
    : `${uiT(lang, 'freshOk')}${freshness.ageSec != null ? ` ${freshness.ageSec}s` : ''}`;

  const tabs: Array<{ id: ActiveTab; label: string; badge?: number; tone?: 'warn' | 'bad' }> = [
    { id: 'hub', label: uiT(lang, 'tabHub'), badge: pipeline.you > 0 ? pipeline.you : undefined, tone: 'warn' },
    { id: 'plan', label: uiT(lang, 'tabPlan') },
    { id: 'features', label: uiT(lang, 'tabFeatures') },
    { id: 'issues', label: uiT(lang, 'tabIssues'), badge: hotIssuesCount > 0 ? hotIssuesCount : undefined, tone: 'bad' },
    { id: 'kb', label: uiT(lang, 'tabKb') },
    { id: 'reports', label: uiT(lang, 'tabReports') },
    { id: 'pages', label: uiT(lang, 'tabPages') },
    { id: 'diagrams', label: uiT(lang, 'tabDiagrams') },
    { id: 'git', label: uiT(lang, 'tabGit') },
  ];

  const slotPct = Math.min(100, Math.round((activeAgents / Math.max(1, maxConcurrentWorkers)) * 100));
  const concurrencyTone = resolveConcurrencyTone(activeAgents, abnormalAgents, warnAgents);
  const concurrencyCls =
    concurrencyTone === 'danger' ? 'is-rose' : concurrencyTone === 'amber' ? 'is-amber' : concurrencyTone === 'ok' ? 'is-mint' : '';
  const issuePct = openIssues > 0 ? Math.min(100, openIssues * 14) : 0;
  const verifyPct = verifyCount > 0 ? Math.min(100, verifyCount * 22) : 0;
  const hasReportedTokens = totalTokens !== null && totalTokens > 0;
  const tokenPct = hasReportedTokens ? Math.min(100, Math.max(14, Math.round(totalTokens / 3500))) : 0;

  const renderFxControls = () => (
    <>
      <div>
        <div class="fx-section-label">{uiT(lang, 'fxPreset')}</div>
        <div class="fx-seg fx-seg-4">
          <button
            type="button"
            class={`fx-chip ${fx.preset === 'mono' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ preset: 'mono' })}
          >
            {uiT(lang, 'fxMono')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.preset === 'cyan' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ preset: 'cyan' })}
          >
            {uiT(lang, 'fxCyan')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.preset === 'amber' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ preset: 'amber' })}
          >
            {uiT(lang, 'fxAmber')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.preset === 'violet' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ preset: 'violet' })}
          >
            {uiT(lang, 'fxViolet')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.preset === 'crimson' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ preset: 'crimson' })}
          >
            {uiT(lang, 'fxCrimson')}
          </button>
        </div>
      </div>

      <div>
        <div class="fx-section-label">{uiT(lang, 'fxGlow')}</div>
        <div class="fx-seg">
          <button
            type="button"
            class={`fx-chip ${fx.glow === 'low' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ glow: 'low' })}
          >
            {uiT(lang, 'fxLow')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.glow === 'high' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ glow: 'high' })}
          >
            {uiT(lang, 'fxHigh')}
          </button>
          <button
            type="button"
            class={`fx-chip ${fx.glow === 'overdrive' ? 'is-active' : ''}`}
            onClick={() => onChangeFx({ glow: 'overdrive' })}
          >
            {uiT(lang, 'fxOverdrive')}
          </button>
        </div>
      </div>

      <div>
        <div class="fx-section-label">{uiT(lang, 'fxSpeed')}</div>
        <div class="fx-seg">
          {[0.5, 1, 1.6].map((spd) => (
            <button
              key={spd}
              type="button"
              class={`fx-chip ${fx.speed === spd ? 'is-active' : ''}`}
              onClick={() => onChangeFx({ speed: spd })}
            >
              {spd}×
            </button>
          ))}
        </div>
      </div>

      <label class="fx-toggle-row">
        <span>{uiT(lang, 'fxScanlines')}</span>
        <input
          type="checkbox"
          checked={fx.scanlines}
          onChange={(e) => onChangeFx({ scanlines: (e.target as HTMLInputElement).checked })}
        />
      </label>

      <label class="fx-toggle-row">
        <span>{uiT(lang, 'fxAutoCam')}</span>
        <input
          type="checkbox"
          checked={fx.cameraDrift}
          onChange={(e) => onChangeFx({ cameraDrift: (e.target as HTMLInputElement).checked })}
        />
      </label>
    </>
  );

  return (
    <>
      <header class={`topbar-wrap ${minimalHeader ? 'is-minimal' : ''}`}>
        {/* Row 1: Single-Row Minimal Editorial Header & 5-Column Clickable Telemetry KPI Strip */}
        <div class="kpi-header">
          <div class="kpi-brand">
            <div class="kpi-brand-title">TYPEPOINT / MULTI-AGENTS</div>
            <div class="kpi-brand-sub kpi-brand-meta">
              <i class={`fresh-dot ${freshness.stale ? 'is-rose' : 'is-mint'}`} />
              <span>
                {projectName.toUpperCase()} · {branchName} · {runtimeKind.toUpperCase()} ·{' '}
                {freshness.stale ? 'STALE' : 'LIVE'}
              </span>
            </div>
          </div>

          <button
            type="button"
            class="kpi-cell is-clickable"
            title={(() => {
              const fullName = currentMilestoneFull || currentMilestone;
              const curPart = fullName
                ? `${fullName} · ${deliveryPct}% · ${doneTasks.toLocaleString()}/${totalTasks.toLocaleString()}`
                : `${deliveryPct}% · ${doneTasks.toLocaleString()}/${totalTasks.toLocaleString()}`;
              if (overallTotal != null && overallTotal > 0 && overallDone != null && overallPct != null) {
                return lang === 'zh'
                  ? `${curPart}｜全部条目 ${overallDone.toLocaleString()}/${overallTotal.toLocaleString()} (${overallPct}%)`
                  : `${curPart} | All items ${overallDone.toLocaleString()}/${overallTotal.toLocaleString()} (${overallPct}%)`;
              }
              return curPart;
            })()}
            onClick={() => onTab('plan')}
          >
            <span class="kpi-label">{uiT(lang, 'kpiMilestone')}</span>
            <strong class="kpi-val kpi-ms-row">
              {currentMilestone && <span class="kpi-ms-title">{currentMilestone}</span>}
              {currentMilestone && <span class="kpi-ms-sep">·</span>}
              <span class={`kpi-ms-pct ${deliveryPct > 0 ? 'is-mint' : ''}`}>{deliveryPct}%</span>
              <span class="kpi-ms-sep">·</span>
              <small class="kpi-ms-frac">
                {doneTasks.toLocaleString()}/{totalTasks.toLocaleString()}
              </small>
            </strong>
            <div class="kpi-rule">
              <i class="is-mint" style={{ width: `${Math.min(100, Math.max(deliveryPct > 0 ? 6 : 0, deliveryPct))}%` }} />
            </div>
          </button>

          <button
            type="button"
            class="kpi-cell is-clickable"
            title={
              lang === 'zh'
                ? `当前正在运行的会话数 ${activeAgents} / 并发上限 ${maxConcurrentWorkers}（共 ${agentCount} 席${abnormalAgents > 0 ? ` · ${abnormalAgents} 异常` : ''}）`
                : `Live working sessions ${activeAgents} / max ${maxConcurrentWorkers} (${agentCount} seats${abnormalAgents > 0 ? ` · ${abnormalAgents} abnormal` : ''})`
            }
            onClick={() => onOpenRoster?.()}
          >
            <span class="kpi-label">{uiT(lang, 'kpiConcurrency')}</span>
            <strong class={`kpi-val ${concurrencyCls}`}>
              {activeAgents}/{maxConcurrentWorkers}{' '}
              <small>{lang === 'zh' ? `运行中 · 共 ${agentCount} 席` : `RUN · ${agentCount} SEATS`}</small>
            </strong>
            <div class="kpi-rule">
              <i class={concurrencyCls} style={{ width: `${slotPct}%` }} />
            </div>
          </button>

          <button
            type="button"
            class="kpi-cell is-clickable"
            onClick={() => (verifyCount > 0 && onOpenVerify ? onOpenVerify() : onTab('hub'))}
          >
            <span class="kpi-label">{uiT(lang, 'kpiVerify')}</span>
            <strong class={`kpi-val ${verifyCount > 0 ? 'is-amber' : ''}`}>
              {verifyCount} <small>{verifyCount > 0 ? (lang === 'zh' ? '待处理' : 'ACTION') : 'CLEAR'}</small>
            </strong>
            <div class="kpi-rule">
              <i class={verifyCount > 0 ? 'is-amber' : 'is-mint'} style={{ width: `${verifyPct}%` }} />
            </div>
          </button>

          <button type="button" class="kpi-cell is-clickable" onClick={() => onTab('issues')}>
            <span class="kpi-label">{uiT(lang, 'kpiIssues')}</span>
            <strong class={`kpi-val ${blockerCount > 0 ? 'is-rose' : openIssues > 0 ? 'is-amber' : ''}`}>
              {openIssues} <small>{blockerCount > 0 ? `${blockerCount} BLK` : openIssues > 0 ? (lang === 'zh' ? '关注' : 'OPEN') : 'OK'}</small>
            </strong>
            <div class="kpi-rule">
              <i class={blockerCount > 0 ? 'is-rose' : openIssues > 0 ? 'is-amber' : ''} style={{ width: `${issuePct}%` }} />
            </div>
          </button>

          <button
            type="button"
            class="kpi-cell is-clickable"
            title={
              lang === 'zh'
                ? '统计口径：仅汇总实报会话 Token（token_usage / 实报会话），未上报留空，不按事件字符估算'
                : 'Basis: reported session tokens only (token_usage); left empty when unreported, no event text estimation'
            }
            onClick={() => onTab('reports')}
          >
            <span class="kpi-label">{uiT(lang, 'kpiTokens')}</span>
            <strong class={`kpi-val ${hasReportedTokens ? '' : 'is-muted'}`}>
              {hasReportedTokens ? (
                <>
                  {formatTokensShort(totalTokens!)} <small>{demo ? 'DEMO' : lang === 'zh' ? '实报' : 'REPORTED'}</small>
                </>
              ) : (
                <>
                  — <small>{lang === 'zh' ? '未上报 · 仅计实报' : 'UNREPORTED'}</small>
                </>
              )}
            </strong>
            <div class="kpi-rule">
              <i style={{ width: `${tokenPct}%` }} />
            </div>
          </button>
        </div>

        {/* Row 2: Slim 9-Tab Bar (hidden on minimal Hub main screen, shown on all subviews/tabs) */}
        {!minimalHeader && (
          <div class="topbar nav-strip">
            <nav class="nav-tabs" aria-label="Primary">
              {tabs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  class={`tab-btn ${tab === item.id ? 'on' : ''}`}
                  onClick={() => onTab(item.id)}
                >
                  <span>{item.label}</span>
                  {item.badge !== undefined && <em class={`tab-count ${item.tone ?? ''}`}>{item.badge}</em>}
                </button>
              ))}
            </nav>

            <div class="topbar-actions">
              <span class={`pill ${freshness.stale ? 'bad' : ''}`} title={freshLabel}>
                <i /> {freshLabel}
              </span>

              {demo && <span class="pill demo">{uiT(lang, 'demoMode')}</span>}

              <div class="fx-anchor">
                <button
                  type="button"
                  class={`btn btn-hud ${fxOpen ? 'is-on' : ''}`}
                  onClick={() => setFxOpen((v) => !v)}
                >
                  ✦ {uiT(lang, 'fxBtn')}
                </button>

                {fxOpen && (
                  <div class="fx-popover" role="dialog" aria-label={uiT(lang, 'fxTitle')}>
                    <div class="fx-header">
                      <span>{uiT(lang, 'fxTitle')}</span>
                      <button type="button" class="btn" style={{ padding: '1px 6px' }} onClick={() => setFxOpen(false)}>
                        ✕
                      </button>
                    </div>
                    {renderFxControls()}
                  </div>
                )}
              </div>

              <button type="button" class="btn btn-hud" onClick={onToggleHud} title="Shortcut: H">
                {uiT(lang, 'hudHide')}
              </button>

              <button
                type="button"
                data-testid="anim-toggle"
                aria-pressed={animationsEnabled}
                class={`btn btn-hud ${animationsEnabled ? 'is-on' : ''}`}
                onClick={onToggleAnimations}
              >
                {animationsEnabled ? `◉ ${uiT(lang, 'animOn')}` : `○ ${uiT(lang, 'animOff')}`}
              </button>

              <button
                type="button"
                class={`btn btn-hud ${bgmEnabled ? 'is-on' : ''}`}
                onClick={onToggleBgm}
              >
                {bgmEnabled ? `♪ ${uiT(lang, 'bgmOn')}` : `✕ ${uiT(lang, 'bgmOff')}`}
              </button>

              <button
                type="button"
                class={`btn btn-hud ${sfxEnabled ? 'is-on' : ''}`}
                onClick={onToggleSfx}
              >
                {sfxEnabled ? `♫ ${uiT(lang, 'sfxOn')}` : `✕ ${uiT(lang, 'sfxOff')}`}
              </button>

              <button type="button" class="btn btn-hud" onClick={onToggleLang}>
                {lang === 'en' ? '中文' : 'EN'}
              </button>

              <button type="button" class="btn btn-hud" onClick={onToggleFullscreen}>
                {fullscreen ? uiT(lang, 'tvExit') : uiT(lang, 'tvEnter')}
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Floating Minimal Top-Right High-Frequency Shortcuts + Views + Ask Lead */}
      {minimalHeader && (
        <div class="hero-corner-bar">
          <button type="button" class="btn-mono" onClick={() => onTab('plan')}>
            {uiT(lang, 'tabPlan')}
          </button>

          <button
            type="button"
            class={`btn-mono ${hotIssuesCount > 0 ? 'is-rose' : ''}`}
            onClick={() => onTab('issues')}
          >
            {uiT(lang, 'tabIssues')}
            {openIssues > 0 ? ` ${openIssues}` : ''}
          </button>

          <button
            type="button"
            data-testid="anim-toggle"
            aria-pressed={animationsEnabled}
            class={`btn-mono ${animationsEnabled ? 'is-mint' : ''}`}
            onClick={onToggleAnimations}
          >
            {animationsEnabled ? `◉ ${uiT(lang, 'animOn')}` : `○ ${uiT(lang, 'animOff')}`}
          </button>

          <div class="views-anchor">
            <button
              type="button"
              class={`btn-mono ${viewsOpen ? 'is-primary' : ''}`}
              onClick={() => {
                setViewsOpen((v) => !v);
                setFxOpen(false);
              }}
            >
              ☰ {uiT(lang, 'viewsBtn')}
            </button>

            {viewsOpen && (
              <div class="views-dropdown" role="dialog" aria-label={uiT(lang, 'viewsBtn')}>
                <div class="fx-header">
                  <span>{freshLabel}{demo ? ` · ${uiT(lang, 'demoMode')}` : ''}</span>
                  <button type="button" class="btn" style={{ padding: '1px 6px' }} onClick={() => setViewsOpen(false)}>
                    ✕
                  </button>
                </div>

                <nav class="nav-tabs views-nav-grid" aria-label="Primary">
                  {tabs.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      class={`tab-btn ${tab === item.id ? 'on' : ''}`}
                      onClick={() => {
                        onTab(item.id);
                        setViewsOpen(false);
                      }}
                    >
                      <span>{item.label}</span>
                      {item.badge !== undefined && <em class={`tab-count ${item.tone ?? ''}`}>{item.badge}</em>}
                    </button>
                  ))}
                </nav>

                <div class="views-action-row">
                  <button
                    type="button"
                    class="btn-mono"
                    onClick={() => {
                      onOpenRoster?.();
                      setViewsOpen(false);
                    }}
                  >
                    ▦ {uiT(lang, 'subRosterWall')}
                  </button>
                  <button
                    type="button"
                    class="btn-mono"
                    onClick={() => onToggleLang()}
                  >
                    {lang === 'en' ? '中文' : 'EN'}
                  </button>
                  <button
                    type="button"
                    class={`btn-mono ${bgmEnabled ? 'is-mint' : ''}`}
                    onClick={onToggleBgm}
                  >
                    {bgmEnabled ? `♪ ${uiT(lang, 'bgmOn')}` : `✕ ${uiT(lang, 'bgmOff')}`}
                  </button>
                  <button
                    type="button"
                    class={`btn-mono ${sfxEnabled ? 'is-mint' : ''}`}
                    onClick={onToggleSfx}
                  >
                    {sfxEnabled ? `♫ ${uiT(lang, 'sfxOn')}` : `✕ ${uiT(lang, 'sfxOff')}`}
                  </button>
                  <button type="button" class="btn-mono" onClick={() => { onToggleHud(); setViewsOpen(false); }}>
                    {uiT(lang, 'hudHide')}
                  </button>
                  <button type="button" class="btn-mono" onClick={onToggleFullscreen}>
                    {fullscreen ? uiT(lang, 'tvExit') : uiT(lang, 'tvEnter')}
                  </button>
                </div>

                <div class="views-fx-block">
                  <button
                    type="button"
                    class={`btn-mono ${fxOpen ? 'is-primary' : ''}`}
                    style={{ width: '100%' }}
                    onClick={() => setFxOpen((v) => !v)}
                  >
                    ✦ {uiT(lang, 'fxTitle')} {fxOpen ? '▲' : '▼'}
                  </button>
                  {fxOpen && <div class="views-fx-body">{renderFxControls()}</div>}
                </div>
              </div>
            )}
          </div>

          <button type="button" class="btn-mono is-primary" onClick={() => onOpenConsole?.()}>
            ▸ {uiT(lang, 'askLeadShort')}
          </button>
        </div>
      )}
    </>
  );
}
