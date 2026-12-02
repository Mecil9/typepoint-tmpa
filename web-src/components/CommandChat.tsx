import { useEffect, useState } from 'preact/hooks';
import type {
  ChatAttachment,
  ChatMessage,
  InboxSource,
  Language,
  OrchestratorInboxItem,
  VerifyItem,
} from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface CommandChatProps {
  messages: ChatMessage[];
  inbox?: OrchestratorInboxItem[];
  activeController: 'lead' | 'deputy';
  orchestratorHasPane?: boolean;
  verifyQueue: VerifyItem[];
  hideActionPill?: boolean;
  hideFab?: boolean;
  externalOpenSeq?: number;
  prefill?: { text: string; seq: number; source?: InboxSource; contextRef?: string | null } | null;
  lang: Language;
  onSwitchController: (next: 'lead' | 'deputy') => Promise<void>;
  onSend: (
    text: string,
    attachments: ChatAttachment[],
    to?: string,
    meta?: { source?: InboxSource; contextRef?: string | null; autoReply?: boolean },
  ) => Promise<void>;
  onUpload?: (mime: string, base64Data: string) => Promise<ChatAttachment>;
  onCopyPrompt?: (text: string) => void;
  onJumpToVerify?: () => void;
}

const AUTO_REPLY_STORAGE_KEY = 'tmpa-chat-autoreply';

function readStoredAutoReply(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_REPLY_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage errors
  }
  return true;
}

