import type { Event, Language } from '../../src/types.js';
import { uiT } from '../lib/i18n.js';

interface ReplayBarProps {
  events: Event[];
  replayTs: number | null;
  onChangeReplayTs: (ts: number | null) => void;
  playing: boolean;
  onTogglePlay: () => void;
  lang: Language;
}

function fmtClock(ts: number): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function ReplayBar({ events, replayTs, onChangeReplayTs, playing, onTogglePlay, lang }: ReplayBarProps) {
  const minTs = events.length > 0 ? events[0].ts : Math.floor(Date.now() / 1000);
  const maxTs = events.length > 0 ? Math.max(events.at(-1)!.ts, minTs + 1) : minTs + 1;
  const currentTs = replayTs ?? maxTs;

  return (
    <footer class="replay-bar">
      <button type="button" class="btn btn-hud" onClick={onTogglePlay} disabled={events.length === 0}>
        {playing ? '⏸' : '▶'}
      </button>
      <span style={{ color: replayTs === null ? 'var(--emerald)' : 'var(--amber)' }}>
        {replayTs === null ? uiT(lang, 'replayLive') : `${uiT(lang, 'replayPrefix')} ${fmtClock(currentTs)}`}
      </span>
      <input
        type="range"
        min={minTs}
        max={maxTs}
        step={1}
        value={currentTs}
        onInput={(e) => {
          const val = Number((e.target as HTMLInputElement).value);
          onChangeReplayTs(val >= maxTs ? null : val);
        }}
      />
      <span>{fmtClock(maxTs)}</span>
      {replayTs !== null && (
        <button type="button" class="btn btn-hud" onClick={() => onChangeReplayTs(null)}>
          {uiT(lang, 'replayBack')}
        </button>
      )}
    </footer>
  );
}
