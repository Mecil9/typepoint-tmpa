import { t } from './i18n.js';
import type { AgentStatus, Event, EventKind, Language } from '../types.js';

export interface WakeState {
  readonly after: number;
  readonly pending: readonly Event[];
  readonly orchestratorName: string;
  readonly lang: Language;
}

const WAKING_KINDS = new Set<EventKind>([
  'deliver',
  'review',
  'blocked',
  'you',
  'note',
  'verify_pass',
  'verify_reject',
]);

export function wakeEvents(events: readonly Event[], orchestratorName: string): Event[] {
  return events.filter((event) => event.who !== orchestratorName && WAKING_KINDS.has(event.kind));
}

export function formatWakeNote(events: readonly Event[], lang: Language = 'en'): string {
  if (!events.length) return '';
  const items = events
    .map((event) => {
      const task = event.task === null ? '' : ` #${event.task}`;
      const text = event.text ? `: ${event.text}` : '';
      return `${event.who} ${t(`kind.${event.kind}`, {}, lang)}${task}${text}`;
    })
    .join('; ');
  const summary = t('wake.summary', { count: events.length, items }, lang).replace(
    /\r\n|[\r\n\u2028\u2029]/g,
    ' ',
  );
  const suffix = t('wake.suffix', {}, lang);
  if (Array.from(summary + suffix).length <= 400) return summary + suffix;
  const truncated = t('wake.truncated', {}, lang);
  return Array.from(summary).slice(0, 400 - Array.from(truncated).length).join('') + truncated;
}

export function tickWake(
  state: WakeState,
  { events, status }: { events: readonly Event[]; status: AgentStatus },
): { state: WakeState; send: string | null } {
  const fresh = events.filter((event) => event.n > state.after);
  const after = fresh.reduce((highest, event) => Math.max(highest, event.n), state.after);
  const unique = new Map(
    wakeEvents([...state.pending, ...fresh], state.orchestratorName).map((event) => [event.n, event]),
  );
  const pending = [...unique.values()].sort((a, b) => a.n - b.n);
  const send = pending.length && (status === 'idle' || status === 'done') ? formatWakeNote(pending, state.lang) : null;
  return {
    state: { ...state, after, pending: send === null ? pending : [] },
    send,
  };
}