export function CommandChat({
  messages,
  inbox = [],
  activeController,
  orchestratorHasPane = false,
  verifyQueue,
  hideActionPill,
  hideFab,
  externalOpenSeq,
  prefill,
  lang,
  onSwitchController,
  onSend,
  onUpload,
  onCopyPrompt,
  onJumpToVerify,
}: CommandChatProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [autoReply, setAutoReply] = useState<boolean>(() => readStoredAutoReply());
  const [pendingMeta, setPendingMeta] = useState<{ source?: InboxSource; contextRef?: string | null } | null>(null);

  const pendingItems = verifyQueue.filter((v) => v.status === 'pending');
  const urgentVerify = pendingItems.find((v) => v.urgency === 'high') ?? pendingItems[0] ?? null;

  const inboxPending = inbox.filter((i) => i.status === 'pending');
  const inboxProcessing = inbox.filter((i) => i.status === 'processing');
  const answeredContextRefs = new Set(
    inbox.filter((i) => i.source === 'grill' && i.contextRef).map((i) => i.contextRef!),
  );
  const activeGrillItems = inbox.filter(
    (item) =>
      item.grillCard !== null &&
      !answeredContextRefs.has(`inbox:${item.id}`) &&
      (item.status === 'pending' || item.status === 'processing' || item.status === 'replied'),
  );
  const latestGrillItem = activeGrillItems.at(-1) ?? null;

  useEffect(() => {
    if (externalOpenSeq && externalOpenSeq > 0) {
      setOpen(true);
    }
  }, [externalOpenSeq]);

  useEffect(() => {
    if (prefill && prefill.text) {
      setText(prefill.text);
      setPendingMeta(
        prefill.source || prefill.contextRef
          ? { source: prefill.source, contextRef: prefill.contextRef }
          : null,
      );
      setOpen(true);
    }
  }, [prefill]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleAutoReply = () => {
    setAutoReply((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(AUTO_REPLY_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const submit = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await onSend(text.trim(), attachments, activeController, {
        ...(pendingMeta ?? {}),
        ...(!orchestratorHasPane && autoReply ? { autoReply: true } : {}),
      });
      setText('');
      setAttachments([]);
      setPendingMeta(null);
    } finally {
      setSending(false);
    }
  };

  const submitGrillOption = async (option: string, itemId: number) => {
    if (sending) return;
    setSending(true);
    try {
      await onSend(option, [], activeController, {
        source: 'grill',
        contextRef: `inbox:${itemId}`,
        ...(!orchestratorHasPane && autoReply ? { autoReply: true } : {}),
      });
    } finally {
      setSending(false);
    }
  };

  const handlePaste = async (e: ClipboardEvent) => {
    if (!onUpload || !e.clipboardData) return;
    const files = Array.from(e.clipboardData.files).filter((f) =>
      ['image/png', 'image/jpeg', 'image/webp'].includes(f.type),
    );
    if (files.length === 0) return;
    e.preventDefault();
    for (const file of files.slice(0, 4)) {
      const b64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.readAsDataURL(file);
      });
      if (b64) {
        const uploaded = await onUpload(file.type, b64);
        setAttachments((prev) => [...prev, uploaded]);
      }
    }
  };

  return (
    <>
      {urgentVerify && !hideActionPill && (
        <button
          type="button"
          class="action-needed-pill"
          onClick={() => (onJumpToVerify ? onJumpToVerify() : setOpen(true))}
        >
          <span class="badge p0">{uiT(lang, 'actionNeededLabel')}</span>
          <span class="action-needed-title">{urgentVerify.title}</span>
          {pendingItems.length > 1 && <small>+{pendingItems.length - 1}</small>}
        </button>
      )}

      {!open ? (
        !hideFab && (
          <button type="button" class="chat-fab" onClick={() => setOpen(true)}>
            💬 {uiT(lang, 'chatOpen')} ({activeController === 'deputy' ? uiT(lang, 'controllerDeputy') : uiT(lang, 'controllerLead')} · ⌘K)
          </button>
        )
      ) : (
        <section class="chat-drawer" aria-label={uiT(lang, 'chatTitle')}>
          <div class="panel-head" style={{ gap: '8px', flexWrap: 'wrap' }}>
            <span>{uiT(lang, 'chatTitle')}</span>
            <div class="controller-switch" role="group" aria-label={uiT(lang, 'controllerLabel')}>
              <button
                type="button"
                class={`fx-chip ${activeController === 'lead' ? 'is-active' : ''}`}
                onClick={() => void onSwitchController('lead')}
              >
                {uiT(lang, 'controllerLead')}
              </button>
              <button
                type="button"
                class={`fx-chip ${activeController === 'deputy' ? 'is-active' : ''}`}
                onClick={() => void onSwitchController('deputy')}
              >
                {uiT(lang, 'controllerDeputy')}
              </button>
            </div>
            {!orchestratorHasPane && (
              <button
                type="button"
                class={`fx-chip chat-mode-chip ${autoReply ? 'is-active' : ''}`}
                title={uiT(lang, 'chatAutoReplyTip')}
                onClick={toggleAutoReply}
              >
                {autoReply ? `⚡ ${uiT(lang, 'chatAutoReplyOn')}` : `📥 ${uiT(lang, 'chatAutoReplyOff')}`}
              </button>
            )}
            <button type="button" class="btn" style={{ padding: '2px 6px' }} onClick={() => setOpen(false)}>
              ✕
            </button>
          </div>
          {(inboxPending.length > 0 || inboxProcessing.length > 0) && (
            <div class="inbox-status-bar">
              {inboxProcessing.length > 0 && (
                <span class="inbox-chip is-processing">✦ {inboxProcessing.length} {uiT(lang, 'inboxThinkingBadge')}</span>
              )}
              {inboxPending.length > 0 && (
                <span class="inbox-chip is-pending">⏳ {inboxPending.length} {uiT(lang, 'inboxPendingBadge')}</span>
              )}
              {!orchestratorHasPane && !autoReply && inboxPending.length > 0 && (
                <button
                  type="button"
                  class="inbox-wake-btn"
                  title={uiT(lang, 'chatInboxOnlyTip')}
                  onClick={() =>
                    onCopyPrompt?.(
                      lang === 'zh'
                        ? '请调用 tmpa_inbox_pull 拉取并处理看板中控收件箱里的待处理消息。'
                        : 'Please call tmpa_inbox_pull to inspect and reply to pending Web Console inbox messages.',
                    )
                  }
                >
                  📋 {uiT(lang, 'chatCopyWakeBtn')}
                </button>
              )}
            </div>
          )}
          <div class="chat-messages">
            {messages.map((m) => (
              <div key={m.id} class={`chat-msg ${m.who === 'user' ? 'user' : ''}`}>
                <div style={{ fontSize: '11px', color: 'var(--cyan)', marginBottom: '2px' }}>
                  @{m.who}
                  {m.to ? ` → @${m.to}` : ''}
                </div>
                <div>{m.text}</div>
                {m.attachments.length > 0 && (
                  <div style={{ marginTop: '6px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {m.attachments.map((att) => (
                      <img
                        key={att.id}
                        src={`/api/attachment/${att.id}`}
                        alt={att.id}
                        style={{ maxHeight: '64px', borderRadius: '4px', border: '1px solid var(--line)' }}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
            {latestGrillItem?.grillCard && (
              <div class="grill-card">
                <div class="grill-card-head">
                  {latestGrillItem.grillCard.mode === 'requirement_change'
                    ? uiT(lang, 'grillChangeTitle')
                    : uiT(lang, 'grillCardTitle')}
                </div>
                <div class="grill-card-q">{latestGrillItem.grillCard.question}</div>
                <div class="grill-card-opts">
                  {latestGrillItem.grillCard.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      class={`grill-opt-btn ${latestGrillItem.grillCard?.recommended === opt ? 'is-rec' : ''}`}
                      disabled={sending}
                      onClick={() => void submitGrillOption(opt, latestGrillItem.id)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div class="chat-footer">
            {attachments.length > 0 && (
              <div style={{ fontSize: '11px', color: 'var(--emerald)' }}>
                {attachments.length} image(s) attached
              </div>
            )}
            <textarea
              rows={2}
              value={text}
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
              onPaste={(e) => void handlePaste(e)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
              placeholder={uiT(lang, 'chatPlaceholder')}
            />
            <button type="button" class="btn btn-pass" disabled={sending} onClick={() => void submit()}>
              {uiT(lang, 'chatSend')} → {activeController === 'deputy' ? uiT(lang, 'controllerDeputy') : uiT(lang, 'controllerLead')}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
