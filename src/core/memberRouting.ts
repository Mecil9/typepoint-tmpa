import type { AgentKind } from '../types.js';
import { ORCA_SESSION_PREFIX } from '../runtime/orca.js';

export interface MemberRoutingEntry {
  name: string;
  pane?: string;
  session?: string;
  kind?: AgentKind;
  model?: string;
}

const VALID_AGENT_KINDS = new Set<AgentKind>([
  'claude',
  'codex',
  'deepseek',
  'gemini',
  'pi',
  'opencode',
  'antigravity',
  'agy',
  'grok',
]);

export function normalizeAgentKind(raw: string | null | undefined): AgentKind | null {
  if (!raw || typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  if (VALID_AGENT_KINDS.has(lower as AgentKind)) return lower as AgentKind;
  if (lower === 'dsh') return 'deepseek';
  return null;
}

export function inferAgentKind(
  explicitKind?: string | null,
  target?: string | null,
  model?: string | null,
): AgentKind | undefined {
  const direct = normalizeAgentKind(explicitKind);
  if (direct) return direct;

  const combined = `${target ?? ''} ${model ?? ''}`.trim();
  if (!combined) return undefined;

  if (/\bantigravity\b|\bagy\b|gemini[\s._-]*4[\s._-]*neon|gemini[\s._-]*neon/i.test(combined)) {
    return 'antigravity';
  }
  if (/\bgrok\b/i.test(combined)) return 'grok';
  if (/(?:^|[\s·•/-])pi(?:$|[\s·•/-])/i.test(combined)) return 'pi';
  if (/\bdeepseek\b/i.test(combined)) return 'deepseek';
  if (/\bcodex\b|\bgpt-[0-9]/i.test(combined)) return 'codex';
  if (/\bclaude\b/i.test(combined)) return 'claude';
  if (/\bgemini\b/i.test(combined)) return 'gemini';
  if (/\bopencode\b/i.test(combined)) return 'opencode';
  return undefined;
}

export function cleanRoutingModelLabel(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .replace(/\s*[（(]\s*Orca[^)）]*[)）]\s*$/i, '')
    .trim();
  return cleaned || undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function parseSingleRoutingRecord(
  name: string,
  rec: Record<string, unknown>,
  aliases?: Record<string, string>,
): MemberRoutingEntry | null {
  const mappedName = (aliases && aliases[name]) || name;
  const cleanName = mappedName.trim();
  if (!cleanName) return null;

  const orcaObj = asRecord(rec.orca);
  const orcaId = nonEmptyString(orcaObj?.id);
  const orcaKind = nonEmptyString(orcaObj?.kind);
  const host = nonEmptyString(rec.host);
  const rawPane = nonEmptyString(rec.pane);
  const rawSession = nonEmptyString(rec.session);
  const explicitKind = nonEmptyString(rec.kind);
  const target = nonEmptyString(rec.target);
  const rawModel = nonEmptyString(rec.model);

  let session = orcaId ?? rawSession;
  let pane: string | undefined;

  if (orcaId) {
    if (!orcaKind || orcaKind === 'chat') {
      pane = `${ORCA_SESSION_PREFIX}${orcaId}`;
    } else if (rawPane && (rawPane.startsWith(ORCA_SESSION_PREFIX) || rawPane.startsWith('term_'))) {
      pane = rawPane;
    }
  } else if (rawPane) {
    if (
      rawPane.startsWith(ORCA_SESSION_PREFIX) ||
      rawPane.startsWith('term_') ||
      rawPane.startsWith('%') ||
      rawPane.startsWith('pane_')
    ) {
      pane = rawPane;
      if (!session && rawPane.startsWith(ORCA_SESSION_PREFIX)) {
        session = rawPane.slice(ORCA_SESSION_PREFIX.length);
      }
    }
  } else if (session && host?.toLowerCase() === 'orca') {
    pane = `${ORCA_SESSION_PREFIX}${session}`;
  }

  const model = cleanRoutingModelLabel(rawModel) ?? cleanRoutingModelLabel(target);
  const kind = inferAgentKind(explicitKind, target, rawModel);

  if (!pane && !session && !kind && !model) return null;

  return {
    name: cleanName,
    ...(pane ? { pane } : {}),
    ...(session ? { session } : {}),
    ...(kind ? { kind } : {}),
    ...(model ? { model } : {}),
  };
}

/**
 * Parse a project's live member routing JSON into normalized routing entries.
 * Supports:
 * 1) `{ members: [{ name, pane?, session?, kind?, model?, orca?: { id, kind } }] }` or top-level array
 * 2) `{ "<memberName>": { pane?, session?, kind?, model?, target?, orca?: { id, kind } } }`
 */
export function parseMemberRoutingJson(
  raw: unknown,
  aliases?: Record<string, string>,
): MemberRoutingEntry[] {
  const out: MemberRoutingEntry[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const rec = asRecord(item);
      const name = nonEmptyString(rec?.name);
      if (!rec || !name) continue;
      const parsed = parseSingleRoutingRecord(name, rec, aliases);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  const root = asRecord(raw);
  if (!root) return out;

  if (Array.isArray(root.members)) {
    for (const item of root.members) {
      const rec = asRecord(item);
      const name = nonEmptyString(rec?.name);
      if (!rec || !name) continue;
      const parsed = parseSingleRoutingRecord(name, rec, aliases);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  for (const [key, value] of Object.entries(root)) {
    if (key.startsWith('$') || key.startsWith('_')) continue;
    const rec = asRecord(value);
    if (!rec) continue;
    const parsed = parseSingleRoutingRecord(key, rec, aliases);
    if (parsed) out.push(parsed);
  }

  return out;
}
