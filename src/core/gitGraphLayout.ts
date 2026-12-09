import type { GitGraphPayload } from '../types.js';

export type GitGraphMode = 'minimal' | 'overview' | 'all';

export interface GitGraphLayoutOptions {
  mode?: GitGraphMode;
  days?: number; // 0 = all time
  now?: number; // epoch seconds
  lines?: ReadonlySet<string>;
  q?: string;
  expand?: ReadonlySet<string>; // clicked "+N" edge keys ("fromSha|parentIdx")
  openLines?: ReadonlySet<string>; // clicked "+N heads" line names
  perLine?: number;
  maxGroups?: number;
}

export interface GitGraphNode {
  sha: string;
  row: number;
  group: number;
  slot: number;
  lane: number;
  line: string;
  ts: number;
  merge: boolean;
  subject: string;
  author: string;
  refs: Array<{ kind: 'head' | 'tag'; name: string }>;
  worktrees: Array<{ path: string; sha: string; branch: string | null }>;
  isMain: boolean;
}

export interface GitGraphEdge {
  from: string;
  to: string | null;
  skipped: number;
  key: string;
}

export interface GitGraphGroup {
  name: string;
  fromLane: number;
  width: number;
  colorIndex: number;
}

export interface GitGraphLayoutResult {
  nodes: GitGraphNode[];
  edges: GitGraphEdge[];
  nodeBySha: Map<string, GitGraphNode>;
  groups: GitGraphGroup[];
  totalLanes: number;
  hiddenHeads: Map<string, number>;
  allLines: Array<[string, number]>;
  totals: {
    commits: number;
    branches: number;
    tags: number;
    worktrees: number;
  };
}

interface InternalCommit {
  sha: string;
  parents: string[];
  ts: number;
  author: string;
  subject: string;
  kids: number;
  owner?: string;
}

const DAY_SEC = 86400;
const MAX_SLOT = 10;

export function lineOfBranch(name: string): string {
  if (name === 'main' || name === 'master') return name;
  return name.includes('/') ? name.split('/')[0] : name;
}

export function isTrunkBranch(name: string): boolean {
  return name === 'main' || name === 'master' || /\/(main|master)$/.test(name) || /-stable$/.test(name);
}

/**
 * Pure topological Git DAG layout engine:
 * - Walks each branch head's first-parent chain (trunks first, then newest) to assign real branch-line ownership.
 * - Groups swimlanes by branch prefix (`main`, `feat/`, `d94/`, `m2/`, ...).
 * - Folds plain intermediate commits into clickable `+N` pills in `minimal` & `overview` modes.
 * - Allocates stable vertical lane slots inside each branch group so rails stay straight and readable.
 */
