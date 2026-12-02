import type { EventInput, EventKind, EventRecord } from '../types.js';

const KINDS = new Set<EventKind>([
  'dispatch',
  'start',
  'progress',
  'deliver',
  'review',
  'accept',
  'verify_pass',
  'verify_reject',
  'blocked',
  'unblock',
  'done',
  'you',
  'note',
  'chat',
]);

export class BadEvent extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadEvent';
  }
}

function boundedText(value: unknown, limit: number, field: string): string {
  if (typeof value !== 'string') throw new BadEvent(`${field} must be a string`);
  return Array.from(value.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ')).slice(0, limit).join('');
}

export function normalizeEvent(rec: unknown): EventRecord {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    throw new BadEvent('Event must be an object');
  }
  const input = rec as EventInput;
  if (typeof input.kind !== 'string' || !KINDS.has(input.kind as EventKind)) {
    throw new BadEvent(`Unknown event kind: ${String(input.kind)}`);
  }
  const ts = input.ts ?? Date.now() / 1000;
  if (typeof ts !== 'number' || !Number.isFinite(ts)) {
    throw new BadEvent('ts must be a finite number');
  }
  const task = input.task ?? null;
  if (task !== null && (typeof task !== 'number' || !Number.isSafeInteger(task) || task <= 0)) {
    throw new BadEvent('task must be a positive safe integer or null');
  }
  const to = input.kind === 'dispatch' ? input.to : null;
  if (input.kind === 'dispatch' && (typeof to !== 'string' || !to.trim())) {
    throw new BadEvent('dispatch requires a non-empty target');
  }
  return {
    ts: Math.round(ts * 10) / 10,
    who: boundedText(input.who ?? 'user', 32, 'who') || 'user',
    kind: input.kind as EventKind,
    text: boundedText(input.text ?? '', 300, 'text'),
    task: task as number | null,
    to: to === null || to === undefined ? null : boundedText(to, 32, 'to'),
    file: input.file == null ? null : boundedText(input.file, 200, 'file'),
  };
}
