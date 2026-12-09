export type HashRouteTab =
  | 'hub'
  | 'plan'
  | 'features'
  | 'issues'
  | 'kb'
  | 'reports'
  | 'pages'
  | 'diagrams'
  | 'git';

export interface ParsedHashRoute {
  tab: HashRouteTab;
  protoFile?: string;
  reviewId?: string;
}

const VALID_TABS = new Set<HashRouteTab>([
  'hub',
  'plan',
  'features',
  'issues',
  'kb',
  'reports',
  'pages',
  'diagrams',
  'git',
]);

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * Parse SPA hash routes such as:
 * - `#/pages/proto/assistant-node5-confirm.html`
 * - `#/pages/proto/subdir/demo.html`
 * - `#/pages/review/asr-confirm`
 * - `#/plan`, `#/git`, `#/hub`
 */
export function parseHashRoute(rawHash: string): ParsedHashRoute | null {
  const cleaned = rawHash.trim().replace(/^#\/?/, '');
  if (!cleaned) return null;

  const segments = cleaned.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return null;

  const first = segments[0].toLowerCase() as HashRouteTab;
  if (!VALID_TABS.has(first)) return null;

  if (first === 'pages' && segments.length >= 3) {
    const sub = segments[1].toLowerCase();
    const rest = segments.slice(2).map(safeDecode).join('/');
    if (sub === 'proto' && rest) {
      return { tab: 'pages', protoFile: rest };
    }
    if (sub === 'review' && rest) {
      return { tab: 'pages', reviewId: rest };
    }
  }

  return { tab: first };
}

export function encodePathSegments(relPath: string): string {
  return relPath
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export function buildProtoDeepHash(protoFile: string): string {
  return `#/pages/proto/${encodePathSegments(protoFile)}`;
}

export function buildReviewDeepHash(reviewId: string): string {
  return `#/pages/review/${encodeURIComponent(reviewId)}`;
}

export function buildTabHash(tab: HashRouteTab): string {
  return `#/${tab}`;
}
