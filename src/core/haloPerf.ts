import type { IssueRecord, Language, PaneHealthRow, PlanItem, Step, Task } from '../types.js';

export type InnerNodeTone = 'white' | 'mint' | 'rose' | 'lavender' | 'silver';

export type InnerClusterKind = 'queued' | 'review' | 'blocked' | 'open_plan' | 'done' | 'issues';

export type InnerOrbitLayer = 'pickup' | 'active' | 'cluster';

export interface InnerBubbleItem {
  key: string;
  label: string;
  subTag: string;
  title: string;
  statusLabel: string;
  tone: InnerNodeTone;
  accentRgb?: string;
  targetAgent: string | null;
  priorityRank: number; // 0 = P0, 1 = P1, 2 = P2
  waiting: boolean;
  orbitLayer: InnerOrbitLayer;
  taskId?: number;
  milestoneId?: string | null;
  active: boolean;
  isCluster: boolean;
  clusterKind?: InnerClusterKind;
  clusterCount?: number;
}

export interface PartitionInnerBubblesInput {
  tasks: Task[];
  planItems: PlanItem[];
  issues: IssueRecord[];
  workers: PaneHealthRow[];
  lang: Language;
  agentColorMap: ReadonlyMap<string, string>;
  taskColorMap: ReadonlyMap<number, string>;
  roseRgb: string;
  activeSqueezingKeys?: ReadonlySet<string>;
  stepLabel: (step: Step) => string;
}

export interface PartitionInnerBubblesResult {
  items: InnerBubbleItem[];
  activeCount: number;
  clusterCount: number;
  totalSourceItems: number;
}

const NEUTRAL_RGB = '156, 166, 184';
export const UNCLAIMED_BUBBLE_RGB = '144, 150, 166';
const OWNER_TAG_RE = /\[([a-zA-Z0-9_\u4e00-\u9fa5-]+)\]|@([a-zA-Z0-9_\u4e00-\u9fa5-]+)/g;

export function fluorescentToneRgb(tone: InnerNodeTone): string {
  if (tone === 'mint') return '92, 255, 214';
  if (tone === 'rose') return '255, 112, 184';
  if (tone === 'lavender') return '162, 168, 255';
  if (tone === 'silver') return '118, 206, 255';
  return '225, 245, 255';
}

/**
 * Deterministic zero-allocation numeric hash returning [0, 1).
 * Replaces per-frame string template hashing in canvas loops to eliminate GC churn.
 */
