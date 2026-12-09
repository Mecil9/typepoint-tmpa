import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  computeTokenSharePct,
  formatBytesCompact,
  formatExactTokenCount,
  formatLargeTokenCount,
  normalizeReportCategory,
  REPORT_CATEGORIES,
  reportCategoryLabel,
  resolveTokenByModel,
  sumTokenBucketBigInt,
  toBigIntSafe,
  type PrimaryReportCategory,
} from '../../src/core/reportMetrics.js';
import type {
  Language,
  ReportListResponse,
  ReportRecord,
  ReportSummary,
  TokenUsageBucket,
  TokenUsageReport,
} from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface ReportsViewProps {
  /** Fallback local reports for static demo mode only; live mode loads paginated metadata via fetchReports. */
  reports?: ReportRecord[];
  reportsMeta?: { total: number; countsByKind: Record<string, number> };
  tokenUsage?: TokenUsageReport | null;
  lang: Language;
  fetchReports?: (options: { kind?: string; page?: number; limit?: number; q?: string }) => Promise<ReportListResponse>;
  fetchReportDetail?: (id: string) => Promise<ReportRecord | null>;
  onCopyMd: (text: string) => void;
  onAskLead: (prefill: string) => void;
}

type ReportsSection = 'all' | PrimaryReportCategory | 'tokens';

const PAGE_SIZE = 20;

function countForCategory(countsByKind: Record<string, number>, cat: PrimaryReportCategory): number {
  if (cat === 'event_daily') {
    return (countsByKind.event_daily ?? 0) + (countsByKind.event_weekly ?? 0);
  }
  return countsByKind[cat] ?? 0;
}

