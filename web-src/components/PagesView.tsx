import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getPagesEmptyGuide } from '../../src/core/emptyGuides.js';
import { buildProtoDeepHash } from '../../src/core/hashRoute.js';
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
  initialProtoFile?: string | null;
  onConsumeInitialProtoFile?: () => void;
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

interface NativeQuestionItem {
  blockId: string;
  blockTitle: string;
  sectionId: string;
  decision: 'approve' | 'comment';
  explicitlyChosen: boolean;
  note: string;
}

const CHANGE_VALUE_RE = /要改|有意见|修改|不同意|change|comment|reject|no/i;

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

function formatProtoDelivery(
  rev: PrototypeReview | null | undefined,
  lang: Language,
): { label: string; cls: string; title: string } | null {
  if (!rev || rev.status === 'pending') return null;
  if (rev.deliveryStatus === 'forwarded' && rev.deliveredTo) {
    const label = lang === 'zh' ? `已转给 @${rev.deliveredTo}` : `Forwarded → @${rev.deliveredTo}`;
    const note = rev.deliveryNote ? `：${rev.deliveryNote}` : '';
    const by = rev.deliveryBy ? `${lang === 'zh' ? '由 ' : 'by '}@${rev.deliveryBy} ` : '';
    return { label, cls: 'proto-delivery-pill is-forwarded', title: `${by}${label}${note}` };
  }
  if (rev.deliveryStatus === 'acknowledged') {
    const label = lang === 'zh' ? '总控已签收' : 'Received by lead';
    const note = rev.deliveryNote ? `：${rev.deliveryNote}` : '';
    const by = rev.deliveryBy ? `@${rev.deliveryBy} ` : '';
    return { label, cls: 'proto-delivery-pill is-acked', title: `${by}${label}${note}` };
  }
  return {
    label: lang === 'zh' ? '待总控签收' : 'Awaiting lead',
    cls: 'proto-delivery-pill is-pending',
    title:
      lang === 'zh'
        ? `已写入总控收件箱${rev.inboxId ? ` (#${rev.inboxId})` : ''}，等待总控签收并转交对应面板`
        : `Queued in orchestrator inbox${rev.inboxId ? ` (#${rev.inboxId})` : ''}, awaiting acknowledgement`,
  };
}

function pathBasename(p: string): string {
  const clean = p.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function buildAutoIdForPrototype(proto: DiagramItem): string {
  const stem = (proto.relPath ?? proto.name)
    .replace(/\.html?$/i, '')
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fff./-]+/g, '-')
    .replace(/\//g, '__')
    .slice(0, 72);
  return `proto:${stem}`;
}

function matchesProtoFileTarget(candidatePath: string, target: string): boolean {
  const c = candidatePath.trim().toLowerCase();
  const t = target.trim().toLowerCase();
  if (!c || !t) return false;
  return c === t || pathBasename(c) === t || c.endsWith(`/${t}`);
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

    const platBtn = doc.querySelector<HTMLElement>(
      `[data-platform-switch="${platform}"], [data-os-switch="${platform}"], button[data-platform="${platform}"]`,
    );
    if (platBtn && !platBtn.classList.contains('active') && !platBtn.classList.contains('on')) {
      platBtn.click();
    }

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
      .tmpa-hub-submit-box {
        border: 1px solid rgba(31, 91, 255, 0.45);
        background: rgba(31, 91, 255, 0.08);
        border-radius: 8px;
        padding: 14px 16px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .tmpa-hub-submit-box h3 { margin: 0 0 4px; font-size: 15px; }
      .tmpa-hub-submit-box p { margin: 0; font-size: 12.5px; opacity: 0.82; }
      .tmpa-hub-submit-btn {
        font: inherit;
        font-weight: 600;
        padding: 8px 18px;
        border-radius: 6px;
        border: 0;
        background: #1a9b4b;
        color: #fff;
        cursor: pointer;
      }
      .tmpa-hub-submit-btn:hover { filter: brightness(1.08); }
    `;
  } catch {
    // Ignore sandbox/cross-origin errors
  }
}

/**
 * Auto-detect reviewable sections (blocks) inside a loaded confirmation HTML page.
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

    const sections = doc.querySelectorAll<HTMLElement>('section.sc[id], main section[id], article[id]');
    for (const sec of Array.from(sections)) {
      const h = sec.querySelector('h2, h3');
      if (h?.textContent) push(sec.id, h.textContent);
    }

    if (out.length === 0) {
      const links = doc.querySelectorAll<HTMLAnchorElement>('.flow a[href^="#"], nav a[href^="#"]');
      for (const a of Array.from(links)) {
        const href = a.getAttribute('href') ?? '';
        const id = href.replace(/^#/, '');
        if (id && a.textContent) push(id, a.textContent);
      }
    }

    if (out.length === 0) {
      const headings = doc.querySelectorAll<HTMLElement>('main h2, body > h2');
      headings.forEach((h, idx) => {
        const id = h.id || h.closest('[id]')?.id || `sec-${idx + 1}`;
        if (!h.id && !h.closest('[id]')) h.id = id;
        if (h.textContent) push(id, h.textContent);
      });
    }

    return out.slice(0, 24);
  } catch {
    return [];
  }
}

/**
 * Read live question widgets (`.q` / `[data-question]` with radio choices + textarea)
 * directly from the loaded confirmation HTML iframe.
 */
function readNativeQuestionsFromDoc(doc: Document): NativeQuestionItem[] {
  const nodes = Array.from(doc.querySelectorAll<HTMLElement>('.q, [data-question]')).filter(
    (el) => el.querySelectorAll('input[type="radio"]').length >= 2,
  );
  if (nodes.length === 0) return [];

  return nodes.map((el, idx) => {
    const radios = Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    const k = el.dataset.k || el.dataset.question || radios[0]?.name || `Q${idx + 1}`;
    const section = el.closest<HTMLElement>('section[id], article[id]');
    const sectionId = section?.id || '';
    const promptText = el.querySelector('p')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const shortPrompt = promptText.replace(/^[①②③④⑤⑥⑦⑧⑨⑩\d.\s]+/, '').slice(0, 56);
    const blockTitle = shortPrompt ? `${k} · ${shortPrompt}` : k;

    const checked = radios.find((r) => r.checked) ?? null;
    const isChange = checked ? CHANGE_VALUE_RE.test(checked.value) : false;
    const ta = el.querySelector<HTMLTextAreaElement>('textarea');
    const note = (ta?.value ?? '').trim();

    return {
      blockId: k,
      blockTitle,
      sectionId,
      decision: isChange ? 'comment' : 'approve',
      explicitlyChosen: checked !== null,
      note,
    };
  });
}

/**
 * Hydrate saved DB answers back into the iframe's native `.q` radio controls & textareas,
 * replace the obsolete "复制结果" section with an in-hub submit card, and attach live listeners.
 */
function bindNativeQuestionsInIframe(
  iframe: HTMLIFrameElement | null,
  savedBlocks: PrototypeBlockFeedback[],
  onChange: (items: NativeQuestionItem[]) => void,
  onRequestSubmit: () => void,
  lang: Language,
): NativeQuestionItem[] {
  if (!iframe) return [];
  try {
    const doc = iframe.contentDocument;
    if (!doc) return [];

    const qNodes = Array.from(doc.querySelectorAll<HTMLElement>('.q, [data-question]')).filter(
      (el) => el.querySelectorAll('input[type="radio"]').length >= 2,
    );
    if (qNodes.length === 0) return [];

    const savedById = new Map(savedBlocks.map((b) => [b.blockId, b]));

    // 1. Hydrate previously persisted answers from hub.db into the iframe DOM
    for (let idx = 0; idx < qNodes.length; idx += 1) {
      const el = qNodes[idx];
      const radios = Array.from(el.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
      const k = el.dataset.k || el.dataset.question || radios[0]?.name || `Q${idx + 1}`;
      const ta = el.querySelector<HTMLTextAreaElement>('textarea');
      const saved = savedById.get(k);

      if (saved) {
        const targetRadio =
          saved.decision === 'comment'
            ? radios.find((r) => CHANGE_VALUE_RE.test(r.value)) ?? radios[1]
            : radios.find((r) => !CHANGE_VALUE_RE.test(r.value)) ?? radios[0];
        if (targetRadio) {
          targetRadio.checked = true;
        }
        el.classList.toggle('change', saved.decision === 'comment');
        if (ta) {
          ta.value = saved.note ?? '';
        }
      }

      // Bind live sync listeners (guard with dataset flag so we never double-bind)
      if (!el.dataset.tmpaBound) {
        el.dataset.tmpaBound = '1';
        for (const r of radios) {
          r.addEventListener('change', () => {
            el.classList.toggle('change', CHANGE_VALUE_RE.test(r.value));
            onChange(readNativeQuestionsFromDoc(doc));
          });
        }
        if (ta) {
          ta.addEventListener('input', () => {
            onChange(readNativeQuestionsFromDoc(doc));
          });
        }
      }
    }

    // 2. Replace the obsolete "复制结果，贴回中枢对话" UI inside #done while keeping legacy
    // hidden elements (e.g. #out) in the DOM so the prototype's own change script never throws.
    const doneEl = doc.querySelector<HTMLElement>('#done, section.done');
    if (doneEl && !doneEl.dataset.tmpaReplaced) {
      doneEl.dataset.tmpaReplaced = '1';
      for (const child of Array.from(doneEl.children)) {
        (child as HTMLElement).style.display = 'none';
      }
      const box = doc.createElement('div');
      box.className = 'tmpa-hub-submit-box';
      box.innerHTML = `
        <div>
          <h3>${lang === 'zh' ? '直接提交到中枢（无需复制粘贴）' : 'Submit Directly to Hub (No Copy/Paste)'}</h3>
          <p>${
            lang === 'zh'
              ? '在上方每题选择「照建议」或「要改＋写一句」（未选默认按「照建议」），点右侧按钮即写入中枢数据库并通知总控，不自动派单。'
              : 'Select your choices above (unselected default to Approve), then click Submit to save to hub DB & notify the lead without auto-dispatch.'
          }</p>
        </div>
        <button type="button" class="tmpa-hub-submit-btn" id="tmpa-inline-submit-btn">
          ✓ ${lang === 'zh' ? '提交回复到中枢' : 'Submit to Hub'}
        </button>
      `;
      doneEl.appendChild(box);
      box.querySelector('#tmpa-inline-submit-btn')?.addEventListener('click', () => {
        onRequestSubmit();
      });
    }

    // Update top nav link "#done" text from "复制结果" -> "提交到中枢"
    const doneLinks = doc.querySelectorAll<HTMLAnchorElement>('.flow a[href="#done"], nav a[href="#done"]');
    for (const a of Array.from(doneLinks)) {
      if (/复制结果/.test(a.textContent ?? '')) {
        a.textContent = lang === 'zh' ? '提交到中枢' : 'Submit';
      }
    }

    const current = readNativeQuestionsFromDoc(doc);
    onChange(current);
    return current;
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
  initialProtoFile = null,
  onConsumeInitialProtoFile,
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
    initialProtoFile
      ? 'prototypes'
      : initialReviewId || prototypeReviews.length > 0
      ? 'reviews'
      : pages.length > 0
      ? 'progress'
      : 'prototypes',
  );

  // Preview toolbar & layout state
  const [previewPlatform, setPreviewPlatform] = useState<PreviewPlatform>('mac');
  const [previewTheme, setPreviewTheme] = useState<PreviewTheme>('light');
  const [listCollapsed, setListCollapsed] = useState<boolean>(false);
  const [reviewPanelOpen, setReviewPanelOpen] = useState<boolean>(true);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const overallInputRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingDeepProtoRef = useRef<string | null>(initialProtoFile);

  // Active review form state (shared between native iframe questions AND right-hand fallback panel)
  const [overallNote, setOverallNote] = useState<string>('');
  const [detectedSections, setDetectedSections] = useState<PrototypeSectionRef[]>([]);
  const [nativeQuestions, setNativeQuestions] = useState<NativeQuestionItem[]>([]);
  const [blockMap, setBlockMap] = useState<Record<string, PrototypeBlockFeedback>>({});
  const [customBlockTitle, setCustomBlockTitle] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [feedbackToast, setFeedbackToast] = useState<{ text: string; isError?: boolean } | null>(null);

  // Keep latest submit callback in a ref for the iframe inline submit button
  const submitNativeRef = useRef<() => void>(() => {});

  // Track incoming deep-link proto file target
  useEffect(() => {
    if (initialProtoFile) {
      pendingDeepProtoRef.current = initialProtoFile;
    }
  }, [initialProtoFile]);

  // Honor external jump by reviewId (Homepage Cell 4 or `#/pages/review/<id>`)
  useEffect(() => {
    if (initialReviewId) {
      setViewMode('reviews');
      setSelectedReviewId(initialReviewId);
      onConsumeInitialReviewId?.();
    }
  }, [initialReviewId]);

  // Resolve deep link `#/pages/proto/<filename>` as soon as prototypeReviews or prototypes are loaded
  useEffect(() => {
    const target = pendingDeepProtoRef.current;
    if (!target) return;

    const matchedProto = prototypes.find(
      (p) => matchesProtoFileTarget(p.name, target) || matchesProtoFileTarget(p.relPath ?? '', target),
    );
    const matchedReview = prototypeReviews.find(
      (r) => r.id === target || matchesProtoFileTarget(r.filePath, target),
    );

    if (matchedProto) {
      setSelectedProto(matchedProto.name);
      if (matchedReview) {
        setSelectedReviewId(matchedReview.id);
      }
      setViewMode('prototypes');
      pendingDeepProtoRef.current = null;
      onConsumeInitialProtoFile?.();
      return;
    }

    if (matchedReview) {
      setSelectedReviewId(matchedReview.id);
      setViewMode('reviews');
      pendingDeepProtoRef.current = null;
      onConsumeInitialProtoFile?.();
    }
  }, [initialProtoFile, prototypes, prototypeReviews]);

  // Keep selectedReviewId valid when prototypeReviews updates
  useEffect(() => {
    if (prototypeReviews.length > 0) {
      if (!selectedReviewId || !prototypeReviews.some((r) => r.id === selectedReviewId)) {
        setSelectedReviewId(prototypeReviews[0].id);
      }
      if (!pendingDeepProtoRef.current && viewMode === 'progress' && pages.length === 0) {
        setViewMode('reviews');
      }
    }
  }, [prototypeReviews.length]);

  useEffect(() => {
    if (!fetchPrototypes) return;
    void fetchPrototypes().then((res) => {
      setPrototypes(res.items);
      setProtoSources(res.sources.filter((s) => s.category === 'prototype'));
      if (res.items.length > 0 && !selectedProto && !pendingDeepProtoRef.current) {
        setSelectedProto(res.items[0].name);
      }
      if (!initialReviewId && !pendingDeepProtoRef.current && prototypeReviews.length === 0 && pages.length === 0 && res.items.length > 0) {
        setViewMode('prototypes');
      }
    });
  }, [pages.length]);

  // Lookup reviews by id, filePath, AND basename(filePath) so status always reflects across both tabs
  const reviewsByKey = useMemo(() => {
    const map = new Map<string, PrototypeReview>();
    for (const r of prototypeReviews) {
      map.set(r.id, r);
      map.set(r.filePath, r);
      map.set(r.filePath.toLowerCase(), r);
      const base = pathBasename(r.filePath).toLowerCase();
      if (base && !map.has(base)) map.set(base, r);
    }
    return map;
  }, [prototypeReviews]);

  const findReviewForProto = (p: DiagramItem | null): PrototypeReview | null => {
    if (!p) return null;
    return (
      reviewsByKey.get(buildAutoIdForPrototype(p)) ??
      reviewsByKey.get((p.relPath ?? p.name).toLowerCase()) ??
      reviewsByKey.get(pathBasename(p.relPath ?? p.name).toLowerCase()) ??
      null
    );
  };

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

  const boundReview: PrototypeReview | null = useMemo(() => {
    if (viewMode === 'reviews') return activeReview;
    if (viewMode === 'prototypes') return findReviewForProto(activeProto);
    return null;
  }, [viewMode, activeReview, activeProto, reviewsByKey]);

  const activePreviewKey =
    viewMode === 'reviews'
      ? activeReview?.id ?? ''
      : viewMode === 'prototypes'
      ? activeProto?.name ?? ''
      : '';

  // Cache-bust preview iframe ONLY by file delivery timestamp (deliveredAt / mtime),
  // NOT by DB updatedAt, so background syncs or review submits never reload the iframe or reset scroll!
  const activePreviewUrl =
    viewMode === 'reviews' && activeReview
      ? `${activeReview.previewUrl ?? `/api/prototype-reviews/${encodeURIComponent(activeReview.id)}/view/index.html`}?v=${activeReview.deliveredAt}`
      : viewMode === 'prototypes' && activeProto
      ? `${activeProto.path}?v=${activeProto.mtime}`
      : '';

  const activeDeepFileName =
    viewMode === 'prototypes' && activeProto
      ? activeProto.relPath ?? activeProto.name
      : viewMode === 'reviews' && activeReview
      ? pathBasename(activeReview.filePath)
      : '';

  // Keep browser URL hash synced with the currently opened prototype so refresh stays on this draft!
  useEffect(() => {
    if (!activeDeepFileName || pendingDeepProtoRef.current) return;
    const nextHash = buildProtoDeepHash(activeDeepFileName);
    try {
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, '', nextHash);
      }
    } catch {
      // Ignore history API restrictions
    }
  }, [activeDeepFileName]);

  // Auto-scroll selected card into view in the left list rail
  useEffect(() => {
    if (!activePreviewKey) return;
    const el = document.querySelector<HTMLElement>('.proto-draft-card.is-selected-card');
    el?.scrollIntoView({ block: 'nearest' });
  }, [activePreviewKey, viewMode]);

  // Reset form state ONLY when switching drafts or when a new persisted review arrives (reviewedAt changes),
  // never on background SSE sync ticks while the user is typing.
  const lastPreviewKeyRef = useRef<string>('');
  const lastReviewedAtRef = useRef<number | null>(null);
  useEffect(() => {
    const keyChanged = lastPreviewKeyRef.current !== activePreviewKey;
    const curReviewedAt = boundReview?.reviewedAt ?? null;
    const reviewChanged = curReviewedAt !== lastReviewedAtRef.current;
    if (!keyChanged && !reviewChanged) return;
    lastPreviewKeyRef.current = activePreviewKey;
    lastReviewedAtRef.current = curReviewedAt;
    setOverallNote(boundReview?.overallNote ?? '');
    const nextMap: Record<string, PrototypeBlockFeedback> = {};
    for (const s of boundReview?.sections ?? []) {
      nextMap[s.id] = { blockId: s.id, blockTitle: s.title, decision: 'approve', note: '' };
    }
    for (const b of boundReview?.blockNotes ?? []) {
      nextMap[b.blockId] = { ...b };
    }
    setBlockMap(nextMap);
    if (keyChanged) {
      setDetectedSections(boundReview?.sections ?? []);
      setNativeQuestions([]);
      setFeedbackToast(null);
    }
  }, [activePreviewKey, boundReview?.reviewedAt]);

  // Push platform/theme changes immediately into the loaded iframe
  useEffect(() => {
    applyPreviewEnvToIframe(iframeRef.current, previewPlatform, previewTheme);
  }, [previewPlatform, previewTheme]);

  const handleIframeLoad = () => {
    applyPreviewEnvToIframe(iframeRef.current, previewPlatform, previewTheme);

    // 1. Detect & bind native in-page `.q` question controls (照建议 / 要改 + textarea)
    const detectedNative = bindNativeQuestionsInIframe(
      iframeRef.current,
      boundReview?.blockNotes ?? [],
      (items) => {
        setNativeQuestions(items);
        setBlockMap((prev) => {
          const next = { ...prev };
          for (const it of items) {
            next[it.blockId] = {
              blockId: it.blockId,
              blockTitle: it.blockTitle,
              decision: it.decision,
              note: it.note,
            };
          }
          return next;
        });
      },
      () => submitNativeRef.current(),
      lang,
    );

    if (detectedNative.length > 0) {
      // Prototype has native interactive questions: give preview maximum width by collapsing fallback right rail
      setReviewPanelOpen(false);
    } else {
      // Unrecognized / static prototype: open right-hand fallback review panel automatically
      setReviewPanelOpen(true);
    }

    // 2. Also scan top-level sections for block jumping / fallback panel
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
      if (detectedNative.length === 0) {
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
    }
  };

  const scrollIframeToBlock = (blockId: string) => {
    try {
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return;
      const el =
        doc.getElementById(blockId) ??
        doc.querySelector<HTMLElement>(`.q[data-k="${CSS.escape(blockId)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      // Ignore cross-origin scroll errors
    }
  };

  const allBlocks = useMemo(() => {
    if (nativeQuestions.length > 0) {
      return nativeQuestions.map<PrototypeBlockFeedback>((q) => ({
        blockId: q.blockId,
        blockTitle: q.blockTitle,
        decision: q.decision,
        note: q.note,
      }));
    }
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
  }, [nativeQuestions, detectedSections, blockMap]);

  const nativeChangeCount = nativeQuestions.filter((q) => q.decision === 'comment').length;
  const nativeApproveCount = nativeQuestions.length - nativeChangeCount;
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
    // Sync back to iframe native `.q` if present
    try {
      const doc = iframeRef.current?.contentDocument;
      const qEl = doc?.querySelector<HTMLElement>(`.q[data-k="${CSS.escape(blockId)}"]`);
      if (qEl) {
        const radios = Array.from(qEl.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
        const target =
          decision === 'comment'
            ? radios.find((r) => CHANGE_VALUE_RE.test(r.value)) ?? radios[1]
            : radios.find((r) => !CHANGE_VALUE_RE.test(r.value)) ?? radios[0];
        if (target) target.checked = true;
        qEl.classList.toggle('change', decision === 'comment');
        setNativeQuestions(readNativeQuestionsFromDoc(doc!));
      }
    } catch {
      // Ignore sync errors
    }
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
    try {
      const doc = iframeRef.current?.contentDocument;
      const ta = doc?.querySelector<HTMLTextAreaElement>(`.q[data-k="${CSS.escape(blockId)}"] textarea`);
      if (ta) {
        ta.value = note;
        setNativeQuestions(readNativeQuestionsFromDoc(doc!));
      }
    } catch {
      // Ignore sync errors
    }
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

  const resolveSubmissionIdentity = () => {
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
    return { id, registerIfMissing };
  };

  const submitDecision = async (explicitStatus?: PrototypeReviewStatus, forceAllApprove = false) => {
    if (!onSubmitPrototypeReview) return;
    const { id, registerIfMissing } = resolveSubmissionIdentity();
    if (!id) return;

    const cleanOverall = overallNote.trim();

    // Always pull freshest live choices directly from iframe DOM if native questions exist
    let finalBlocks: PrototypeBlockFeedback[];
    if (nativeQuestions.length > 0 && iframeRef.current?.contentDocument) {
      const freshNative = readNativeQuestionsFromDoc(iframeRef.current.contentDocument);
      finalBlocks = freshNative.map((q) => ({
        blockId: q.blockId,
        blockTitle: q.blockTitle,
        decision: forceAllApprove ? 'approve' : q.decision,
        note: forceAllApprove ? '' : q.note,
      }));
    } else {
      finalBlocks = allBlocks.filter((b) => b.decision === 'comment' || b.note.trim().length > 0);
    }

    const hasAnyChange = finalBlocks.some((b) => b.decision === 'comment');
    const finalStatus: PrototypeReviewStatus =
      explicitStatus ?? (hasAnyChange ? 'changes_requested' : 'approved');

    if (finalStatus === 'changes_requested' && !cleanOverall && !hasAnyChange) {
      setFeedbackToast({
        text: lang === 'zh' ? '请先选择「要改」或写一句总体意见' : 'Please mark a change or enter feedback first',
        isError: true,
      });
      overallInputRef.current?.focus();
      return;
    }

    setSaving(true);
    setFeedbackToast(null);
    try {
      const saved = await onSubmitPrototypeReview({
        id,
        status: finalStatus,
        overallNote: cleanOverall,
        blockNotes: finalBlocks,
        registerIfMissing,
      });
      if (saved) {
        const changeCnt = finalBlocks.filter((b) => b.decision === 'comment').length;
        setFeedbackToast({
          text:
            finalStatus === 'approved'
              ? lang === 'zh'
                ? `已提交「已确认 · 照建议」${finalBlocks.length > 0 ? `（共 ${finalBlocks.length} 题）` : ''}，已写入总控收件箱${saved.inboxId ? ` (#${saved.inboxId})` : ''}，等待总控签收转交`
                : `Submitted Approved (${finalBlocks.length} questions) to orchestrator inbox`
              : finalStatus === 'changes_requested'
              ? lang === 'zh'
                ? `已提交「有意见」（${changeCnt} 题要改），已写入总控收件箱${saved.inboxId ? ` (#${saved.inboxId})` : ''}，等待总控签收转交`
                : `Submitted Changes Requested (${changeCnt} items) to orchestrator inbox`
              : lang === 'zh'
              ? '已重开为待确认'
              : 'Reopened as pending',
        });
      }
    } catch (err) {
      const reason = err instanceof Error && err.message ? `（${err.message}）` : '';
      setFeedbackToast({
        text:
          lang === 'zh'
            ? `提交失败${reason}，请刷新页面或检查中枢连接`
            : `Failed to submit review${reason}`,
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  };

  submitNativeRef.current = () => {
    void submitDecision();
  };

  const copyDeepLink = async () => {
    if (!activeDeepFileName) return;
    const url = `${window.location.origin}/${buildProtoDeepHash(activeDeepFileName)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Fallback: select prompt-free copy
      setFeedbackToast({ text: url });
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
  const hasNativeQuestions = nativeQuestions.length > 0;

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

      {/* Workspace: In-Hub Confirmation Drafts & Prototype Preview + Direct Submit */}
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
                            ? '当前还没有登记的待确认稿。你可以直接切到「全部原型」打开任意确认稿并就地提交，或由总控经 API / CLI / MCP 登记。'
                            : 'No confirmation drafts registered yet. Switch to All Prototypes or register via API/CLI/MCP.'
                          : lang === 'zh'
                          ? '当前筛选下没有匹配的确认稿。'
                          : 'No drafts match the current filter.'}
                      </p>
                      {prototypes.length > 0 && (
                        <button type="button" class="btn" onClick={() => setViewMode('prototypes')}>
                          {lang === 'zh' ? `看全部原型 (${prototypes.length}) ▸` : `Browse All Prototypes (${prototypes.length}) ▸`}
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredReviews.map((rev) => {
                      const commentCnt = rev.blockNotes.filter((b) => b.decision === 'comment').length;
                      const delivery = formatProtoDelivery(rev, lang);
                      return (
                        <div
                          key={rev.id}
                          class={`proto-draft-card is-clickable ${activeReview?.id === rev.id ? 'is-selected-card' : ''}`}
                          onClick={() => setSelectedReviewId(rev.id)}
                        >
                          <div class="proto-draft-top">
                            <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
                              <span class={`badge ${protoStatusBadgeCls(rev.status)}`}>
                                {protoStatusLabel(rev.status, lang)}
                              </span>
                              {delivery && (
                                <span class={delivery.cls} title={delivery.title}>
                                  {delivery.label}
                                </span>
                              )}
                            </div>
                            <span class="proto-draft-time">
                              {rev.reviewedAt ? formatLocalDeliveryTime(rev.reviewedAt) : formatLocalDeliveryTime(rev.deliveredAt)}
                            </span>
                          </div>
                          <div class="proto-draft-title">{rev.title}</div>
                          <div class="proto-draft-meta">
                            <span>{rev.author ? `@${rev.author}` : pathBasename(rev.filePath)}</span>
                            {commentCnt > 0 && (
                              <span class="proto-draft-comments">
                                {lang === 'zh' ? `✎ ${commentCnt} 题要改` : `✎ ${commentCnt} changes`}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )
                ) : (
                  filteredPrototypes.map((p) => {
                    const matched = findReviewForProto(p);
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
                          <span class="proto-draft-time">
                            {matched?.reviewedAt
                              ? formatLocalDeliveryTime(matched.reviewedAt)
                              : formatLocalDeliveryTime(p.mtime)}
                          </span>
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

          {/* Center: Full-Page Inline Prototype Preview + Pinned Direct-Submit Footer when Native Questions Detected */}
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
                  {(currentAuthor || currentTime > 0 || boundReview) && (
                    <small class="proto-toolbar-sub">
                      {currentAuthor ? `@${currentAuthor}` : ''}
                      {currentAuthor && currentTime > 0 ? ' · ' : ''}
                      {currentTime > 0 ? formatLocalDeliveryTime(currentTime) : ''}
                      {boundReview && boundReview.status !== 'pending' && boundReview.reviewedAt
                        ? ` · ${protoStatusLabel(boundReview.status, lang)} ${formatLocalDeliveryTime(boundReview.reviewedAt)}`
                        : ''}
                    </small>
                  )}
                </div>
              </div>

              <div class="proto-toolbar-controls">
                {activeDeepFileName && (
                  <button
                    type="button"
                    data-testid="proto-copy-link"
                    class={`btn btn-hud ${copiedLink ? 'is-on' : ''}`}
                    title={`${window.location.origin}/${buildProtoDeepHash(activeDeepFileName)}`}
                    onClick={() => void copyDeepLink()}
                  >
                    {copiedLink ? '✓ 已复制链接' : '🔗 深链接'}
                  </button>
                )}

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
                    ? hasNativeQuestions
                      ? `✎ 逐题清单 (${nativeQuestions.length})`
                      : '✎ 评审栏'
                    : '✎ Review'}
                </button>
              </div>
            </div>

            <div class="proto-iframe-wrap">
              {activePreviewUrl ? (
                <iframe
                  ref={iframeRef}
                  key={activePreviewKey || activePreviewUrl}
                  title={currentTitle || 'Prototype preview'}
                  src={activePreviewUrl}
                  onLoad={handleIframeLoad}
                  sandbox="allow-scripts allow-same-origin allow-downloads allow-forms"
                  class={`proto-iframe ${previewTheme === 'dark' ? 'is-dark' : 'is-light'}`}
                />
              ) : (
                <div class="proto-stage-empty">
                  {lang === 'zh'
                    ? '从左侧点选任意确认稿或原型，即可直接在中枢内整页预览并提交回复（无需复制粘贴或另开浏览器窗口）。'
                    : 'Select any confirmation draft or prototype on the left to preview and submit feedback directly in the hub.'}
                </div>
              )}
            </div>

            {/* Pinned Direct In-Hub Submit Bar when native in-page questions (.q) are recognized */}
            {activePreviewUrl && hasNativeQuestions && (
              <div class="proto-native-submit-bar" data-testid="proto-native-submit-bar">
                <div class="proto-native-summary">
                  <span class={`badge ${boundReview ? protoStatusBadgeCls(boundReview.status) : 'verify'}`}>
                    {boundReview ? protoStatusLabel(boundReview.status, lang) : lang === 'zh' ? '待确认' : 'Pending'}
                  </span>
                  {(() => {
                    const delivery = formatProtoDelivery(boundReview, lang);
                    return delivery ? (
                      <span class={delivery.cls} title={delivery.title}>
                        {delivery.label}
                      </span>
                    ) : null;
                  })()}
                  <span class="proto-native-counts">
                    {lang === 'zh'
                      ? `已识别页内 ${nativeQuestions.length} 题 · 照建议 ${nativeApproveCount} · 要改 ${nativeChangeCount}（未选默认照建议）`
                      : `${nativeQuestions.length} questions · Approve ${nativeApproveCount} · Changes ${nativeChangeCount}`}
                  </span>
                  {feedbackToast && (
                    <span class={`proto-native-toast ${feedbackToast.isError ? 'is-error' : ''}`}>
                      {feedbackToast.text}
                    </span>
                  )}
                </div>

                <div class="proto-native-controls">
                  <input
                    type="text"
                    class="proto-native-overall-input"
                    value={overallNote}
                    placeholder={lang === 'zh' ? '总体补充一句（选填）...' : 'Optional overall note...'}
                    onInput={(e) => setOverallNote((e.target as HTMLInputElement).value)}
                  />
                  {nativeChangeCount === 0 && (
                    <button
                      type="button"
                      data-testid="proto-btn-approve-all"
                      class="proto-btn proto-btn-approve"
                      disabled={saving}
                      onClick={() => void submitDecision('approved', true)}
                    >
                      ✓ {lang === 'zh' ? '全部照建议 · 提交' : 'Approve All'}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="proto-btn-submit-native"
                    class={`proto-btn ${nativeChangeCount > 0 ? 'proto-btn-changes' : 'proto-btn-approve'}`}
                    disabled={saving}
                    onClick={() => void submitDecision()}
                  >
                    {saving
                      ? lang === 'zh'
                        ? '提交中...'
                        : 'Saving...'
                      : nativeChangeCount > 0
                      ? lang === 'zh'
                        ? `✎ 提交意见（${nativeChangeCount} 题要改）`
                        : `Submit (${nativeChangeCount} changes)`
                      : lang === 'zh'
                      ? '✓ 提交到中枢'
                      : 'Submit to Hub'}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Right Docked Review Panel (Fallback for unrecognized pages, or expandable question navigator for native pages) */}
          {reviewPanelOpen && (
            <section class="hud-panel is-fill-panel proto-review-rail">
              <div class="panel-head">
                <span>
                  {hasNativeQuestions
                    ? lang === 'zh'
                      ? `页内题汇总 (${nativeQuestions.length})`
                      : `Questions (${nativeQuestions.length})`
                    : lang === 'zh'
                    ? '确认与逐块意见'
                    : 'Review & Block Notes'}
                </span>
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
                      {(() => {
                        const delivery = formatProtoDelivery(boundReview, lang);
                        if (!delivery) return null;
                        return (
                          <div class="proto-meta-row">
                            <span>{lang === 'zh' ? '转交状态' : 'Delivery'}</span>
                            <span class={delivery.cls} title={delivery.title}>
                              {delivery.label}
                              {boundReview?.deliveryAt ? ` · ${formatLocalDeliveryTime(boundReview.deliveryAt)}` : ''}
                            </span>
                          </div>
                        );
                      })()}
                    </div>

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

                      {feedbackToast && (
                        <div class={`proto-toast ${feedbackToast.isError ? 'is-error' : ''}`}>
                          {feedbackToast.text}
                        </div>
                      )}

                      <div class="proto-safety-hint">
                        {lang === 'zh'
                          ? '点击后写入中枢数据库并产生事件供总控读取，绝不自动派单。'
                          : 'Writes to hub DB & emits an event for the lead; never auto-dispatches.'}
                      </div>
                    </div>

                    <div class="proto-blocks-section">
                      <div class="proto-blocks-head">
                        <strong>{hasNativeQuestions ? (lang === 'zh' ? '页内逐题（与左侧联动）' : 'Synced Questions') : lang === 'zh' ? '逐块意见' : 'Block-by-Block Notes'}</strong>
                        <small>
                          {lang === 'zh'
                            ? `${allBlocks.length} 项${commentedBlockCount > 0 ? ` · ${commentedBlockCount} 项有意见` : ''}`
                            : `${allBlocks.length} items`}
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
                                  title={lang === 'zh' ? '点此定位到左侧对应位置' : 'Scroll preview to item'}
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
                                    {lang === 'zh' ? '要改' : 'Edit'}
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

                      {!hasNativeQuestions && (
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
                      )}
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