export function fastIntHash01(a: number, b = 0, c = 0): number {
  let h = (a | 0) * 374761393 + (b | 0) * 668265263 + (c | 0) * 2147483647;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/**
 * Check whether a task qualifies for an individual bubble on the Halo stage.
 * All non-done tasks (working, dispatched, verify, queued, review, blocked) appear individually;
 * completed (`done`) tasks are rolled into the compact Done cluster.
 */
export function isIndividualBubbleTaskStep(step: Step): boolean {
  return step !== 'done';
}

const MAX_INDIVIDUAL_QUEUED_TASKS = 240;
const MAX_INDIVIDUAL_OPEN_PLANS = 48;

function formatClusterCount(count: number): string {
  if (count >= 10_000) return `${(count / 1000).toFixed(0)}K`;
  if (count >= 1_000) return `${(count / 1000).toFixed(1)}K`;
  return String(count);
}

/**
 * Partition tasks, plan items, and open issues into:
 * 1) Individual bubbles ONLY for working / verify / dispatched (claiming) items (plus active squeezers).
 * 2) Status-clustered count bubbles for all remaining items (queued, review, blocked, open plan, done, open issues).
 */
export function partitionInnerBubbles(input: PartitionInnerBubblesInput): PartitionInnerBubblesResult {
  const {
    tasks,
    planItems,
    issues,
    workers,
    lang,
    agentColorMap,
    taskColorMap,
    roseRgb,
    activeSqueezingKeys,
    stepLabel,
  } = input;

  const workerByLower = new Map<string, string>();
  for (let i = 0; i < workers.length; i += 1) {
    workerByLower.set(workers[i].name.toLowerCase(), workers[i].name);
  }
  for (const name of agentColorMap.keys()) {
    const low = name.toLowerCase();
    if (!workerByLower.has(low)) workerByLower.set(low, name);
  }

  const taskByPlanId = new Map<string, Task>();
  const linkedPlanIds = new Set<string>();
  for (let i = 0; i < tasks.length; i += 1) {
    const t = tasks[i];
    if (t.planItemId) {
      taskByPlanId.set(t.planItemId, t);
      linkedPlanIds.add(t.planItemId);
    }
  }

  const resolveOwner = (
    explicitOwner: string | null | undefined,
    title: string,
    linkedPlanId?: string | null,
  ): string | null => {
    if (explicitOwner) {
      const hit = workerByLower.get(explicitOwner.toLowerCase());
      if (hit) return hit;
    }
    if (linkedPlanId) {
      const linkedTask = taskByPlanId.get(linkedPlanId);
      if (linkedTask?.agent) {
        const hit = workerByLower.get(linkedTask.agent.toLowerCase());
        if (hit) return hit;
      }
    }
    OWNER_TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = OWNER_TAG_RE.exec(title)) !== null) {
      const candidate = (match[1] ?? match[2] ?? '').toLowerCase();
      const hit = workerByLower.get(candidate);
      if (hit) return hit;
    }
    return null;
  };

  const individualItems: InnerBubbleItem[] = [];

  type ClusterAcc = {
    count: number;
    samples: string[];
    urgentCount: number;
  };
  const clusters: Record<InnerClusterKind, ClusterAcc> = {
    queued: { count: 0, samples: [], urgentCount: 0 },
    review: { count: 0, samples: [], urgentCount: 0 },
    blocked: { count: 0, samples: [], urgentCount: 0 },
    open_plan: { count: 0, samples: [], urgentCount: 0 },
    done: { count: 0, samples: [], urgentCount: 0 },
    issues: { count: 0, samples: [], urgentCount: 0 },
  };

  const pushSample = (acc: ClusterAcc, text: string): void => {
    if (acc.samples.length < 3) acc.samples.push(text);
  };

  let totalSourceItems = 0;
  let queuedIndividualCount = 0;

  for (let i = 0; i < tasks.length; i += 1) {
    const t = tasks[i];
    totalSourceItems += 1;
    const key = `t-${t.id}`;
    const isSqueezing = Boolean(activeSqueezingKeys?.has(key));
    const isQueuedOverflow = t.step === 'queued' && !isSqueezing && queuedIndividualCount >= MAX_INDIVIDUAL_QUEUED_TASKS;
    const isIndividual = (isIndividualBubbleTaskStep(t.step) || isSqueezing) && !isQueuedOverflow;

    if (isIndividual) {
      if (t.step === 'queued') queuedIndividualCount += 1;
      const isPickup = t.step === 'queued' || t.step === 'dispatched';
      const tone: InnerNodeTone =
        t.step === 'working' || t.step === 'dispatched'
          ? 'mint'
          : t.step === 'verify' || t.step === 'blocked'
          ? 'rose'
          : t.step === 'queued'
          ? 'silver'
          : 'lavender';
      const targetAgent = resolveOwner(t.agent, t.title, t.planItemId);
      const priRank = t.priority === 'P0' ? 0 : t.priority === 'P1' ? 1 : 2;
      // D25: Claimed task bubbles use the responsible member's exact ring-card color;
      // unclaimed task bubbles use neutral gray so ownership is immediately visible at a glance.
      const accentRgb = targetAgent
        ? agentColorMap.get(targetAgent) ?? taskColorMap.get(t.id) ?? fluorescentToneRgb(tone)
        : t.step === 'blocked'
        ? roseRgb
        : UNCLAIMED_BUBBLE_RGB;
      const subTag =
        t.step === 'dispatched'
          ? lang === 'zh'
            ? '认领中'
            : 'CLAIM'
          : t.step === 'verify'
          ? lang === 'zh'
            ? '待验收'
            : 'VERIFY'
          : t.step === 'queued'
          ? targetAgent
            ? `@${targetAgent}`
            : lang === 'zh'
            ? '待领'
            : 'QUEUE'
          : targetAgent
          ? `@${targetAgent}`
          : t.priority;
      const ownerDisplay = targetAgent
        ? `${lang === 'zh' ? '负责人' : 'Owner'}: @${targetAgent}`
        : lang === 'zh'
        ? '负责人: 待分派'
        : 'Owner: Unclaimed';
      individualItems.push({
        key,
        label: `#${t.id}`,
        subTag,
        title: t.title,
        statusLabel: `${ownerDisplay} · ${stepLabel(t.step)}`,
        tone,
        accentRgb,
        targetAgent,
        priorityRank: priRank,
        waiting: isPickup || t.step === 'verify',
        orbitLayer: isPickup ? 'pickup' : 'active',
        taskId: t.id,
        milestoneId: t.milestoneId,
        active: !isPickup || t.step === 'dispatched',
        isCluster: false,
      });
    } else if (t.step === 'queued') {
      clusters.queued.count += 1;
      pushSample(clusters.queued, `#${t.id} ${t.title}`);
    } else if (t.step === 'blocked') {
      clusters.blocked.count += 1;
      clusters.blocked.urgentCount += 1;
      pushSample(clusters.blocked, `#${t.id} ${t.title}`);
    } else if (
      t.step === 'in_review' ||
      t.step === 'reviewed' ||
      t.step === 'delivered' ||
      t.step === 'accepted'
    ) {
      clusters.review.count += 1;
      pushSample(clusters.review, `#${t.id} ${t.title}`);
    } else {
      clusters.done.count += 1;
      pushSample(clusters.done, `#${t.id} ${t.title}`);
    }
  }

  let openPlanIndividualCount = 0;
  for (let i = 0; i < planItems.length; i += 1) {
    const p = planItems[i];
    if (linkedPlanIds.has(p.id)) continue;
    totalSourceItems += 1;
    const key = `p-${p.id}`;
    const isSqueezing = Boolean(activeSqueezingKeys?.has(key));
    if (p.status === 'done') {
      clusters.done.count += 1;
      pushSample(clusters.done, `${p.id} ${p.title}`);
    } else if (p.status === 'in_progress' || isSqueezing) {
      const targetAgent = resolveOwner(null, p.title, p.id);
      const priRank = p.priority === 'P0' ? 0 : p.priority === 'P1' ? 1 : 2;
      const accentRgb = (targetAgent && agentColorMap.get(targetAgent)) || fluorescentToneRgb('mint');
      individualItems.push({
        key,
        label: p.id.toUpperCase(),
        subTag: p.priority,
        title: p.title,
        statusLabel: `${p.status} · ${targetAgent ? `@${targetAgent}` : p.priority}`,
        tone: 'mint',
        accentRgb,
        targetAgent,
        priorityRank: priRank,
        waiting: true,
        orbitLayer: 'active',
        milestoneId: p.milestone,
        active: true,
        isCluster: false,
      });
    } else if (openPlanIndividualCount < MAX_INDIVIDUAL_OPEN_PLANS) {
      openPlanIndividualCount += 1;
      const targetAgent = resolveOwner(null, p.title, p.id);
      const priRank = p.priority === 'P0' ? 0 : p.priority === 'P1' ? 1 : 2;
      const accentRgb = (targetAgent && agentColorMap.get(targetAgent)) || fluorescentToneRgb('lavender');
      individualItems.push({
        key,
        label: p.externalId ? p.externalId.toUpperCase().slice(0, 8) : p.id.toUpperCase().slice(0, 8),
        subTag: lang === 'zh' ? '计划' : 'PLAN',
        title: p.title,
        statusLabel: `${lang === 'zh' ? '计划待做' : 'Planned'} · ${targetAgent ? `@${targetAgent}` : p.priority}`,
        tone: 'lavender',
        accentRgb,
        targetAgent,
        priorityRank: priRank,
        waiting: true,
        orbitLayer: 'pickup',
        milestoneId: p.milestone,
        active: false,
        isCluster: false,
      });
    } else {
      clusters.open_plan.count += 1;
      pushSample(clusters.open_plan, `${p.id} ${p.title}`);
    }
  }

  for (let i = 0; i < issues.length; i += 1) {
    const iss = issues[i];
    if (iss.closed) continue;
    totalSourceItems += 1;
    clusters.issues.count += 1;
    if (iss.severity === 'blocker' || iss.severity === 'high') {
      clusters.issues.urgentCount += 1;
    }
    pushSample(clusters.issues, `${iss.id} ${iss.title}`);
  }

  // Completed (`done`) items are intentionally omitted from the active task-pickup pool
  // (already summarized in KPI / footer counters) so only remaining work appears inside the ring.
  const clusterDefs: Array<{
    kind: InnerClusterKind;
    zhLabel: string;
    enLabel: string;
    tone: InnerNodeTone;
    accentRgb: string;
    priorityRank: number;
  }> = [
    { kind: 'blocked', zhLabel: '阻塞', enLabel: 'BLOCK', tone: 'rose', accentRgb: roseRgb, priorityRank: 0 },
    { kind: 'issues', zhLabel: '问题', enLabel: 'ISSUE', tone: 'rose', accentRgb: roseRgb, priorityRank: 0 },
    { kind: 'review', zhLabel: '评审', enLabel: 'REVIEW', tone: 'lavender', accentRgb: fluorescentToneRgb('lavender'), priorityRank: 1 },
    { kind: 'queued', zhLabel: '待办', enLabel: 'QUEUE', tone: 'silver', accentRgb: NEUTRAL_RGB, priorityRank: 1 },
    { kind: 'open_plan', zhLabel: '规划', enLabel: 'PLAN', tone: 'lavender', accentRgb: NEUTRAL_RGB, priorityRank: 2 },
  ];

  const clusterItems: InnerBubbleItem[] = [];
  for (const def of clusterDefs) {
    const acc = clusters[def.kind];
    if (acc.count <= 0) continue;
    const tag = lang === 'zh' ? def.zhLabel : def.enLabel;
    const samplePreview = acc.samples.slice(0, 2).join(' · ');
    const countText = lang === 'zh' ? `${acc.count} 项` : `${acc.count} items`;
    const urgentSuffix =
      def.kind === 'issues' && acc.urgentCount > 0
        ? lang === 'zh'
          ? ` · ${acc.urgentCount} 高优`
          : ` · ${acc.urgentCount} urgent`
        : '';
    clusterItems.push({
      key: `cluster-${def.kind}`,
      label: formatClusterCount(acc.count),
      subTag: tag,
      title: samplePreview || `${tag} (${acc.count})`,
      statusLabel: `${tag} · ${countText}${urgentSuffix}`,
      tone: def.tone,
      accentRgb: def.accentRgb,
      targetAgent: null,
      priorityRank: def.priorityRank,
      waiting: false,
      orbitLayer: 'cluster',
      active: false,
      isCluster: true,
      clusterKind: def.kind,
      clusterCount: acc.count,
    });
  }

  return {
    items: [...individualItems, ...clusterItems],
    activeCount: individualItems.length,
    clusterCount: clusterItems.length,
    totalSourceItems,
  };
}

