import type { KbDocRecord } from '../types.js';

export const DEFAULT_KB_GRAPH_LIMIT = 150;

export const KB_KIND_ORDER: readonly KbDocRecord['kind'][] = [
  'spec',
  'rule',
  'analysis',
  'delivery',
  'review',
  'evidence',
  'doc',
] as const;

export const KB_KIND_COLOR: Record<KbDocRecord['kind'], string> = {
  spec: '#22d3ee',
  rule: '#a855f7',
  analysis: '#f59e0b',
  delivery: '#34d399',
  review: '#60a5fa',
  evidence: '#f472b6',
  doc: '#94a3b8',
};

export interface KbGraphNode {
  id: string;
  doc: KbDocRecord;
  x: number;
  y: number;
  radius: number;
  color: string;
  clusterKind: KbDocRecord['kind'];
}

export interface KbGraphCluster {
  kind: KbDocRecord['kind'];
  cx: number;
  cy: number;
  radius: number;
  color: string;
  count: number;
}

export interface KbGraphEdge {
  from: string;
  to: string;
}

export interface KbGraphLayout {
  nodes: KbGraphNode[];
  nodeById: Map<string, KbGraphNode>;
  clusters: KbGraphCluster[];
  edges: KbGraphEdge[];
  neighbors: Map<string, Set<string>>;
}

export interface SelectKbGraphResult {
  nodes: KbDocRecord[];
  matchIds: Set<string>;
  totalMatching: number;
}

function docMatchesQuery(doc: KbDocRecord, qLower: string): boolean {
  if (!qLower) return true;
  if (doc.id.toLowerCase().includes(qLower)) return true;
  if (doc.title.toLowerCase().includes(qLower)) return true;
  if (doc.path.toLowerCase().includes(qLower)) return true;
  for (const tag of doc.tags) {
    if (tag.toLowerCase().includes(qLower)) return true;
  }
  return false;
}

function compareByImportance(a: KbDocRecord, b: KbDocRecord): number {
  if (b.citedCount !== a.citedCount) return b.citedCount - a.citedCount;
  if (b.refs.length !== a.refs.length) return b.refs.length - a.refs.length;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id.localeCompare(b.id);
}

/**
 * D15: Select up to `limit` (default 150) most-cited knowledge base nodes for Canvas rendering.
 * When a search query is active, prioritizes matching docs and pulls in their direct neighbors
 * so searching within thousands of docs immediately surfaces the relevant subgraph.
 */
export function selectKbGraphNodes(
  docs: readonly KbDocRecord[],
  options: {
    limit?: number;
    kindFilter?: 'all' | KbDocRecord['kind'];
    search?: string;
  } = {},
): SelectKbGraphResult {
  const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_KB_GRAPH_LIMIT));
  const kindFilter = options.kindFilter ?? 'all';
  const qLower = (options.search ?? '').trim().toLowerCase();

  const kindFiltered = kindFilter === 'all' ? [...docs] : docs.filter((d) => d.kind === kindFilter);
  kindFiltered.sort(compareByImportance);

  if (!qLower) {
    const selected = kindFiltered.slice(0, limit);
    return {
      nodes: selected,
      matchIds: new Set<string>(),
      totalMatching: kindFiltered.length,
    };
  }

  const byId = new Map<string, KbDocRecord>();
  const incoming = new Map<string, string[]>();
  for (const d of docs) {
    byId.set(d.id, d);
    for (const ref of d.refs) {
      const list = incoming.get(ref);
      if (list) list.push(d.id);
      else incoming.set(ref, [d.id]);
    }
  }

  const matches = kindFiltered.filter((d) => docMatchesQuery(d, qLower));
  const matchIds = new Set(matches.map((d) => d.id));
  const picked: KbDocRecord[] = [];
  const pickedIds = new Set<string>();

  for (const m of matches) {
    if (picked.length >= limit) break;
    picked.push(m);
    pickedIds.add(m.id);
  }

  // Pull in direct 1-hop neighbors of matched docs (sorted by citations) until `limit`
  if (picked.length < limit && matches.length > 0) {
    const neighborCandidates = new Map<string, KbDocRecord>();
    for (const m of matches.slice(0, 60)) {
      for (const refId of m.refs) {
        if (!pickedIds.has(refId)) {
          const target = byId.get(refId);
          if (target) neighborCandidates.set(target.id, target);
        }
      }
      for (const citingId of incoming.get(m.id) ?? []) {
        if (!pickedIds.has(citingId)) {
          const src = byId.get(citingId);
          if (src) neighborCandidates.set(src.id, src);
        }
      }
    }
    const sortedNeighbors = Array.from(neighborCandidates.values()).sort(compareByImportance);
    for (const nb of sortedNeighbors) {
      if (picked.length >= limit) break;
      picked.push(nb);
      pickedIds.add(nb.id);
    }
  }

  return {
    nodes: picked,
    matchIds,
    totalMatching: matches.length,
  };
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * D15: Deterministic category-clustered layout for Canvas rendering.
 * Groups nodes by `kind`, places clusters around the viewport with area proportional to cluster size,
 * and packs nodes inside each cluster on a golden-angle spiral (highest-cited hubs near cluster center).
 */