function TokenBarList({
  rows,
  totalBig,
  lang,
  prefix = '',
  emptyText,
}: {
  rows: TokenUsageBucket[];
  totalBig: bigint;
  lang: Language;
  prefix?: string;
  emptyText: string;
}) {
  if (rows.length === 0) {
    return <div style={{ color: 'var(--text-dim)', fontSize: '12px', padding: '8px 0' }}>{emptyText}</div>;
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      {rows.map((row) => {
        const sumBig = sumTokenBucketBigInt(row);
        const pct = computeTokenSharePct(sumBig, totalBig);
        const widthPct = sumBig > 0n ? Math.max(3, Math.round(pct)) : 0;
        const exactTip = `${prefix}${row.name}\nTotal: ${formatExactTokenCount(sumBig, lang)}\nInput: ${formatExactTokenCount(row.input, lang)}\nCache Read: ${formatExactTokenCount(row.cacheRead, lang)}\nCache Write: ${formatExactTokenCount(row.cacheWrite, lang)}\nOutput: ${formatExactTokenCount(row.output, lang)}\nSessions: ${row.sessions}`;
        return (
          <div key={row.name} class="token-bar-row" title={exactTip}>
            <span
              class="token-name"
              style={{ minWidth: '110px', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {prefix}
              {row.name}
            </span>
            <div class="progress-track" style={{ flex: 1 }}>
              <div class="progress-fill" style={{ width: `${widthPct}%` }} />
            </div>
            <span
              class="token-val"
              style={{ fontVariantNumeric: 'tabular-nums', minWidth: '88px', textAlign: 'right', whiteSpace: 'nowrap' }}
            >
              {formatLargeTokenCount(sumBig)} <small style={{ color: 'var(--text-muted)' }}>({pct.toFixed(1)}%)</small>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ReportsView({
  reports = [],
  reportsMeta,
  tokenUsage,
  lang,
  fetchReports,
  fetchReportDetail,
  onCopyMd,
  onAskLead,
}: ReportsViewProps) {
  const [section, setSection] = useState<ReportsSection>('all');
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [listData, setListData] = useState<ReportListResponse>(() => ({
    items: [],
    total: reportsMeta?.total ?? reports.length,
    page: 1,
    limit: PAGE_SIZE,
    totalPages: 1,
    countsByKind: reportsMeta?.countsByKind ?? {},
  }));
  const [loadingList, setLoadingList] = useState(false);

  const [selectedId, setSelectedId] = useState<string>('');
  const [activeReport, setActiveReport] = useState<ReportRecord | null>(null);
  const [loadingBody, setLoadingBody] = useState(false);
  const detailCacheRef = useRef<Map<string, ReportRecord>>(new Map());

  // Local fallback pagination for static demo mode (when fetchReports is absent).
  const loadList = async (targetSection: ReportsSection, targetPage: number, targetQ: string) => {
    if (targetSection === 'tokens') return;
    if (!fetchReports) {
      const qLower = targetQ.trim().toLowerCase();
      const countsByKind: Record<string, number> = {};
      for (const r of reports) {
        countsByKind[r.kind] = (countsByKind[r.kind] ?? 0) + 1;
      }
      const filtered = reports.filter((r) => {
        if (targetSection !== 'all' && normalizeReportCategory(r.kind) !== targetSection) return false;
        if (qLower && !`${r.title} ${r.period} ${r.id}`.toLowerCase().includes(qLower)) return false;
        return true;
      });
      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const safePage = Math.min(targetPage, totalPages);
      const slice = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
      const summaries: ReportSummary[] = slice.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        period: r.period,
        summary: r.bodyMd.replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, 140),
        bodyBytes: r.bodyMd.length,
        createdAt: r.createdAt,
        dailyCounts: r.dailyCounts,
      }));
      setListData({ items: summaries, total, page: safePage, limit: PAGE_SIZE, totalPages, countsByKind });
      if (summaries.length > 0 && !summaries.some((s) => s.id === selectedId)) {
        setSelectedId(summaries[0].id);
      } else if (summaries.length === 0) {
        setSelectedId('');
        setActiveReport(null);
      }
      return;
    }

    setLoadingList(true);
    try {
      const res = await fetchReports({
        kind: targetSection === 'all' ? undefined : targetSection,
        page: targetPage,
        limit: PAGE_SIZE,
        q: targetQ || undefined,
      });
      setListData(res);
      if (res.items.length > 0 && !res.items.some((s) => s.id === selectedId)) {
        setSelectedId(res.items[0].id);
      } else if (res.items.length === 0) {
        setSelectedId('');
        setActiveReport(null);
      }
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void loadList(section, page, search);
  }, [section, page, search, reports.length]);

  // On-demand body load whenever selectedId changes.
  useEffect(() => {
    if (section === 'tokens' || !selectedId) return;
    const cached = detailCacheRef.current.get(selectedId);
    if (cached) {
      setActiveReport(cached);
      return;
    }
    if (!fetchReportDetail) {
      const local = reports.find((r) => r.id === selectedId) ?? null;
      if (local) {
        detailCacheRef.current.set(selectedId, local);
        setActiveReport(local);
      }
      return;
    }
    let cancelled = false;
    setLoadingBody(true);
    void fetchReportDetail(selectedId)
      .then((detail) => {
        if (cancelled) return;
        if (detail) {
          detailCacheRef.current.set(selectedId, detail);
          setActiveReport(detail);
        } else {
          setActiveReport(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingBody(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, section]);

  const countsByKind = useMemo(
    () => (Object.keys(listData.countsByKind).length > 0 ? listData.countsByKind : reportsMeta?.countsByKind ?? {}),
    [listData.countsByKind, reportsMeta],
  );
  const totalReportCount = useMemo(
    () => Object.values(countsByKind).reduce((s, n) => s + n, 0),
    [countsByKind],
  );

  // Token analytics (D16 BigInt safe)
  const totalTokensBig = sumTokenBucketBigInt(tokenUsage?.total);
  const inputBig = toBigIntSafe(tokenUsage?.total.input);
  const cacheReadBig = toBigIntSafe(tokenUsage?.total.cacheRead);
  const cacheWriteBig = toBigIntSafe(tokenUsage?.total.cacheWrite);
  const outputBig = toBigIntSafe(tokenUsage?.total.output);
  const cacheSharePct = computeTokenSharePct(cacheReadBig, totalTokensBig);

  const byDayRows = tokenUsage?.byDay ?? [];
  const { rows: byModelRows, source: modelSource } = resolveTokenByModel(tokenUsage);
  const byAgentRows = tokenUsage?.byAgent ?? [];

  const maxDayTokensBig = useMemo(() => {
    let max = 1n;
    for (const d of byDayRows) {
      const s = sumTokenBucketBigInt(d);
      if (s > max) max = s;
    }
    return max;
  }, [byDayRows]);

  const switchSection = (next: ReportsSection) => {
    setSection(next);
    setPage(1);
  };

  return (
    <div class="scroll-page is-fill-page">
      {/* Top 5-category + Token Analytics navigation bar */}
      <section class="filter-bar" style={{ flexShrink: 0, flexWrap: 'wrap', gap: '8px' }}>
        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
          {uiT(lang, 'repTitle')}
        </strong>
        <div class="seg-row" style={{ flexWrap: 'wrap' }}>
          <button
            type="button"
            class={`fx-chip ${section === 'all' ? 'is-active' : ''}`}
            onClick={() => switchSection('all')}
          >
            {lang === 'zh' ? '全部报告' : 'All'} ({totalReportCount})
          </button>
          {REPORT_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              class={`fx-chip ${section === cat.id ? 'is-active' : ''}`}
              onClick={() => switchSection(cat.id)}
            >
              {lang === 'zh' ? cat.labelZh : cat.labelEn} ({countForCategory(countsByKind, cat.id)})
            </button>
          ))}
          <button
            type="button"
            class={`fx-chip ${section === 'tokens' ? 'is-active' : ''}`}
            style={section === 'tokens' ? undefined : { color: 'var(--warn)' }}
            onClick={() => switchSection('tokens')}
          >
            {uiT(lang, 'repTokensNav')}
            {totalTokensBig > 0n ? ` · ${formatLargeTokenCount(totalTokensBig)}` : ''}
          </button>
        </div>

        {section !== 'tokens' && (
          <input
            class="hud-search-input"
            style={{ marginLeft: 'auto' }}
            value={search}
            onInput={(e) => {
              setSearch((e.target as HTMLInputElement).value);
              setPage(1);
            }}
            placeholder={lang === 'zh' ? '搜索报告标题或周期…' : 'Search report title or period…'}
          />
        )}
      </section>

      {section === 'tokens' ? (
        <section class="hud-panel is-fill-panel">
          <div class="panel-head">
            <span>{uiT(lang, 'repTokensNav')}</span>
            <small title={formatExactTokenCount(totalTokensBig, lang)}>
              {totalTokensBig > 0n
                ? `${formatLargeTokenCount(totalTokensBig)} total`
                : lang === 'zh'
                  ? '暂无实报数据'
                  : 'No reported usage'}
            </small>
          </div>
          <div class="panel-body" style={{ gap: '16px' }}>
            {!tokenUsage || totalTokensBig === 0n ? (
              <div style={{ padding: '20px', color: 'var(--text-dim)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {lang === 'zh' ? '暂无实报 Token 统计数据' : 'No Reported Token Usage Yet'}
                </div>
                <div style={{ fontSize: '12px', lineHeight: 1.6, maxWidth: '680px' }}>
                  {lang === 'zh'
                    ? '统计口径：仅汇总会话实报 Token（不以事件字符数估算）。支持按天（byDay）、按模型（byModel）、按成员（byAgent）分开统计，采用 BigInt 精确汇总（千亿/万亿级不溢出）。导入包含 tokenUsage 的通用导入包，或由 agent 上报 token delta 后，此处将自动展示明细。'
                    : 'Basis: aggregates reported session token usage only (never estimated from event text). Supports daily (byDay), per-model (byModel), and per-member (byAgent) breakdowns with overflow-free BigInt arithmetic (100B+ / 1T+ safe). Import a bundle with tokenUsage or record token deltas to populate this view.'}
                </div>
              </div>
            ) : (
              <>
                {/* 4 Overflow-Free KPI Boxes */}
                <div class="kpi-grid-4">
                  <div class="kpi-box" title={formatExactTokenCount(totalTokensBig, lang)}>
                    <small>{lang === 'zh' ? '总 Token 消耗' : 'Total Tokens'}</small>
                    <b style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--accent-bright)' }}>
                      {formatLargeTokenCount(totalTokensBig)}
                    </b>
                  </div>
                  <div class="kpi-box">
                    <small>{uiT(lang, 'tokSessions')}</small>
                    <b style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {tokenUsage.total.sessions.toLocaleString()}
                    </b>
                  </div>
                  <div
                    class="kpi-box"
                    title={`Input: ${formatExactTokenCount(inputBig, lang)} / Output: ${formatExactTokenCount(outputBig, lang)}`}
                  >
                    <small>{lang === 'zh' ? '新增输入 / 输出' : 'Input / Output'}</small>
                    <b style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatLargeTokenCount(inputBig)} / {formatLargeTokenCount(outputBig)}
                    </b>
                  </div>
                  <div
                    class="kpi-box"
                    title={`Cache Read: ${formatExactTokenCount(cacheReadBig, lang)} / Cache Write: ${formatExactTokenCount(cacheWriteBig, lang)}`}
                  >
                    <small>{uiT(lang, 'tokCacheRead')} ({cacheSharePct.toFixed(1)}%)</small>
                    <b style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--ok)' }}>
                      {formatLargeTokenCount(cacheReadBig)}
                    </b>
                  </div>
                </div>

                {/* By Day (按天) */}
                <div>
                  <div class="fx-section-label">
                    {lang === 'zh' ? `按天统计 (${byDayRows.length} 天)` : `By Day (${byDayRows.length} days)`}
                  </div>
                  {byDayRows.length === 0 ? (
                    <div style={{ color: 'var(--text-dim)', fontSize: '12px', padding: '6px 0' }}>
                      {lang === 'zh'
                        ? '当前 token_usage 仅包含累计汇总，尚未提供按天明细（byDay）。'
                        : 'Current token_usage only has cumulative totals; daily breakdown (byDay) not yet provided.'}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <div style={{ overflowX: 'auto' }}>
                        <svg
                          viewBox={`0 0 ${Math.max(460, byDayRows.slice(-21).length * 36 + 24)} 110`}
                          style={{ width: '100%', minWidth: '460px', height: '110px' }}
                        >
                          {byDayRows.slice(-21).map((d, idx) => {
                            const sumBig = sumTokenBucketBigInt(d);
                            const ratio = Number((sumBig * 1000n) / maxDayTokensBig) / 1000;
                            const barW = 24;
                            const x = idx * 36 + 14;
                            const bh = Math.max(2, Math.round(ratio * 66));
                            const y = 80 - bh;
                            return (
                              <g key={d.name}>
                                <title>
                                  {`${d.name}: ${formatExactTokenCount(sumBig, lang)} (${d.sessions} sessions)`}
                                </title>
                                <rect x={x} y={y} width={barW} height={bh} rx="3" fill="var(--accent)" opacity="0.82" />
                                <text
                                  x={x + barW / 2}
                                  y={y - 4}
                                  text-anchor="middle"
                                  fill="#e2e8f0"
                                  font-size="8.5"
                                  font-family="monospace"
                                >
                                  {formatLargeTokenCount(sumBig)}
                                </text>
                                <text
                                  x={x + barW / 2}
                                  y="96"
                                  text-anchor="middle"
                                  fill="#94a3b8"
                                  font-size="8.5"
                                  font-family="monospace"
                                >
                                  {d.name.slice(-5)}
                                </text>
                              </g>
                            );
                          })}
                        </svg>
                      </div>
                      <div style={{ maxHeight: '180px', overflowY: 'auto' }}>
                        <table class="matrix-table" style={{ fontSize: '11.5px' }}>
                          <thead>
                            <tr>
                              <th>{lang === 'zh' ? '日期' : 'Day'}</th>
                              <th>{uiT(lang, 'tokSessions')}</th>
                              <th>{uiT(lang, 'tokInput')}</th>
                              <th>{uiT(lang, 'tokCacheRead')}</th>
                              <th>{uiT(lang, 'tokOutput')}</th>
                              <th>{lang === 'zh' ? '合计' : 'Total'}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {[...byDayRows].reverse().map((d) => {
                              const sBig = sumTokenBucketBigInt(d);
                              return (
                                <tr key={d.name}>
                                  <td style={{ fontFamily: 'var(--font-mono)' }}>{d.name}</td>
                                  <td style={{ fontVariantNumeric: 'tabular-nums' }}>{d.sessions}</td>
                                  <td style={{ fontVariantNumeric: 'tabular-nums' }} title={formatExactTokenCount(d.input, lang)}>
                                    {formatLargeTokenCount(d.input)}
                                  </td>
                                  <td style={{ fontVariantNumeric: 'tabular-nums' }} title={formatExactTokenCount(d.cacheRead, lang)}>
                                    {formatLargeTokenCount(d.cacheRead)}
                                  </td>
                                  <td style={{ fontVariantNumeric: 'tabular-nums' }} title={formatExactTokenCount(d.output, lang)}>
                                    {formatLargeTokenCount(d.output)}
                                  </td>
                                  <td
                                    style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: 'var(--accent-bright)' }}
                                    title={formatExactTokenCount(sBig, lang)}
                                  >
                                    {formatLargeTokenCount(sBig)}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>

                {/* By Model (按模型) & By Member (按成员) */}
                <div class="split-2col">
                  <div>
                    <div class="fx-section-label">
                      {lang === 'zh'
                        ? modelSource === 'model'
                          ? `按模型统计 (${byModelRows.length})`
                          : `按工具/模型统计 (${byModelRows.length})`
                        : modelSource === 'model'
                          ? `By Model (${byModelRows.length})`
                          : `By Tool / Model (${byModelRows.length})`}
                    </div>
                    <TokenBarList
                      rows={byModelRows}
                      totalBig={totalTokensBig}
                      lang={lang}
                      emptyText={lang === 'zh' ? '暂无按模型明细' : 'No per-model breakdown'}
                    />
                  </div>
                  <div>
                    <div class="fx-section-label">
                      {lang === 'zh' ? `按成员统计 (${byAgentRows.length})` : `By Member (${byAgentRows.length})`}
                    </div>
                    <TokenBarList
                      rows={byAgentRows}
                      totalBig={totalTokensBig}
                      lang={lang}
                      prefix="@"
                      emptyText={lang === 'zh' ? '暂无按成员明细' : 'No per-member breakdown'}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      ) : (
        <div class="rep-split">
          {/* Left: Paginated Metadata-Only Report List (D20) */}
          <section class="hud-panel is-fill-panel">
            <div class="panel-head">
              <span>
                {section === 'all'
                  ? lang === 'zh'
                    ? '全部报告'
                    : 'All Reports'
                  : reportCategoryLabel(section, lang)}
              </span>
              <small>
                {listData.total} {lang === 'zh' ? '篇' : 'items'}
              </small>
            </div>
            <div class="panel-body" style={{ padding: '6px 0', gap: '2px' }}>
              {loadingList && listData.items.length === 0 ? (
                <div style={{ padding: '14px', color: 'var(--text-dim)', fontSize: '12px' }}>
                  {lang === 'zh' ? '正在加载报告目录…' : 'Loading report index…'}
                </div>
              ) : listData.items.length === 0 ? (
                <div style={{ padding: '16px', color: 'var(--text-dim)', fontSize: '12px', lineHeight: 1.6 }}>
                  {lang === 'zh'
                    ? '当前分类暂无报告。可通过导入包（reports）写入日报、周报、月报、项目进度与事件日报。'
                    : 'No reports in this category yet. Import daily, weekly, monthly, progress, or event_daily reports via bundle.'}
                </div>
              ) : (
                listData.items.map((rep) => (
                  <button
                    key={rep.id}
                    type="button"
                    class={`rep-nav-btn ${selectedId === rep.id ? 'is-on' : ''}`}
                    onClick={() => setSelectedId(rep.id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', width: '100%' }}>
                      <b style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{rep.title}</b>
                      <span class="badge" style={{ flexShrink: 0, fontSize: '10px' }}>
                        {reportCategoryLabel(rep.kind, lang)}
                      </span>
                    </div>
                    <small style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                      <span>{rep.period}</span>
                      {rep.bodyBytes != null && <span>{formatBytesCompact(rep.bodyBytes)}</span>}
                    </small>
                  </button>
                ))
              )}
            </div>
            {listData.totalPages > 1 && (
              <div
                style={{
                  padding: '8px 10px',
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  fontSize: '11px',
                  fontFamily: 'var(--font-mono)',
                }}
              >
                <button
                  type="button"
                  class="btn"
                  disabled={listData.page <= 1 || loadingList}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  {lang === 'zh' ? '上一页' : 'Prev'}
                </button>
                <span style={{ color: 'var(--text-muted)' }}>
                  {listData.page} / {listData.totalPages}
                </span>
                <button
                  type="button"
                  class="btn"
                  disabled={listData.page >= listData.totalPages || loadingList}
                  onClick={() => setPage((p) => Math.min(listData.totalPages, p + 1))}
                >
                  {lang === 'zh' ? '下一页' : 'Next'}
                </button>
              </div>
            )}
          </section>

          {/* Right: On-Demand Report Body Viewer (D20) */}
          <section class="hud-panel is-fill-panel">
            {loadingBody ? (
              <div class="panel-body" style={{ padding: '24px', color: 'var(--text-dim)' }}>
                {lang === 'zh' ? '正在按需加载报告正文…' : 'Loading report body on demand…'}
              </div>
            ) : activeReport ? (
              <>
                <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
                  <span>
                    {activeReport.title} · {activeReport.period}
                  </span>
                  <span class="badge">{reportCategoryLabel(activeReport.kind, lang)}</span>
                  <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px' }}>
                    <button type="button" class="btn" onClick={() => onCopyMd(activeReport.bodyMd)}>
                      {uiT(lang, 'repCopyMd')}
                    </button>
                    <button
                      type="button"
                      class="btn btn-hud"
                      onClick={() => onAskLead(`Analyze report "${activeReport.title}" (${activeReport.period})`)}
                    >
                      {uiT(lang, 'repAskAbout')}
                    </button>
                  </div>
                </div>
                <div class="panel-body">
                  {activeReport.dailyCounts && activeReport.dailyCounts.length > 0 && (
                    <svg viewBox="0 0 420 90" style={{ width: '100%', maxWidth: '520px', height: '90px' }}>
                      {activeReport.dailyCounts.map((d, idx) => {
                        const maxVal = Math.max(1, ...activeReport.dailyCounts!.map((x) => x.count));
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
                  <pre class="report-pre">{activeReport.bodyMd}</pre>
                </div>
              </>
            ) : (
              <div class="panel-body" style={{ padding: '28px', color: 'var(--text-dim)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {lang === 'zh' ? '尚未导入报告内容' : 'No Reports Available Yet'}
                </div>
                <div style={{ fontSize: '12px', lineHeight: 1.6, maxWidth: '640px' }}>
                  {lang === 'zh'
                    ? '支持五类报告：日报（daily）、周报（weekly）、月报（monthly）、项目进度（progress）、事件日报（event_daily）。列表接口仅返回元数据并分页，正文在点击具体报告时按需拉取，不会拖慢首页 /api/state。'
                    : 'Supports five report categories: daily, weekly, monthly, progress, and event_daily. Listings are paginated metadata-only, and full Markdown bodies are fetched on demand so /api/state stays fast.'}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