/**
 * Reusable numeric spatial hash grid for O(n) broad-phase neighbor lookup.
 * Uses integer cell keys to avoid per-frame string allocations.
 */
export class SpatialGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly pool: number[][] = [];
  private readonly usedKeys: number[] = [];

  public clear(): void {
    for (let i = 0; i < this.usedKeys.length; i += 1) {
      const bucket = this.cells.get(this.usedKeys[i]);
      if (bucket) {
        bucket.length = 0;
        this.pool.push(bucket);
      }
    }
    this.cells.clear();
    this.usedKeys.length = 0;
  }

  public insert(index: number, cx: number, cy: number): void {
    const key = ((cx + 32768) & 0xffff) * 65536 + ((cy + 32768) & 0xffff);
    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = this.pool.pop() ?? [];
      this.cells.set(key, bucket);
      this.usedKeys.push(key);
    }
    bucket.push(index);
  }

  public getCell(cx: number, cy: number): number[] | undefined {
    const key = ((cx + 32768) & 0xffff) * 65536 + ((cy + 32768) & 0xffff);
    return this.cells.get(key);
  }
}

export interface GridCardBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  ay: number;
}

/**
 * Spatial-grid bucketed repulsion for floating card bubbles (replaces O(n^2) pairwise loop).
 */
