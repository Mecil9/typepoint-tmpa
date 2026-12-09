import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getPagesEmptyGuide } from '../../src/core/emptyGuides.js';
import type {
  DiagramItem,
  DiagramSourceMeta,
  Language,
  PageProgressRecord,
  PaneHealthRow,
  PrototypeBlockFeedback,
  PrototypeReview,
  PrototypeReviewStatus,
  PrototypeSectionRef,
} from '../../src/types.js';
import { uiPageStatus, uiT } from '../lib/i18n.js';

interface PagesViewProps {
  pages: PageProgressRecord[];
  paneHealth: PaneHealthRow[];
  prototypeReviews?: PrototypeReview[];
  initialReviewId?: string | null;
  onConsumeInitialReviewId?: () => void;
  lang: Language;
  fetchPrototypes?: () => Promise<{ items: DiagramItem[]; sources: DiagramSourceMeta[]; configured: boolean }>;
  onSubmitPrototypeReview?: (payload: {
    id: string;
    status: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    registerIfMissing?: {
      title: string;
      author?: string;
      filePath: string;
      summary?: string;
      deliveredAt?: number;
    };
  }) => Promise<PrototypeReview | null>;
}

type ViewMode = 'reviews' | 'prototypes' | 'progress';
type PreviewPlatform = 'mac' | 'windows';
type PreviewTheme = 'light' | 'dark';

