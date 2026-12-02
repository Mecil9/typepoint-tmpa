import { useState } from 'preact/hooks';
import type { Language, VerifyItem } from '../../src/types.js';
import { uiT, uiVerifyMeta } from '../lib/i18n.js';

interface VerifyQueueProps {
  items: VerifyItem[];
  lang: Language;
  onSubmit: (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => Promise<void>;
}

export function VerifyQueue({ items, lang, onSubmit }: VerifyQueueProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const pending = items.filter((item) => item.status === 'pending');
  const current = pending[0];
  const rest = pending.slice(1);

  const handleAction = async (decision: 'pass' | 'reject' | 'skip') => {
    if (!current || busy) return;
    setBusy(true);
    try {
      await onSubmit(current.id, decision, note.trim() || undefined);
      setNote('');
    } finally {
      setBusy(false);
    }
  };

  if (!current) {
    return (
      <div class="task-card" style={{ color: 'var(--text-dim)' }}>
        {uiT(lang, 'verifyEmpty')}
      </div>
    );
  }

  return (
    <div>
      <div class="verify-focus">
        <div class="task-card-top">
          <span class="badge working">
            {uiT(lang, 'verifyNow')} · 1 / {pending.length}
          </span>
          <span class={`badge ${current.urgency === 'high' ? 'p0' : 'p1'}`}>
            {uiVerifyMeta(lang, current.kind, current.urgency)}
          </span>
        </div>
        <div class="verify-title">{current.title}</div>
        <div class="verify-summary">{current.summary}</div>
        {current.sourceAgent && (
          <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '8px' }}>
            {uiT(lang, 'sourceLabel')} @{current.sourceAgent}
          </div>
        )}
        <input
          class="verify-note"
          value={note}
          onInput={(e) => setNote((e.target as HTMLInputElement).value)}
          placeholder={uiT(lang, 'notePlaceholder')}
        />
        <div class="verify-actions">
          <button type="button" class="btn btn-pass" disabled={busy} onClick={() => void handleAction('pass')}>
            ✓ {uiT(lang, 'passBtn')}
          </button>
          <button type="button" class="btn btn-reject" disabled={busy} onClick={() => void handleAction('reject')}>
            ✕ {uiT(lang, 'rejectBtn')}
          </button>
          <button type="button" class="btn btn-skip" disabled={busy} onClick={() => void handleAction('skip')}>
            {uiT(lang, 'skipBtn')}
          </button>
        </div>
      </div>

      {rest.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer', color: 'var(--text-dim)', fontSize: '11px', marginBottom: '6px' }}>
            +{rest.length} {uiT(lang, 'verifyMore')}
          </summary>
          {rest.map((item, idx) => (
            <div key={item.id} class="task-card">
              <div class="task-card-top">
                <span class="badge">#{idx + 2}</span>
                <span class={`badge ${item.urgency === 'high' ? 'p0' : ''}`}>
                  {uiVerifyMeta(lang, item.kind, item.urgency)}
                </span>
              </div>
              <div style={{ fontWeight: 500 }}>{item.title}</div>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