export function applyCardRepulsionGrid(
  bodies: GridCardBody[],
  hDt: number,
  grid: SpatialGrid,
  padX = 22,
  padY = 16,
): number {
  const n = bodies.length;
  if (n <= 1) return 0;

  let maxW = 60;
  let maxH = 40;
  for (let i = 0; i < n; i += 1) {
    if (bodies[i].w > maxW) maxW = bodies[i].w;
    if (bodies[i].h > maxH) maxH = bodies[i].h;
  }
  const cellW = Math.max(1, maxW + padX + 4);
  const cellH = Math.max(1, maxH + padY + 4);

  grid.clear();
  for (let i = 0; i < n; i += 1) {
    const b = bodies[i];
    const gx = Math.floor((b.x + b.w * 0.5) / cellW);
    const gy = Math.floor((b.y + b.h * 0.5) / cellH);
    grid.insert(i, gx, gy);
  }

  let pairsChecked = 0;
  for (let i = 0; i < n; i += 1) {
    const a = bodies[i];
    const acx = a.x + a.w * 0.5;
    const acy = a.y + a.h * 0.5;
    const gx = Math.floor(acx / cellW);
    const gy = Math.floor(acy / cellH);

    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        const bucket = grid.getCell(gx + ox, gy + oy);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k += 1) {
          const j = bucket[k];
          if (j <= i) continue;
          pairsChecked += 1;
          const b = bodies[j];
          const bcx = b.x + b.w * 0.5;
          const bcy = b.y + b.h * 0.5;
          const minDX = (a.w + b.w) * 0.5 + padX;
          const minDY = (a.h + b.h) * 0.5 + padY;
          const dx = acx - bcx;
          const dy = acy - bcy;
          const ovX = minDX - Math.abs(dx);
          const ovY = minDY - Math.abs(dy);
          if (ovX > 0 && ovY > 0) {
            const sgnX = dx >= 0 ? 1 : -1;
            const sgnY = a.ay <= b.ay ? -1 : 1;
            const repX = sgnX * ovX * 9.0;
            const repY = sgnY * ovY * 14.0;
            a.vx += repX * hDt;
            b.vx -= repX * hDt;
            a.vy += repY * hDt;
            b.vy -= repY * hDt;
          }
        }
      }
    }
  }
  return pairsChecked;
}