function formatLocalDeliveryTime(tsSec: number): string {
  if (!Number.isFinite(tsSec) || tsSec <= 0) return '—';
  const d = new Date(tsSec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function protoStatusLabel(status: PrototypeReviewStatus, lang: Language): string {
  if (status === 'approved') return lang === 'zh' ? '已确认' : 'Approved';
  if (status === 'changes_requested') return lang === 'zh' ? '有意见' : 'Changes Req';
  return lang === 'zh' ? '待确认' : 'Pending';
}

function protoStatusBadgeCls(status: PrototypeReviewStatus): string {
  if (status === 'approved') return 'done';
  if (status === 'changes_requested') return 'blocked';
  return 'verify';
}

function buildAutoIdForPrototype(proto: DiagramItem): string {
  const stem = (proto.relPath ?? proto.name)
    .replace(/\.html?$/i, '')
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fff./-]+/g, '-')
    .replace(/\//g, '__')
    .slice(0, 72);
  return `proto:${stem}`;
}

/**
 * Push Mac/Windows + Light/Dark preview context into a same-origin prototype iframe
 * without reloading the iframe or losing scroll position.
 */
function applyPreviewEnvToIframe(
  iframe: HTMLIFrameElement | null,
  platform: PreviewPlatform,
  theme: PreviewTheme,
): void {
  if (!iframe) return;
  try {
    iframe.contentWindow?.postMessage({ type: 'tmpa:preview-env', platform, theme }, '*');
  } catch {
    // Ignore cross-origin postMessage restrictions
  }
  try {
    const doc = iframe.contentDocument;
    if (!doc || !doc.documentElement) return;
    const root = doc.documentElement;
    root.dataset.theme = theme;
    root.dataset.platform = platform;
    root.dataset.os = platform;
    root.style.colorScheme = theme;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    root.classList.toggle('os-mac', platform === 'mac');
    root.classList.toggle('os-windows', platform === 'windows');

    // Sync any native platform/theme toggle controls if the prototype exposes standard data attributes.
    const platBtn = doc.querySelector<HTMLElement>(
      `[data-platform-switch="${platform}"], [data-os-switch="${platform}"], button[data-platform="${platform}"]`,
    );
    if (platBtn && !platBtn.classList.contains('active') && !platBtn.classList.contains('on')) {
      platBtn.click();
    }

    // Inject lightweight fallback theme variables only when the prototype relies solely on
    // @media (prefers-color-scheme: dark) and does not explicitly handle [data-theme].
    let bridge = doc.getElementById('tmpa-preview-env-bridge') as HTMLStyleElement | null;
    if (!bridge) {
      bridge = doc.createElement('style');
      bridge.id = 'tmpa-preview-env-bridge';
      doc.head?.appendChild(bridge);
    }
    const fontFamily =
      platform === 'windows'
        ? '"Segoe UI", "Microsoft YaHei", system-ui, sans-serif'
        : '-apple-system, BlinkMacSystemFont, "PingFang SC", "SF Pro Text", sans-serif';
    bridge.textContent = `
      :root[data-platform="windows"] body { font-family: ${fontFamily}; }
      :root[data-platform="mac"] body { font-family: ${fontFamily}; }
      :root[data-theme="dark"] { color-scheme: dark; }
      :root[data-theme="light"] { color-scheme: light; }
    `;
  } catch {
    // Ignore sandbox/cross-origin errors
  }
}

/**
 * Auto-detect reviewable sections (blocks) inside a loaded confirmation HTML page
 * so users can leave per-block feedback without manual section registration.
 */
function extractSectionsFromIframe(iframe: HTMLIFrameElement | null): PrototypeSectionRef[] {
  if (!iframe) return [];
  try {
    const doc = iframe.contentDocument;
    if (!doc) return [];
    const seen = new Set<string>();
    const out: PrototypeSectionRef[] = [];

    const push = (id: string, title: string) => {
      const cleanId = id.trim();
      const cleanTitle = title.replace(/\s+/g, ' ').trim();
      if (!cleanId || !cleanTitle || seen.has(cleanId)) return;
      if (/^(复制结果|done|copy)$/i.test(cleanId) || /^复制结果$/.test(cleanTitle)) return;
      seen.add(cleanId);
      out.push({ id: cleanId, title: cleanTitle.slice(0, 80) });
    };

    // 1. Prefer explicit `section.sc[id]` or `section[id]` with `h2`
    const sections = doc.querySelectorAll<HTMLElement>('section.sc[id], main section[id], article[id]');
    for (const sec of Array.from(sections)) {
      const h = sec.querySelector('h2, h3');
      if (h?.textContent) {
        push(sec.id, h.textContent);
      }
    }

    // 2. Fallback: navigation anchor pills (`.flow a[href^="#"]`)
    if (out.length === 0) {
      const links = doc.querySelectorAll<HTMLAnchorElement>('.flow a[href^="#"], nav a[href^="#"]');
      for (const a of Array.from(links)) {
        const href = a.getAttribute('href') ?? '';
        const id = href.replace(/^#/, '');
        if (id && a.textContent) push(id, a.textContent);
      }
    }

    // 3. Fallback: top-level h2 elements inside main/body
    if (out.length === 0) {
      const headings = doc.querySelectorAll<HTMLElement>('main h2, body > h2');
      headings.forEach((h, idx) => {
        const id = h.id || h.closest('[id]')?.id || `sec-${idx + 1}`;
        if (!h.id && !h.closest('[id]')) {
          h.id = id;
        }
        if (h.textContent) push(id, h.textContent);
      });
    }

    return out.slice(0, 24);
  } catch {
    return [];
  }
}

export function PagesView({
  pages,
  paneHealth,
  prototypeReviews = [],
  initialReviewId = null,
  onConsumeInitialReviewId,
  lang,
  fetchPrototypes,
  onSubmitPrototypeReview,
}: PagesViewProps) {
  const [roundFilter, setRoundFilter] = useState<number>(0);
  const [prototypes, setPrototypes] = useState<DiagramItem[]>([]);
  const [protoSources, setProtoSources] = useState<DiagramSourceMeta[]>([]);
  const [selectedProto, setSelectedProto] = useState<string>('');
  const [selectedReviewId, setSelectedReviewId] = useState<string>(initialReviewId ?? prototypeReviews[0]?.id ?? '');
  const [reviewStatusFilter, setReviewStatusFilter] = useState<'all' | PrototypeReviewStatus>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<ViewMode>(
    initialReviewId || prototypeReviews.length > 0 ? 'reviews' : pages.length > 0 ? 'progress' : 'prototypes',
  );

  // Preview toolbar & layout state
  const [previewPlatform, setPreviewPlatform] = useState<PreviewPlatform>('mac');
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('light');
  const [listCollapsed, setListCollapsed] = useState<boolean>(false);
  const [reviewPanelOpen, setReviewPanelOpen] = useState<boolean>(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const overallInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Active review form state
  const [overallNote, setOverallNote] = useState<string>('');
  const [detectedSections, setDetectedSections] = useState<PrototypeSectionRef[]>([]);
  const [blockMap, setBlockMap] = useState<Record<string, PrototypeBlockFeedback>>({});
  const [customBlockTitle, setCustomBlockTitle] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);

  // Honor external jump from Homepage Cell 4 ("人类聚焦验收")
  useEffect(() => {
    if (initialReviewId) {
      setViewMode('reviews');
      setSelectedReviewId(initialReviewId);
      setReviewPanelOpen(true);
      onConsumeInitialReviewId?.();
    }
  }, [initialReviewId]);

  // Keep selectedReviewId valid when prototypeReviews updates
  useEffect(() => {
    if (prototypeReviews.length > 0) {
      if (!selectedReviewId || !prototypeReviews.some((r) => r.id === selectedReviewId)) {
        setSelectedReviewId(prototypeReviews[0].id);
      }
      if (viewMode === 'progress' && pages.length === 0) {
        setViewMode('reviews');
      }
    }
  }, [prototypeReviews.length]);

  useEffect(() => {
    if (!fetchPrototypes) return;
    void fetchPrototypes().then((res) => {
      setPrototypes(res.items);
      setProtoSources(res.sources.filter((s) => s.category === 'prototype'));
      if (res.items.length > 0 && !selectedProto) {
        setSelectedProto(res.items[0].name);
      }
      if (!initialReviewId && prototypeReviews.length === 0 && pages.length === 0 && res.items.length > 0) {
        setViewMode('prototypes');
      }
    });
  }, [pages.length]);

  const reviewsByFileOrId = useMemo(() => {
    const map = new Map<string, PrototypeReview>();
    for (const r of prototypeReviews) {
      map.set(r.id, r);
      map.set(r.filePath, r);
    }
    return map;
  }, [prototypeReviews]);

  const filteredReviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return prototypeReviews.filter((r) => {
      if (reviewStatusFilter !== 'all' && r.status !== reviewStatusFilter) return false;
      if (!q) return true;
      return `${r.title} ${r.author} ${r.filePath} ${r.summary}`.toLowerCase().includes(q);
    });
  }, [prototypeReviews, reviewStatusFilter, searchQuery]);

  const filteredPrototypes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return prototypes;
    return prototypes.filter((p) => `${p.title} ${p.relPath ?? p.name} ${p.sourceLabel ?? ''}`.toLowerCase().includes(q));
  }, [prototypes, searchQuery]);

  const activeReview: PrototypeReview | null =
    viewMode === 'reviews'
      ? filteredReviews.find((r) => r.id === selectedReviewId) ??
        prototypeReviews.find((r) => r.id === selectedReviewId) ??
        filteredReviews[0] ??
        null
      : null;

  const activeProto: DiagramItem | null =
    viewMode === 'prototypes'
      ? filteredPrototypes.find((p) => p.name === selectedProto) ?? filteredPrototypes[0] ?? null
      : null;

  // Bind review record for the currently previewed item (works in BOTH 'reviews' and 'prototypes' tabs!)
  const boundReview: PrototypeReview | null = useMemo(() => {
    if (viewMode === 'reviews') return activeReview;
    if (viewMode === 'prototypes' && activeProto) {
      const autoId = buildAutoIdForPrototype(activeProto);
      return (
        reviewsByFileOrId.get(autoId) ??
        reviewsByFileOrId.get(activeProto.relPath ?? activeProto.name) ??
        reviewsByFileOrId.get(activeProto.name) ??
        null
      );
    }
    return null;
  }, [viewMode, activeReview, activeProto, reviewsByFileOrId]);

  const activePreviewKey =
    viewMode === 'reviews'
      ? activeReview?.id ?? ''
      : viewMode === 'prototypes'
      ? activeProto?.name ?? ''
      : '';

  const activePreviewUrl =
    viewMode === 'reviews' && activeReview
      ? `${activeReview.previewUrl ?? `/api/prototype-reviews/${encodeURIComponent(activeReview.id)}/view/index.html`}?v=${activeReview.updatedAt}`
      : viewMode === 'prototypes' && activeProto
      ? `${activeProto.path}?v=${activeProto.mtime}`
      : '';

  // Reset form state whenever the user switches to another draft/prototype
  useEffect(() => {
    setOverallNote(boundReview?.overallNote ?? '');
    const nextMap: Record<string, PrototypeBlockFeedback> = {};
    for (const s of boundReview?.sections ?? []) {
      nextMap[s.id] = { blockId: s.id, blockTitle: s.title, decision: 'approve', note: '' };
    }
    for (const b of boundReview?.blockNotes ?? []) {
      nextMap[b.blockId] = { ...b };
    }
    setBlockMap(nextMap);
    setDetectedSections(boundReview?.sections ?? []);
    setFeedbackToast(null);
  }, [activePreviewKey, boundReview?.updatedAt]);

  // Push platform/theme changes immediately into the loaded iframe
  useEffect(() => {
    applyPreviewEnvToIframe(iframeRef.current, previewPlatform, previewTheme);
  }, [previewPlatform, previewTheme]);

  const handleIframeLoad = () => {
    applyPreviewEnvToIframe(iframeRef.current, previewPlatform, previewTheme);
    const scanned = extractSectionsFromIframe(iframeRef.current);
    if (scanned.length > 0) {
      setDetectedSections((prev) => {
        const merged = new Map<string, PrototypeSectionRef>();
        for (const s of prev) merged.set(s.id, s);
        for (const s of scanned) {
          if (!merged.has(s.id)) merged.set(s.id, s);
        }
        return Array.from(merged.values());
      });
      setBlockMap((prev) => {
        const next = { ...prev };
        for (const s of scanned) {
          if (!next[s.id]) {
            next[s.id] = { blockId: s.id, blockTitle: s.title, decision: 'approve', note: '' };
          }
        }
        return next;
      });
    }
  };

  const scrollIframeToBlock = (blockId: string) => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return;
      const el = doc.getElementById(blockId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch {
      // Ignore cross-origin scroll errors
    }
  };

  const allBlocks = useMemo(() => {
    const ordered: PrototypeBlockFeedback[] = [];
    const seen = new Set<string>();
    for (const s of detectedSections) {
      seen.add(s.id);
      ordered.push(blockMap[s.id] ?? { blockId: s.id, blockTitle: s.title, decision: 'approve', note: '' });
    }
    for (const b of Object.values(blockMap)) {
      if (!seen.has(b.blockId)) {
        seen.add(b.blockId);
        ordered.push(b);
      }
    }
    return ordered;
  }, [detectedSections, blockMap]);

  const commentedBlockCount = allBlocks.filter((b) => b.decision === 'comment' && b.note.trim().length > 0).length;

  const setBlockDecision = (blockId: string, blockTitle: string, decision: 'approve' | 'comment') => {
    setBlockMap((prev) => ({
      ...prev,
      [blockId]: {
        blockId,
        blockTitle,
        decision,
        note: prev[blockId]?.note ?? '',
      },
    }));
  };

  const setBlockNote = (blockId: string, blockTitle: string, note: string) => {
    setBlockMap((prev) => ({
      ...prev,
      [blockId]: {
        blockId,
        blockTitle,
        decision: note.trim().length > 0 ? 'comment' : prev[blockId]?.decision ?? 'comment',
        note,
      },
    }));
  };

  const addCustomBlock = () => {
    const title = customBlockTitle.trim();
    if (!title) return;
    const id = `custom-${Date.now().toString(36)}`;
    setBlockMap((prev) => ({
      ...prev,
      [id]: { blockId: id, blockTitle: title, decision: 'comment', note: '' },
    }));
    setCustomBlockTitle('');
  };

  const submitDecision = async (status: PrototypeReviewStatus) => {
    if (!onSubmitPrototypeReview) return;
    const cleanOverall = overallNote.trim();
    const blockList = allBlocks.filter((b) => b.decision === 'comment' || b.note.trim().length > 0);
    if (status === 'changes_requested' && !cleanOverall && commentedBlockCount === 0) {
      setFeedbackToast(lang === 'zh' ? '请先在总体意见或逐块意见中写一句修改建议' : 'Please add a note or block comment first');
      overallInputRef.current?.focus();
      return;
    }

    let id = boundReview?.id ?? '';
    let registerIfMissing:
      | { title: string; author?: string; filePath: string; summary?: string; deliveredAt?: number }
      | undefined;

    if (!id && activeProto) {
      id = buildAutoIdForPrototype(activeProto);
      registerIfMissing = {
        title: activeProto.title,
        author: activeProto.sourceLabel ?? '',
        filePath: activeProto.relPath ?? activeProto.name,
        deliveredAt: activeProto.mtime,
      };
    }
    if (!id) return;

    setSaving(true);
    setFeedbackToast(null);
    try {
      const saved = await onSubmitPrototypeReview({
        id,
        status,
        overallNote: cleanOverall,
        blockNotes: blockList,
        registerIfMissing,
      });
      if (saved) {
        setFeedbackToast(
          status === 'approved'
            ? lang === 'zh'
              ? '已保存「照建议」，已写入中枢事件供总控读取（不自动派单）'
              : 'Saved as Approved & logged to hub events (no auto-dispatch)'
            : status === 'changes_requested'
            ? lang === 'zh'
              ? '已保存「有意见」，已写入中枢事件供总控读取（不自动派单）'
              : 'Saved feedback & logged to hub events (no auto-dispatch)'
            : lang === 'zh'
            ? '已重开为待确认'
            : 'Reopened as pending',
        );
      }
    } catch {
      setFeedbackToast(lang === 'zh' ? '保存失败，请检查中枢连接' : 'Failed to save review');
    } finally {
      setSaving(false);
    }
  };

  const pendingReviewCount = prototypeReviews.filter((r) => r.status === 'pending').length;
  const approvedReviewCount = prototypeReviews.filter((r) => r.status === 'approved').length;
  const changesReviewCount = prototypeReviews.filter((r) => r.status === 'changes_requested').length;

  const healthByName = new Map(paneHealth.map((p) => [p.name, p]));
  const visiblePages = pages.filter((p) => roundFilter === 0 || p.round === roundFilter);
  const rounds = Array.from(new Set(pages.map((p) => p.round))).sort((a, b) => a - b);
  const statusCounts = new Map<string, number>();
  for (const p of visiblePages) {
    statusCounts.set(p.status, (statusCounts.get(p.status) ?? 0) + 1);
  }

  const guide = getPagesEmptyGuide(lang);

  // D18: Explicit empty state when no confirmation drafts, no prototypes, and no page_progress exist
  if (prototypeReviews.length === 0 && pages.length === 0 && prototypes.length === 0) {
    return (
      <div class="scroll-page is-fill-page">
        <section class="filter-bar" style={{ flexShrink: 0 }}>
          <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
            {uiT(lang, 'pagesTitle')}
          </strong>
          <small style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            0 {lang === 'zh' ? '份确认稿 · 0 个原型' : 'reviews · 0 prototypes'}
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

  const isPreviewWorkspace = viewMode === 'reviews' || viewMode === 'prototypes';
  const currentTitle = viewMode === 'reviews' ? activeReview?.title ?? '' : activeProto?.title ?? '';
  const currentAuthor = viewMode === 'reviews' ? activeReview?.author || '' : activeProto?.sourceLabel ?? '';
  const currentTime = viewMode === 'reviews' ? activeReview?.deliveredAt ?? 0 : activeProto?.mtime ?? 0;

  return (
    <div class="scroll-page is-fill-page">
      {/* Top Filter & Mode Strip */}
      <section class="filter-bar" style={{ flexShrink: 0, flexWrap: 'wrap', gap: '8px' }}>
        <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '12px', color: 'var(--accent-bright)' }}>
          {uiT(lang, 'pagesTitle')}
        </strong>

        <div class="seg-row">
          <button
            type="button"
            class={`fx-chip ${viewMode === 'reviews' ? 'is-active' : ''}`}
            onClick={() => setViewMode('reviews')}
          >
            {lang === 'zh'
              ? `确认稿评审 (${pendingReviewCount > 0 ? `${pendingReviewCount} 待确认 / ` : ''}${prototypeReviews.length})`
              : `Confirm Drafts (${pendingReviewCount > 0 ? `${pendingReviewCount} pending / ` : ''}${prototypeReviews.length})`}
          </button>
          <button
            type="button"
            class={`fx-chip ${viewMode === 'prototypes' ? 'is-active' : ''}`}
            onClick={() => setViewMode('prototypes')}
          >
            {lang === 'zh' ? `全部原型 (${prototypes.length})` : `All Prototypes (${prototypes.length})`}
          </button>
          {pages.length > 0 && (
            <button
              type="button"
              class={`fx-chip ${viewMode === 'progress' ? 'is-active' : ''}`}
              onClick={() => setViewMode('progress')}
            >
              {lang === 'zh' ? `交付进度 (${pages.length})` : `Delivery Table (${pages.length})`}
            </button>
          )}
        </div>

        {viewMode === 'reviews' && (
          <div class="seg-row">
            {(
              [
                ['all', lang === 'zh' ? `全部 ${prototypeReviews.length}` : `All ${prototypeReviews.length}`],
                ['pending', lang === 'zh' ? `待确认 ${pendingReviewCount}` : `Pending ${pendingReviewCount}`],
                ['approved', lang === 'zh' ? `已确认 ${approvedReviewCount}` : `Approved ${approvedReviewCount}`],
                ['changes_requested', lang === 'zh' ? `有意见 ${changesReviewCount}` : `Changes ${changesReviewCount}`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                class={`fx-chip ${reviewStatusFilter === k ? 'is-active' : ''}`}
                onClick={() => setReviewStatusFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {isPreviewWorkspace && (
          <input
            type="search"
            class="proto-search-input"
            value={searchQuery}
            placeholder={lang === 'zh' ? '搜标题 / 面板 / 文件名...' : 'Filter title, author, file...'}
            onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
          />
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

      {/* Workspace: In-Hub Confirmation Drafts & Prototype Preview + Review */}
      {isPreviewWorkspace ? (
        <div
          class={`proto-review-shell ${listCollapsed ? 'is-list-collapsed' : ''} ${reviewPanelOpen ? '' : 'is-review-collapsed'}`}
        >
          {/* Left Rail: Confirmation Drafts or All Prototypes List */}
          {!listCollapsed && (
            <section class="hud-panel is-fill-panel proto-list-rail">
              <div class="panel-head">
                <span>
                  {viewMode === 'reviews'
                    ? lang === 'zh'
                      ? '待确认稿清单'
                      : 'Confirmation Drafts'
                    : lang === 'zh'
                    ? '界面原型目录'
                    : 'HTML Prototypes'}
                </span>
                <small>{viewMode === 'reviews' ? filteredReviews.length : filteredPrototypes.length}</small>
              </div>
              <div class="panel-body" style={{ gap: '8px' }}>
                {viewMode === 'reviews' ? (
                  filteredReviews.length === 0 ? (
                    <div class="proto-list-empty">
                      <p>
                        {prototypeReviews.length === 0
                          ? lang === 'zh'
                            ? '当前还没有登记的待确认稿。总控或面板交稿后（经 POST /api/prototype-reviews 或 tpma prototype register）会立刻出现在这里和首页「人类聚焦验收」。'
                            : 'No confirmation drafts registered yet. Register via POST /api/prototype-reviews or `tpma prototype register`.'
                          : lang === 'zh'
                          ? '当前筛选下没有匹配的确认稿。'
                          : 'No drafts match the current filter.'}
                      </p>
                      {prototypes.length > 0 && (
                        <button
                          type="button"
                          class="btn"
                          onClick={() => setViewMode('prototypes')}
                        >
                          {lang === 'zh' ? `先看全部原型 (${prototypes.length}) ▸` : `Browse All Prototypes (${prototypes.length}) ▸`}
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredReviews.map((rev) => {
                      const commentCnt = rev.blockNotes.filter((b) => b.decision === 'comment' && b.note.trim()).length;
                      return (
                        <div
                          key={rev.id}
                          class={`proto-draft-card is-clickable ${activeReview?.id === rev.id ? 'is-selected-card' : ''}`}
                          onClick={() => setSelectedReviewId(rev.id)}
                        >
                          <div class="proto-draft-top">
                            <span class={`badge ${protoStatusBadgeCls(rev.status)}`}>
                              {protoStatusLabel(rev.status, lang)}
                            </span>
                            <span class="proto-draft-time">{formatLocalDeliveryTime(rev.deliveredAt)}</span>
                          </div>
                          <div class="proto-draft-title">{rev.title}</div>
                          <div class="proto-draft-meta">
                            <span>{rev.author ? `@${rev.author}` : '—'}</span>
                            {commentCnt > 0 && (
                              <span class="proto-draft-comments">
                                {lang === 'zh' ? `✎ ${commentCnt} 块意见` : `✎ ${commentCnt} notes`}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )
                ) : (
                  filteredPrototypes.map((p) => {
                    const matched =
                      reviewsByFileOrId.get(buildAutoIdForPrototype(p)) ??
                      reviewsByFileOrId.get(p.relPath ?? p.name) ??
                      null;
                    return (
                      <div
                        key={p.name}
                        class={`proto-draft-card is-clickable ${activeProto?.name === p.name ? 'is-selected-card' : ''}`}
                        onClick={() => setSelectedProto(p.name)}
                      >
                        <div class="proto-draft-top">
                          {matched ? (
                            <span class={`badge ${protoStatusBadgeCls(matched.status)}`}>
                              {protoStatusLabel(matched.status, lang)}
                            </span>
                          ) : (
                            <span class="badge">{p.sourceLabel || (lang === 'zh' ? '原型' : 'Proto')}</span>
                          )}
                          <span class="proto-draft-time">{formatLocalDeliveryTime(p.mtime)}</span>
                        </div>
                        <div class="proto-draft-title">{p.title}</div>
                        <div class="proto-draft-meta">
                          <span class="proto-draft-path">{p.relPath ?? p.name}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}

          {/* Center: Full-Page Inline Prototype Preview */}
          <section class="hud-panel is-fill-panel proto-preview-stage" style={{ overflow: 'hidden' }}>
            <div class="proto-preview-toolbar">
              <div class="proto-toolbar-left">
                <button
                  type="button"
                  class={`btn btn-hud ${listCollapsed ? '' : 'is-on'}`}
                  onClick={() => setListCollapsed((v) => !v)}
                  title={lang === 'zh' ? '展开/收起左侧清单' : 'Toggle draft list'}
                >
                  {listCollapsed ? '▸ 列表' : '◂ 列表'}
                </button>
                <div class="proto-toolbar-title-wrap">
                  <strong class="proto-toolbar-title" title={currentTitle}>
                    {currentTitle || (lang === 'zh' ? '请选择一份确认稿或原型' : 'Select a draft or prototype')}
                  </strong>
                  {(currentAuthor || currentTime > 0) && (
                    <small class="proto-toolbar-sub">
                      {currentAuthor ? `@${currentAuthor}` : ''}
                      {currentAuthor && currentTime > 0 ? ' · ' : ''}
                      {currentTime > 0 ? formatLocalDeliveryTime(currentTime) : ''}
                    </small>
                  )}
                </div>
              </div>

              <div class="proto-toolbar-controls">
                {/* Platform Switcher: Mac / Windows */}
                <div class="seg-row" role="group" aria-label="Platform">
                  <button
                    type="button"
                    data-testid="proto-plat-mac"
                    class={`fx-chip ${previewPlatform === 'mac' ? 'is-active' : ''}`}
                    onClick={() => setPreviewPlatform('mac')}
                  >
                    Mac
                  </button>
                  <button
                    type="button"
                    data-testid="proto-plat-win"
                    class={`fx-chip ${previewPlatform === 'windows' ? 'is-active' : ''}`}
                    onClick={() => setPreviewPlatform('windows')}
                  >
                    Windows
                  </button>
                </div>

                {/* Theme Switcher: Light / Dark */}
                <div class="seg-row" role="group" aria-label="Theme">
                  <button
                    type="button"
                    data-testid="proto-theme-light"
                    class={`fx-chip ${previewTheme === 'light' ? 'is-active' : ''}`}
                    onClick={() => setPreviewTheme('light')}
                  >
                    {lang === 'zh' ? '浅色' : 'Light'}
                  </button>
                  <button
                    type="button"
                    data-testid="proto-theme-dark"
                    class={`fx-chip ${previewTheme === 'dark' ? 'is-active' : ''}`}
                    onClick={() => setPreviewTheme('dark')}
                  >
                    {lang === 'zh' ? '深色' : 'Dark'}
                  </button>
                </div>

                <button
                  type="button"
                  class={`btn btn-hud ${reviewPanelOpen ? 'is-on' : ''}`}
                  onClick={() => setReviewPanelOpen((v) => !v)}
                >
                  {reviewPanelOpen
                    ? lang === 'zh'
                      ? '收起评审'
                      : 'Hide Review'
                    : lang === 'zh'
                    ? '✎ 评审栏'
                    : '✎ Review'}
                </button>
              </div>
            </div>

            <div class="proto-iframe-wrap">
              {activePreviewUrl ? (
                <iframe
                  ref={iframeRef}
                  key={activePreviewUrl}
                  title={currentTitle || 'Prototype preview'}
                  src={activePreviewUrl}
                  onLoad={handleIframeLoad}
                  sandbox="allow-scripts allow-same-origin allow-downloads allow-forms"
                  class={`proto-iframe ${previewTheme === 'dark' ? 'is-dark' : 'is-light'}`}
                />
              ) : (
                <div class="proto-stage-empty">
                  {lang === 'zh'
                    ? '从左侧点选任意确认稿或原型，即可直接在中枢内整页预览并确认（无需另开浏览器窗口）。'
                    : 'Select any confirmation draft or prototype on the left to preview and review in-place.'}
                </div>
              )}
            </div>
          </section>

          {/* Right Docked Review Panel: 照建议 / 有意见 / 逐块意见 */}
          {reviewPanelOpen && (
            <section class="hud-panel is-fill-panel proto-review-rail">
              <div class="panel-head">
                <span>{lang === 'zh' ? '确认与逐块意见' : 'Review & Block Notes'}</span>
                {boundReview ? (
                  <span class={`badge ${protoStatusBadgeCls(boundReview.status)}`}>
                    {protoStatusLabel(boundReview.status, lang)}
                  </span>
                ) : (
                  <span class="badge verify">{lang === 'zh' ? '待确认' : 'Pending'}</span>
                )}
              </div>

              <div class="panel-body proto-review-body">
                {!activePreviewUrl ? (
                  <div class="proto-list-empty">
                    {lang === 'zh' ? '先选中一份稿件再给出确认或意见。' : 'Select a draft to review.'}
                  </div>
                ) : (
                  <>
                    {/* Saved metadata */}
                    <div class="proto-meta-box">
                      <div class="proto-meta-row">
                        <span>{lang === 'zh' ? '交付面板' : 'Author'}</span>
                        <b>{currentAuthor ? `@${currentAuthor}` : '—'}</b>
                      </div>
                      <div class="proto-meta-row">
                        <span>{lang === 'zh' ? '交付时间' : 'Delivered'}</span>
                        <b>{formatLocalDeliveryTime(currentTime)}</b>
                      </div>
                      {boundReview?.reviewedAt && (
                        <div class="proto-meta-row">
                          <span>{lang === 'zh' ? '上次确认' : 'Reviewed'}</span>
                          <b>
                            {protoStatusLabel(boundReview.status, lang)} ·{' '}
                            {formatLocalDeliveryTime(boundReview.reviewedAt)}
                          </b>
                        </div>
                      )}
                    </div>

                    {/* Overall Decision + Note */}
                    <div class="proto-overall-box">
                      <label class="proto-field-label">
                        {lang === 'zh' ? '总体意见（选填；点「有意见」时请写明）' : 'Overall feedback (optional)'}
                      </label>
                      <textarea
                        ref={overallInputRef}
                        class="proto-textarea"
                        rows={3}
                        value={overallNote}
                        placeholder={
                          lang === 'zh'
                            ? '例如：整体照建议，第 3 块按钮文案改成“连接后试说”...'
                            : 'Overall decision or change requests...'
                        }
                        onInput={(e) => setOverallNote((e.target as HTMLTextAreaElement).value)}
                      />

                      <div class="proto-action-btns">
                        <button
                          type="button"
                          data-testid="proto-btn-approve"
                          class="proto-btn proto-btn-approve"
                          disabled={saving}
                          onClick={() => void submitDecision('approved')}
                        >
                          ✓ {lang === 'zh' ? '照建议' : 'Approve as Suggested'}
                        </button>
                        <button
                          type="button"
                          data-testid="proto-btn-changes"
                          class="proto-btn proto-btn-changes"
                          disabled={saving}
                          onClick={() => void submitDecision('changes_requested')}
                        >
                          ✎ {lang === 'zh' ? '有意见' : 'Request Changes'}
                        </button>
                      </div>

                      {boundReview && boundReview.status !== 'pending' && (
                        <button
                          type="button"
                          class="proto-reopen-link"
                          disabled={saving}
                          onClick={() => void submitDecision('pending')}
                        >
                          {lang === 'zh' ? '重开为待确认' : 'Reopen as pending'}
                        </button>
                      )}

                      {feedbackToast && <div class="proto-toast">{feedbackToast}</div>}

                      <div class="proto-safety-hint">
                        {lang === 'zh'
                          ? '点击后仅写入中枢数据库并产生事件供总控读取，绝不自动派单。'
                          : 'Writes to hub DB & emits an event for the lead; never auto-dispatches.'}
                      </div>
                    </div>

                    {/* Per-block Feedback */}
                    <div class="proto-blocks-section">
                      <div class="proto-blocks-head">
                        <strong>{lang === 'zh' ? '逐块意见' : 'Block-by-Block Notes'}</strong>
                        <small>
                          {lang === 'zh'
                            ? `${allBlocks.length} 块${commentedBlockCount > 0 ? ` · ${commentedBlockCount} 块有意见` : ''}`
                            : `${allBlocks.length} blocks`}
                        </small>
                      </div>

                      <div class="proto-blocks-list">
                        {allBlocks.map((b) => {
                          const isComment = b.decision === 'comment';
                          return (
                            <div key={b.blockId} class={`proto-block-item ${isComment ? 'has-comment' : ''}`}>
                              <div class="proto-block-head">
                                <button
                                  type="button"
                                  class="proto-block-jump"
                                  title={lang === 'zh' ? '点此定位到左侧对应模块' : 'Scroll preview to section'}
                                  onClick={() => scrollIframeToBlock(b.blockId)}
                                >
                                  {b.blockTitle}
                                </button>
                                <div class="proto-block-toggle">
                                  <button
                                    type="button"
                                    class={`proto-chip ${!isComment ? 'is-ok' : ''}`}
                                    onClick={() => setBlockDecision(b.blockId, b.blockTitle, 'approve')}
                                  >
                                    {lang === 'zh' ? '照建议' : 'OK'}
                                  </button>
                                  <button
                                    type="button"
                                    class={`proto-chip ${isComment ? 'is-warn' : ''}`}
                                    onClick={() => setBlockDecision(b.blockId, b.blockTitle, 'comment')}
                                  >
                                    {lang === 'zh' ? '有意见' : 'Note'}
                                  </button>
                                </div>
                              </div>
                              {isComment && (
                                <textarea
                                  class="proto-block-textarea"
                                  rows={2}
                                  value={b.note}
                                  placeholder={lang === 'zh' ? `写下对「${b.blockTitle}」的修改意见...` : 'Comment for this block...'}
                                  onInput={(e) =>
                                    setBlockNote(b.blockId, b.blockTitle, (e.target as HTMLTextAreaElement).value)
                                  }
                                />
                              )}
                            </div>
                          );
                        })}

                        {allBlocks.length === 0 && (
                          <div class="proto-blocks-empty">
                            {lang === 'zh'
                              ? '未在稿内检测到编号分块，可在下方手动添加意见块。'
                              : 'No numbered sections detected; add a custom block below.'}
                          </div>
                        )}
                      </div>

                      <div class="proto-add-block-row">
                        <input
                          type="text"
                          class="proto-add-block-input"
                          value={customBlockTitle}
                          placeholder={lang === 'zh' ? '新增分块名称（如：③ 下载态）' : 'Add custom block...'}
                          onInput={(e) => setCustomBlockTitle((e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addCustomBlock();
                            }
                          }}
                        />
                        <button type="button" class="btn" onClick={addCustomBlock}>
                          + {lang === 'zh' ? '加块' : 'Add'}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </section>
          )}
        </div>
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
                {visiblePages.map((row) => {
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