export function buildGitGraphLayout(
  data: GitGraphPayload,
  opts: GitGraphLayoutOptions = {},
): GitGraphLayoutResult {
  const mode: GitGraphMode = opts.mode ?? 'overview';
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const days = opts.days ?? 0;
  const since = days > 0 ? now - days * DAY_SEC : 0;
  const filterLines = opts.lines ?? new Set<string>();
  const q = (opts.q ?? '').trim().toLowerCase();
  const expand = opts.expand ?? new Set<string>();
  const openLines = opts.openLines ?? new Set<string>();
  const maxGroups = opts.maxGroups ?? 14;

  const commitMap = new Map<string, InternalCommit>();
  for (const [sha, parents, ts, author, subject] of data.commits) {
    commitMap.set(sha, { sha, parents, ts, author, subject, kids: 0 });
  }
  for (const c of commitMap.values()) {
    for (const p of c.parents) {
      const parent = commitMap.get(p);
      if (parent) parent.kids += 1;
    }
  }

  const heads = data.refs.filter((r) => r.kind === 'head' && commitMap.has(r.sha));
  const tags = data.refs.filter((r) => r.kind === 'tag' && commitMap.has(r.sha));

  // Assign real branch ownership by walking first-parent chains, trunks first then newest heads.
  const orderedHeads = [...heads].sort((a, b) => {
    const trunkDiff = Number(isTrunkBranch(b.name)) - Number(isTrunkBranch(a.name));
    if (trunkDiff !== 0) return trunkDiff;
    const mainDiff = (a.name === 'main' ? -1 : b.name === 'main' ? 1 : 0);
    if (mainDiff !== 0) return mainDiff;
    return b.ts - a.ts;
  });

  for (const h of orderedHeads) {
    let cur = commitMap.get(h.sha);
    let guard = 0;
    while (cur && !cur.owner && guard < 10000) {
      cur.owner = h.name;
      cur = cur.parents[0] ? commitMap.get(cur.parents[0]) : undefined;
      guard += 1;
    }
  }

  const primaryTrunk = heads.find((h) => h.name === 'main')?.name ?? heads.find((h) => h.name === 'master')?.name ?? 'main';
  const lineOfCommit = (c: InternalCommit): string => (c.owner ? lineOfBranch(c.owner) : 'other');

  const refsAt = new Map<string, Array<{ kind: 'head' | 'tag'; name: string }>>();
  const addRef = (sha: string, ref: { kind: 'head' | 'tag'; name: string }) => {
    const arr = refsAt.get(sha);
    if (arr) arr.push(ref);
    else refsAt.set(sha, [ref]);
  };
  for (const h of heads) addRef(h.sha, { kind: 'head', name: h.name });
  for (const t of tags) addRef(t.sha, { kind: 'tag', name: t.name });

  const wtAt = new Map<string, Array<{ path: string; sha: string; branch: string | null }>>();
  for (const w of data.worktrees ?? []) {
    if (!commitMap.has(w.sha)) continue;
    const arr = wtAt.get(w.sha);
    if (arr) arr.push(w);
    else wtAt.set(w.sha, [w]);
  }

  const isAnchor = (c: InternalCommit) =>
    (refsAt.get(c.sha) ?? []).some((r) => isTrunkBranch(r.name)) || wtAt.has(c.sha) || c.sha === data.main;
  const onTrunk = (c: InternalCommit) => Boolean(c.owner && isTrunkBranch(c.owner));
  const isKeyNode = (c: InternalCommit) =>
    refsAt.has(c.sha) ||
    ((c.parents.length > 1 || c.kids > 1) && (mode === 'all' || onTrunk(c))) ||
    wtAt.has(c.sha) ||
    c.sha === data.main;

  const matchesQuery = (c: InternalCommit) => {
    if (!q) return true;
    const refText = (refsAt.get(c.sha) ?? []).map((r) => r.name).join(' ');
    const wtText = (wtAt.get(c.sha) ?? []).map((w) => `${w.branch ?? ''} ${w.path}`).join(' ');
    return `${c.sha} ${c.author} ${c.subject} ${c.owner ?? ''} ${refText} ${wtText}`.toLowerCase().includes(q);
  };

  // Expanded plain commits behind clicked "+N" pills
  const expandedShas = new Set<string>();
  for (const key of expand) {
    const [fromSha, pIdxStr] = key.split('|');
    const pIdx = Number(pIdxStr);
    const parentSha = commitMap.get(fromSha)?.parents[pIdx];
    let cur = parentSha ? commitMap.get(parentSha) : undefined;
    let guard = 0;
    while (cur && !isKeyNode(cur) && guard < 2000) {
      expandedShas.add(cur.sha);
      cur = cur.parents[0] ? commitMap.get(cur.parents[0]) : undefined;
      guard += 1;
    }
  }

  // Fold older plain branch heads per line in overview mode
  const perLine = mode === 'all' ? 0 : (opts.perLine ?? 4);
  const hiddenPlainHeads = new Set<string>();
  const hiddenHeadCounts = new Map<string, number>();

  if (mode === 'overview' && perLine > 0) {
    const byLine = new Map<string, InternalCommit[]>();
    for (const c of commitMap.values()) {
      const isPlainHead = (refsAt.get(c.sha)?.length ?? 0) > 0 && c.parents.length < 2 && c.kids < 2 && !isAnchor(c);
      if (isPlainHead && (!since || c.ts >= since)) {
        const l = lineOfCommit(c);
        const arr = byLine.get(l) ?? [];
        arr.push(c);
        byLine.set(l, arr);
      }
    }
    for (const [l, cs] of byLine) {
      if (openLines.has(l)) continue;
      cs.sort((a, b) => b.ts - a.ts);
      for (const c of cs.slice(perLine)) hiddenPlainHeads.add(c.sha);
      if (cs.length > perLine) hiddenHeadCounts.set(l, cs.length - perLine);
    }
  }

  // Minimal mode: each line's top head, where it forks off trunk, trunk merges of visible lines, worktrees, main HEAD
  const minSet = new Set<string>();
  const minHeadCounts = new Map<string, number>();
  if (mode === 'minimal') {
    if (data.main && commitMap.has(data.main)) minSet.add(data.main);
    for (const wtSha of wtAt.keys()) minSet.add(wtSha);
    const byLine = new Map<string, Array<{ h: { name: string; ts: number }; c: InternalCommit }>>();
    for (const h of heads) {
      const c = commitMap.get(h.sha)!;
      const l = lineOfBranch(h.name);
      if (l === primaryTrunk || (since && c.ts < since) || openLines.has(l)) continue;
      const arr = byLine.get(l) ?? [];
      arr.push({ h, c });
      byLine.set(l, arr);
    }
    for (const [l, hs] of byLine) {
      hs.sort((a, b) => Number(isTrunkBranch(b.h.name)) - Number(isTrunkBranch(a.h.name)) || b.c.ts - a.c.ts);
      const top = hs[0].c;
      minSet.add(top.sha);
      if (hs.length > 1) minHeadCounts.set(l, hs.length - 1);
      // Walk down to fork point where line leaves its own history
      let cur: InternalCommit | undefined = top;
      let guard = 0;
      while (cur && guard < 2000 && lineOfCommit(cur) === l) {
        cur = cur.parents[0] ? commitMap.get(cur.parents[0]) : undefined;
        guard += 1;
      }
      if (cur) minSet.add(cur.sha);
    }
    for (const c of commitMap.values()) {
      if (c.parents.length > 1 && c.owner === primaryTrunk && (!since || c.ts >= since)) {
        for (const pid of c.parents.slice(1)) {
          const p = commitMap.get(pid);
          if (p) minSet.add(c.sha);
        }
      }
    }
  }

  const isVisible = (c: InternalCommit): boolean => {
    const l = lineOfCommit(c);
    const lineAllowed = filterLines.size === 0 || filterLines.has(l) || c.sha === data.main || l === primaryTrunk;

    if (mode === 'all') {
      return (!since || c.ts >= since || isAnchor(c)) && lineAllowed && matchesQuery(c);
    }
    if (mode === 'minimal' && !openLines.has(l)) {
      if (expandedShas.has(c.sha)) return lineAllowed && matchesQuery(c);
      return (minSet.has(c.sha) && lineAllowed && matchesQuery(c)) || (c.sha === data.main && !q);
    }
    if (expandedShas.has(c.sha)) return lineAllowed && matchesQuery(c);
    return !hiddenPlainHeads.has(c.sha) && isKeyNode(c) && (!since || c.ts >= since || isAnchor(c)) && lineAllowed && matchesQuery(c);
  };

  let visibleCommits = [...commitMap.values()].filter(isVisible).sort((a, b) => b.ts - a.ts);
  // Safety cap for "all" mode so DOM/SVG stays snappy
  if (mode === 'all' && visibleCommits.length > 260) {
    visibleCommits = visibleCommits.slice(0, 260);
  }
  const visibleSet = new Set(visibleCommits.map((c) => c.sha));

  const lineCount = new Map<string, number>();
  for (const c of visibleCommits) {
    const l = lineOfCommit(c);
    lineCount.set(l, (lineCount.get(l) ?? 0) + 1);
  }
  const orderedLines = [...lineCount.keys()]
    .sort((a, b) => {
      if (a === primaryTrunk) return -1;
      if (b === primaryTrunk) return 1;
      return (lineCount.get(b) ?? 0) - (lineCount.get(a) ?? 0);
    })
    .slice(0, maxGroups);

  const groupIndexOf = (line: string): number => {
    const idx = orderedLines.indexOf(line);
    return idx < 0 ? orderedLines.length : idx;
  };
  const hasOverflowGroup = visibleCommits.some((c) => groupIndexOf(lineOfCommit(c)) === orderedLines.length);
  const groupNames = hasOverflowGroup ? [...orderedLines, 'other'] : orderedLines;

  const nodes: GitGraphNode[] = visibleCommits.map((c, row) => ({
    sha: c.sha,
    row,
    group: groupIndexOf(lineOfCommit(c)),
    slot: 0,
    lane: 0,
    line: lineOfCommit(c),
    ts: c.ts,
    merge: c.parents.length > 1,
    subject: c.subject,
    author: c.author,
    refs: refsAt.get(c.sha) ?? [],
    worktrees: wtAt.get(c.sha) ?? [],
    isMain: c.sha === data.main,
  }));

  const nodeBySha = new Map<string, GitGraphNode>(nodes.map((n) => [n.sha, n]));

  // Build edges; intermediate hidden commits collapse into `skipped` ("+N")
  const edges: GitGraphEdge[] = [];
  for (const n of nodes) {
    const raw = commitMap.get(n.sha)!;
    raw.parents.forEach((pSha, pIdx) => {
      let cur = commitMap.get(pSha);
      let skipped = 0;
      while (cur && !visibleSet.has(cur.sha) && (!since || cur.ts >= since || mode === 'minimal') && cur.parents.length > 0 && skipped < 2000) {
        skipped += 1;
        cur = commitMap.get(cur.parents[0]);
      }
      edges.push({
        from: n.sha,
        to: cur && visibleSet.has(cur.sha) ? cur.sha : null,
        skipped,
        key: `${n.sha}|${pIdx}`,
      });
    });
  }

  // Allocate clean non-overlapping vertical lane slots inside each branch group (bottom-up)
  const busy: Array<Array<Array<[number, number]>>> = groupNames.map(() => []);
  const isSlotFree = (g: number, s: number, r0: number, r1: number): boolean =>
    !(busy[g][s] ?? []).some(([a, b]) => r0 <= b && a <= r1);

  const edgesByFrom = new Map<string, GitGraphEdge[]>();
  for (const e of edges) {
    const arr = edgesByFrom.get(e.from);
    if (arr) arr.push(e);
    else edgesByFrom.set(e.from, [e]);
  }

  const assignedSlot = new Set<string>();
  for (let idx = nodes.length - 1; idx >= 0; idx -= 1) {
    const n = nodes[idx];
    const parentNodes = (edgesByFrom.get(n.sha) ?? [])
      .map((e) => (e.to ? nodeBySha.get(e.to) : undefined))
      .filter((x): x is GitGraphNode => Boolean(x && assignedSlot.has(x.sha)));
    const sameGroupParent = parentNodes.find((p) => p.group === n.group) ?? parentNodes[0];
    const endRow = sameGroupParent ? Math.max(sameGroupParent.row, n.row + 1) : n.row + 1;

    let slot =
      sameGroupParent && sameGroupParent.group === n.group && isSlotFree(n.group, sameGroupParent.slot, n.row, endRow - 1)
        ? sameGroupParent.slot
        : -1;
    for (let s = 0; slot < 0 && s < MAX_SLOT; s += 1) {
      if (isSlotFree(n.group, s, n.row, endRow)) slot = s;
    }
    n.slot = slot < 0 ? MAX_SLOT - 1 : slot;
    assignedSlot.add(n.sha);
    if (!busy[n.group][n.slot]) busy[n.group][n.slot] = [];
    busy[n.group][n.slot].push([n.row, endRow]);
  }

  const widths = groupNames.map((_, g) =>
    nodes.reduce((m, n) => (n.group === g ? Math.max(m, n.slot + 1) : m), 1),
  );
  const groupBases: number[] = [];
  let acc = 0;
  for (let g = 0; g < groupNames.length; g += 1) {
    groupBases.push(acc);
    acc += widths[g] + 1;
  }
  for (const n of nodes) {
    n.lane = groupBases[n.group] + n.slot;
  }

  const groups: GitGraphGroup[] = groupNames.map((name, g) => ({
    name,
    fromLane: groupBases[g],
    width: widths[g],
    colorIndex: g,
  }));

  const allLineCounts = new Map<string, number>();
  for (const c of commitMap.values()) {
    const l = lineOfCommit(c);
    allLineCounts.set(l, (allLineCounts.get(l) ?? 0) + 1);
  }
  const allLines = [...allLineCounts.entries()].sort((a, b) => {
    if (a[0] === primaryTrunk) return -1;
    if (b[0] === primaryTrunk) return 1;
    return b[1] - a[1];
  });

  return {
    nodes,
    edges,
    nodeBySha,
    groups,
    totalLanes: Math.max(1, acc),
    hiddenHeads: mode === 'minimal' ? minHeadCounts : hiddenHeadCounts,
    allLines,
    totals: {
      commits: commitMap.size,
      branches: heads.length,
      tags: tags.length,
      worktrees: (data.worktrees ?? []).length,
    },
  };
}