export function buildKbGraphLayout(
  docs: readonly KbDocRecord[],
  width: number,
  height: number,
): KbGraphLayout {
  const safeW = Math.max(320, width);
  const safeH = Math.max(260, height);
  const cx = safeW * 0.5;
  const cy = safeH * 0.52;

  const grouped = new Map<KbDocRecord['kind'], KbDocRecord[]>();
  for (const doc of docs) {
    const kind = KB_KIND_COLOR[doc.kind] ? doc.kind : 'doc';
    const arr = grouped.get(kind);
    if (arr) arr.push(doc);
    else grouped.set(kind, [doc]);
  }

  // Keep deterministic cluster order sorted by cluster size DESC (then canonical kind order)
  const activeKinds = Array.from(grouped.keys()).sort((a, b) => {
    const diff = (grouped.get(b)?.length ?? 0) - (grouped.get(a)?.length ?? 0);
    if (diff !== 0) return diff;
    return KB_KIND_ORDER.indexOf(a) - KB_KIND_ORDER.indexOf(b);
  });

  const totalCount = Math.max(1, docs.length);
  const minDim = Math.min(safeW, safeH);
  const orbitRx = activeKinds.length <= 1 ? 0 : safeW * 0.29;
  const orbitRy = activeKinds.length <= 1 ? 0 : safeH * 0.27;

  const clusters: KbGraphCluster[] = [];
  const nodes: KbGraphNode[] = [];
  const nodeById = new Map<string, KbGraphNode>();

  activeKinds.forEach((kind, cIdx) => {
    const members = [...(grouped.get(kind) ?? [])].sort(compareByImportance);
    const share = members.length / totalCount;
    const color = KB_KIND_COLOR[kind] ?? '#94a3b8';

    let clusterCx = cx;
    let clusterCy = cy;
    let clusterR = minDim * 0.34;

    if (activeKinds.length === 1) {
      clusterR = minDim * 0.38;
    } else if (activeKinds.length === 2) {
      const offset = safeW * 0.22;
      clusterCx = cx + (cIdx === 0 ? -offset : offset);
      clusterCy = cy;
      clusterR = Math.max(38, Math.min(minDim * 0.3, minDim * (0.14 + Math.sqrt(share) * 0.24)));
    } else {
      // Place largest cluster near upper-left / golden distribution around ring
      const angle = (cIdx / activeKinds.length) * Math.PI * 2 - Math.PI * 0.65;
      clusterCx = cx + Math.cos(angle) * orbitRx;
      clusterCy = cy + Math.sin(angle) * orbitRy;
      clusterR = Math.max(32, Math.min(minDim * 0.26, minDim * (0.09 + Math.sqrt(share) * 0.22)));
    }

    clusters.push({
      kind,
      cx: clusterCx,
      cy: clusterCy,
      radius: clusterR,
      color,
      count: members.length,
    });

    const n = members.length;
    for (let i = 0; i < n; i += 1) {
      const doc = members[i];
      const rad = 3.5 + Math.min(9.5, Math.log1p(Math.max(0, doc.citedCount)) * 1.9);
      let x = clusterCx;
      let y = clusterCy;
      if (n > 1) {
        const frac = Math.sqrt((i + 0.5) / n);
        const theta = i * GOLDEN_ANGLE + cIdx * 0.7;
        const spread = Math.max(10, clusterR - rad - 6);
        x = clusterCx + Math.cos(theta) * frac * spread;
        y = clusterCy + Math.sin(theta) * frac * spread;
      }
      // Keep inside viewport padding
      x = Math.max(18, Math.min(safeW - 18, x));
      y = Math.max(26, Math.min(safeH - 22, y));

      const node: KbGraphNode = {
        id: doc.id,
        doc,
        x,
        y,
        radius: rad,
        color,
        clusterKind: kind,
      };
      nodes.push(node);
      nodeById.set(doc.id, node);
    }
  });

  // Build visible edges and symmetric 1-hop neighbor adjacency map
  const edges: KbGraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const neighbors = new Map<string, Set<string>>();
  for (const node of nodes) {
    neighbors.set(node.id, new Set<string>());
  }

  for (const node of nodes) {
    for (const ref of node.doc.refs) {
      if (ref === node.id || !nodeById.has(ref)) continue;
      const key = `${node.id}->${ref}`;
      if (edgeKeys.has(key)) continue;
      edgeKeys.add(key);
      edges.push({ from: node.id, to: ref });
      neighbors.get(node.id)!.add(ref);
      neighbors.get(ref)!.add(node.id);
    }
  }

  return { nodes, nodeById, clusters, edges, neighbors };
}

/**
 * Return the set of node IDs to highlight when `selectedId` is clicked:
 * the selected node itself plus all direct 1-hop neighbors (outgoing refs & incoming citations).
 */
export function getKbNeighborhood(
  selectedId: string | null,
  neighbors: Map<string, Set<string>>,
): Set<string> {
  const out = new Set<string>();
  if (!selectedId) return out;
  out.add(selectedId);
  const direct = neighbors.get(selectedId);
  if (direct) {
    for (const nb of direct) out.add(nb);
  }
  return out;
}