export interface GridOrbEntry {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

/**
 * Spatial-grid bucketed collision separation for inner cavity orbs (replaces 6-pass O(n^2) loop).
 * Returns max single-orb displacement for sleep/settle detection.
 */
export function resolveOrbCollisionsGrid<T extends GridOrbEntry>(
  orbs: T[],
  grid: SpatialGrid,
  clampOrb: (orb: T) => void,
  passes = 3,
  gap = 6,
): { maxDisplacement: number; pairsChecked: number } {
  const n = orbs.length;
  if (n === 0) return { maxDisplacement: 0, pairsChecked: 0 };

  let maxR = 12;
  for (let i = 0; i < n; i += 1) {
    if (orbs[i].r > maxR) maxR = orbs[i].r;
  }
  const cellSize = Math.max(16, maxR * 2 + gap + 2);

  let maxDisplacement = 0;
  let pairsChecked = 0;

  for (let iter = 0; iter < passes; iter += 1) {
    grid.clear();
    for (let i = 0; i < n; i += 1) {
      const o = orbs[i];
      grid.insert(i, Math.floor(o.x / cellSize), Math.floor(o.y / cellSize));
    }

    let iterMaxDisp = 0;
    for (let i = 0; i < n; i += 1) {
      const a = orbs[i];
      const gx = Math.floor(a.x / cellSize);
      const gy = Math.floor(a.y / cellSize);

      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.getCell(gx + ox, gy + oy);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const j = bucket[k];
            if (j <= i) continue;
            pairsChecked += 1;
            const b = orbs[j];
            const minSep = a.r + b.r + gap;
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const dSq = dx * dx + dy * dy;
            if (dSq < minSep * minSep) {
              const d = Math.sqrt(dSq);
              const ux = d > 0.01 ? dx / d : 0;
              const uy = d > 0.01 ? dy / d : i % 2 === 0 ? 1 : -1;
              const halfOverlap = (minSep - d) * 0.5;
              a.x += ux * halfOverlap;
              a.y += uy * halfOverlap;
              b.x -= ux * halfOverlap;
              b.y -= uy * halfOverlap;
              if (halfOverlap > iterMaxDisp) iterMaxDisp = halfOverlap;
            }
          }
        }
      }
      clampOrb(a);
    }

    if (iterMaxDisp > maxDisplacement) maxDisplacement = iterMaxDisp;
    if (iterMaxDisp < 0.15) break;
  }

  return { maxDisplacement, pairsChecked };
}

/**
 * Tracks whether a physics system has settled so repulsion & integration can sleep until woken.
 */
export class PhysicsSleepTracker {
  private settled = false;
  private calmFrames = 0;

  constructor(
    private readonly speedThreshold = 0.6,
    private readonly displacementThreshold = 0.35,
    private readonly calmFramesRequired = 6,
  ) {}

  public isSettled(): boolean {
    return this.settled;
  }

  public wake(): void {
    this.settled = false;
    this.calmFrames = 0;
  }

  public observe(maxSpeed: number, maxDisplacement: number, forceAwake = false): boolean {
    if (forceAwake || maxSpeed > this.speedThreshold || maxDisplacement > this.displacementThreshold) {
      this.settled = false;
      this.calmFrames = 0;
      return false;
    }
    this.calmFrames += 1;
    if (this.calmFrames >= this.calmFramesRequired) {
      this.settled = true;
    }
    return this.settled;
  }
}

/**
 * Concurrency-capped FIFO queue for task claim/squeeze animations.
 * At most `maxConcurrent` animations play simultaneously; additional requests wait in FIFO order.
 */
export class ClaimAnimationQueue {
  private readonly active = new Set<string>();
  private readonly pending: string[] = [];
  private readonly pendingSet = new Set<string>();

  constructor(public readonly maxConcurrent = 3) {}

  public get activeCount(): number {
    return this.active.size;
  }

  public get pendingCount(): number {
    return this.pending.length;
  }

  public isActive(key: string): boolean {
    return this.active.has(key);
  }

  public isQueued(key: string): boolean {
    return this.pendingSet.has(key);
  }

  public getActiveKeys(): ReadonlySet<string> {
    return this.active;
  }

  /**
   * Request a claim animation for `key`.
   * Returns true if it can start immediately; false if queued or already active/queued.
   */
  public enqueue(key: string): boolean {
    if (this.active.has(key) || this.pendingSet.has(key)) {
      return false;
    }
    if (this.active.size < this.maxConcurrent) {
      this.active.add(key);
      return true;
    }
    this.pending.push(key);
    this.pendingSet.add(key);
    return false;
  }

  /**
   * Mark an active claim animation finished and promote queued items up to `maxConcurrent`.
   */
  public complete(key: string): string[] {
    this.active.delete(key);
    return this.promote();
  }

  /**
   * Drop stale keys no longer present in the dataset and promote queued items if slots opened.
   */
  public prune(validKeys: ReadonlySet<string>): string[] {
    for (const k of Array.from(this.active)) {
      if (!validKeys.has(k)) this.active.delete(k);
    }
    if (this.pending.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pending.length; i += 1) {
        const k = this.pending[i];
        if (validKeys.has(k)) {
          this.pending[writeIdx] = k;
          writeIdx += 1;
        } else {
          this.pendingSet.delete(k);
        }
      }
      this.pending.length = writeIdx;
    }
    return this.promote();
  }

  public clear(): void {
    this.active.clear();
    this.pending.length = 0;
    this.pendingSet.clear();
  }

  private promote(): string[] {
    const promoted: string[] = [];
    while (this.active.size < this.maxConcurrent && this.pending.length > 0) {
      const next = this.pending.shift()!;
      this.pendingSet.delete(next);
      this.active.add(next);
      promoted.push(next);
    }
    return promoted;
  }
}

export type FrameCadenceMode = 'off' | 'background' | 'idle' | 'active';

export interface FrameCadenceDecision {
  render: boolean;
  mode: FrameCadenceMode;
  dtSec: number;
}

/**
 * Controls frame-rate throttling when page is backgrounded or idle >= idleThresholdMs (10s),
 * with immediate wake-up on any new event or interaction, plus hard animation off switch.
 */
export class FrameCadenceController {
  private animationsEnabled = true;
  private hidden = false;
  private lastActivityMs: number;
  private lastRenderMs: number;

  constructor(
    nowMs = 0,
    public readonly idleThresholdMs = 10_000,
    public readonly idleIntervalMs = 166, // ~6 fps when idle >= 10s
    public readonly backgroundIntervalMs = 1_000, // <=1 fps if polled while hidden
  ) {
    this.lastActivityMs = nowMs;
    this.lastRenderMs = nowMs;
  }

  public setAnimationsEnabled(enabled: boolean, nowMs: number): void {
    this.animationsEnabled = enabled;
    if (enabled) {
      this.lastActivityMs = nowMs;
      this.lastRenderMs = nowMs;
    }
  }

  public isAnimationsEnabled(): boolean {
    return this.animationsEnabled;
  }

  public setHidden(hidden: boolean, nowMs: number): void {
    this.hidden = hidden;
    if (!hidden) {
      this.lastActivityMs = nowMs;
      this.lastRenderMs = nowMs;
    }
  }

  public isHidden(): boolean {
    return this.hidden;
  }

  /**
   * Immediately wake to full active cadence on new event, data change, or user interaction.
   */
  public markActivity(nowMs: number): void {
    this.lastActivityMs = nowMs;
  }

  public getMode(nowMs: number, hasActiveTransition = false): FrameCadenceMode {
    if (!this.animationsEnabled) return 'off';
    if (this.hidden) return 'background';
    if (!hasActiveTransition && nowMs - this.lastActivityMs >= this.idleThresholdMs) {
      return 'idle';
    }
    return 'active';
  }

  public evaluate(nowMs: number, hasActiveTransition = false): FrameCadenceDecision {
    const mode = this.getMode(nowMs, hasActiveTransition);
    if (mode === 'off') {
      return { render: false, mode, dtSec: 0 };
    }
    const elapsedMs = Math.max(0, nowMs - this.lastRenderMs);
    if (mode === 'background') {
      if (elapsedMs < this.backgroundIntervalMs) {
        return { render: false, mode, dtSec: 0 };
      }
      this.lastRenderMs = nowMs;
      return { render: true, mode, dtSec: Math.min(0.05, elapsedMs / 1000) };
    }
    if (mode === 'idle') {
      if (elapsedMs < this.idleIntervalMs) {
        return { render: false, mode, dtSec: 0 };
      }
      this.lastRenderMs = nowMs;
      return { render: true, mode, dtSec: Math.min(0.05, elapsedMs / 1000) };
    }
    this.lastRenderMs = nowMs;
    return { render: true, mode, dtSec: Math.min(0.05, elapsedMs / 1000) };
  }
}
