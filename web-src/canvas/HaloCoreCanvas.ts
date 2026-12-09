import type { Event, EventKind, IssueRecord, Language, PaneHealthRow, PlanItem, Task } from '../../src/types.js';
import {
  ClaimAnimationQueue,
  FrameCadenceController,
  PhysicsSleepTracker,
  SpatialGrid,
  applyCardRepulsionGrid,
  fastIntHash01,
  partitionInnerBubbles,
  resolveOrbCollisionsGrid,
  type FrameCadenceMode,
  type InnerBubbleItem,
} from '../../src/core/haloPerf.js';
import { formatShortSessionId } from '../../src/core/homeMetrics.js';
import {
  DEPUTY_RGB,
  ORCHESTRATOR_RGB,
  hashSeed,
  isDeputyAgent,
  isOrchestratorAgent,
  resolveAgentAccentRgb,
} from '../lib/agentColors.js';
import { uiAgentStatus, uiStep, uiT } from '../lib/i18n.js';
import { soundFx, type AudioTelemetry } from '../lib/soundFx.js';

export type HaloPreset = 'mono' | 'cyan' | 'amber' | 'violet' | 'crimson';
export type HaloGlow = 'low' | 'high' | 'overdrive';
export type DirectorShot = 'WIDE' | 'RING_HERO' | 'ORCH_CORE' | 'JET_CARDS';

export interface HaloVisualOptions {
  preset: HaloPreset;
  glow: HaloGlow;
  cameraDrift: boolean;
  dimmed: boolean;
  speed?: number;
  cinemaMode?: boolean;
  animationsEnabled?: boolean;
}

export interface HaloBeam {
  id: string;
  from: string;
  to: string;
  kind: EventKind;
  bornAt: number;
}

export interface HaloData {
  orchestratorName: string;
  agents: PaneHealthRow[];
  activeEdges: Array<{ from: string; to: string; kind: EventKind; taskId?: number | string | null; ts: number }>;
  progressRatio: number;
  selectedAgent: string | null;
  lang?: Language;
  tasks?: Task[];
  planItems?: PlanItem[];
  issues?: IssueRecord[];
  recentEvents?: Event[];
}

interface InnerNodeHit {
  key: string;
  x: number;
  y: number;
  r: number;
  label: string;
  subTag: string;
  title: string;
  statusLabel: string;
  tone: 'white' | 'mint' | 'rose' | 'lavender' | 'silver';
  accentRgb?: string;
  targetAgent: string | null;
  state: 'spawning' | 'pool' | 'absorbing';
  taskId?: number;
  milestoneId?: string | null;
  squeezing: boolean;
  isCluster?: boolean;
  clusterCount?: number;
}

interface ControllerHit {
  kind: 'orchestrator' | 'deputy';
  agentName: string;
  x: number;
  y: number;
  r?: number;
  w?: number;
  h?: number;
}

interface CommandPulse {
  t: number;
  accentRgb: string;
}

interface AbsorbedTaskInfo {
  label: string;
  title: string;
  subTag: string;
  statusLabel: string;
  at: number;
}

interface BandCardHit {
  key: string;
  rIn: number;
  rOut: number;
  aStart: number;
  aEnd: number;
  agentName?: string | null;
  taskId?: number;
  fullSessionId?: string | null;
}

interface FloatingCardHit {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  agentName: string | null;
  taskId?: number;
}

interface ActiveBeamSlot {
  key: string;
  agentName: string | null;
  taskId?: number;
  header: string;
  statusText: string;
  title: string;
  tipText: string;
  tone: 'mint' | 'rose' | 'lavender' | 'white';
  isWorking: boolean;
  isBlocked: boolean;
  scanlineCount: number;
  halfAngle: number;
  anchorAngle: number;
  curLenFrac: number;
  curAlpha: number;
  shardSpeed: number;
  impulse: number;
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  targetX: number;
  targetY: number;
  ax: number;
  ay: number;
  gutterX: number;
  accentRgb: string;
  archSign: number;
  dockProgress: number;
  dockFlash: number;
  cardOpacity: number;
  cardScale: number;
  isExiting?: boolean;
}

interface CardBubbleBody {
  key: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  targetX: number;
  targetY: number;
  minX: number;
  maxX: number;
  seed: number;
  phase: number;
  dockProgress: number;
  dockFlash: number;
  ejectT: number;
  ejectPulse: number;
  hasDocked: boolean;
  exiting: boolean;
  opacity: number;
  scale: number;
  ax: number;
  ay: number;
  gutterX: number;
  meta: Omit<
    ActiveBeamSlot,
    | 'cardX'
    | 'cardY'
    | 'cardW'
    | 'cardH'
    | 'targetX'
    | 'targetY'
    | 'dockProgress'
    | 'dockFlash'
    | 'cardOpacity'
    | 'cardScale'
  >;
}

interface RingSlotItem {
  key: string;
  taskId?: number;
  agentName: string | null;
  idLabel: string;
  fullSessionId?: string | null;
  badge: string;
  quietBadge?: string | null;
  title: string;
  meta: string;
  step: string;
  tone: 'mint' | 'rose' | 'lavender' | 'white' | 'silver';
  seed: number;
  seedInt: number;
  isActive: boolean;
  isWorking: boolean;
  isBlocked: boolean;
  header: string;
  statusText: string;
  tipText: string;
  priorityWeight: number;
  sinceSec: number | null;
  fallbackElapsedSec: number;
  evtCount: number;
  accentRgb: string;
}

interface RingCardSlot {
  slotId: number;
  item: RingSlotItem;
  angle: number;
  ax: number;
  ay: number;
  sx: number;
  sy: number;
  cycle: number;
  stableKey: string;
}

interface InnerNodeBody {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
  squeezeState: 'spawning' | 'pool' | 'squeezing';
  spawnT: number;
  squeezeT: number;
  squeezeAngle: number;
  targetAgent: string | null;
  absorbStartX: number;
  absorbStartY: number;
  cooldownT: number;
}

interface PresetPalette {
  coreWhite: string;
  primaryRgb: string;
  secondaryRgb: string;
  mintRgb: string;
  roseRgb: string;
  goldRgb: string;
}

const PRESET_PALETTES: Record<HaloPreset, PresetPalette> = {
  mono: {
    coreWhite: '255, 255, 255',
    primaryRgb: '240, 240, 245',
    secondaryRgb: '188, 178, 255',
    mintRgb: '147, 229, 198',
    roseRgb: '229, 146, 182',
    goldRgb: '232, 212, 122',
  },
  cyan: {
    coreWhite: '246, 254, 255',
    primaryRgb: '86, 204, 242',
    secondaryRgb: '140, 168, 255',
    mintRgb: '147, 229, 198',
    roseRgb: '244, 114, 182',
    goldRgb: '253, 224, 71',
  },
  amber: {
    coreWhite: '255, 250, 238',
    primaryRgb: '251, 191, 36',
    secondaryRgb: '251, 146, 160',
    mintRgb: '147, 229, 198',
    roseRgb: '244, 114, 182',
    goldRgb: '253, 224, 71',
  },
  violet: {
    coreWhite: '251, 246, 255',
    primaryRgb: '196, 148, 255',
    secondaryRgb: '125, 211, 252',
    mintRgb: '147, 229, 198',
    roseRgb: '244, 114, 182',
    goldRgb: '232, 212, 122',
  },
  crimson: {
    coreWhite: '255, 244, 246',
    primaryRgb: '251, 113, 133',
    secondaryRgb: '251, 146, 60',
    mintRgb: '147, 229, 198',
    roseRgb: '244, 63, 94',
    goldRgb: '253, 224, 71',
  },
};

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let end = text.length;
  while (end > 2 && ctx.measureText(`${text.slice(0, end)}…`).width > maxW) {
    end -= 1;
  }
  return `${text.slice(0, Math.max(1, end))}…`;
}

function toneRgb(tone: 'white' | 'mint' | 'rose' | 'lavender' | 'silver', palette: PresetPalette): string {
  if (tone === 'mint') return palette.mintRgb;
  if (tone === 'rose') return palette.roseRgb;
  if (tone === 'lavender') return palette.secondaryRgb;
  if (tone === 'silver') return '156, 156, 172';
  return palette.coreWhite;
}

function fluorescentRgb(tone: 'white' | 'mint' | 'rose' | 'lavender' | 'silver'): string {
  if (tone === 'mint') return '92, 255, 214';
  if (tone === 'rose') return '255, 112, 184';
  if (tone === 'lavender') return '162, 168, 255';
  if (tone === 'silver') return '118, 206, 255';
  return '225, 245, 255';
}

export class HaloCoreCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly bloomCanvas: HTMLCanvasElement | null;
  private readonly bloomCtx: CanvasRenderingContext2D | null;
  private readonly onSelect: (agentName: string | null) => void;
  private readonly onSelectTask?: (taskId: number) => void;

  private data: HaloData = {
    orchestratorName: 'lead',
    agents: [],
    activeEdges: [],
    progressRatio: 0,
    selectedAgent: null,
    tasks: [],
    planItems: [],
    recentEvents: [],
  };

  private opts: HaloVisualOptions = {
    preset: 'mono',
    glow: 'high',
    cameraDrift: true,
    dimmed: false,
    speed: 1,
    cinemaMode: false,
    animationsEnabled: true,
  };

  // Derived data caches (computed on setData/state transitions, NOT per frame)
  private cacheDirty = true;
  private cachedHierarchy: {
    orchestrator: PaneHealthRow | null;
    deputy: PaneHealthRow | null;
    workers: PaneHealthRow[];
  } = { orchestrator: null, deputy: null, workers: [] };
  private cachedRingItems: RingSlotItem[] = [];
  private cachedWorkingRatio = 0;
  private cachedInnerItems: InnerBubbleItem[] = [];
  private cachedInnerActiveCount = 0;
  private cachedInnerClusterCount = 0;
  private cachedInnerTotalSource = 0;
  private cachedHandoffEdges: Array<{ from: string; to: string; kind: EventKind }> = [];
  private visibleSlotByAgent = new Map<string, RingCardSlot>();
  private frameFocus: { hasFocus: boolean; focusedAgent: string | null; focusedTaskId: number | undefined } = {
    hasFocus: false,
    focusedAgent: null,
    focusedTaskId: undefined,
  };
  private hoveredNodeHit: InnerNodeHit | null = null;

  // Spatial-grid repulsion, physics sleep trackers, claim queue & idle cadence
  private readonly cardSpatialGrid = new SpatialGrid();
  private readonly orbSpatialGrid = new SpatialGrid();
  private readonly cardPhysicsSleep = new PhysicsSleepTracker(0.6, 0.35, 6);
  private readonly innerPhysicsSleep = new PhysicsSleepTracker(0.8, 0.25, 8);
  private readonly claimQueue = new ClaimAnimationQueue(3);
  private readonly cadence = new FrameCadenceController(performance.now(), 10_000, 166, 1_000);
  private lastCadenceMode: FrameCadenceMode = 'active';
  private staticRenderRafId: number | null = null;
  private lastRingScrollForPhysics = 0;
  private lastEventSignature = '';

  // Offscreen sprite caches to avoid per-frame rotated glyph rasterization & radial gradient churn
  private bandCardHeaderCache = new Map<string, { canvas: HTMLCanvasElement; w: number; h: number }>();
  private innerOrbSpriteCache = new Map<string, { canvas: HTMLCanvasElement; logicalSize: number }>();

  private activeSlots: ActiveBeamSlot[] = [];
  private totalActiveCandidateCount = 0;

  private innerNodeHits: InnerNodeHit[] = [];
  private bandCardHits: BandCardHit[] = [];
  private floatingCardHits: FloatingCardHit[] = [];

  private hoveredNodeKey: string | null = null;
  private hoveredBandKey: string | null = null;
  private hoveredFloatingKey: string | null = null;
  private hoveredController: 'orchestrator' | 'deputy' | null = null;

  // Dynamic event-driven kinetic state & underwater bubble physics
  private slotImpulses = new Map<string, number>();
  private beamLerpMap = new Map<string, { len: number; alpha: number; shardClock: number }>();
  private bubbleBodies = new Map<string, CardBubbleBody>();
  private agentColorMap = new Map<string, string>();
  private taskColorMap = new Map<number, string>();
  private innerNodeBodies = new Map<string, InnerNodeBody>();
  private innerWallPressures: Array<{ angle: number; strength: number; tone: InnerNodeHit['tone']; accentRgb?: string }> = [];
  private innerRipples: Array<{ angle: number; life: number; tone: InnerNodeHit['tone']; accentRgb?: string }> = [];
  private lastAutoSqueezeTime = 1.8;
  private ringCardSlots: RingCardSlot[] = [];
  private initialSpawnDone = false;
  private ringKineticBoost = 0;
  private rimFlash = 0;
  private prevTaskSignature = '';

  // Smooth cinematic camera drift & music-synced director state
  private camPanX = 0;
  private camPanY = 0;
  private camScale = 1;
  private directorShotIndex = 0;
  private directorShotElapsed = 0;
  private directorShotDuration = 5.2;
  private userCameraYieldTimer = 0;
  private camBeatZoom = 0;
  private lastAudio: AudioTelemetry = {
    live: false,
    energy: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    beatPulse: 0,
    swell: 0,
    bands: [0, 0, 0, 0, 0],
  };
  private lastCameraState: {
    panX: number;
    panY: number;
    scale: number;
    pivotX: number;
    pivotY: number;
    shot: DirectorShot | 'MANUAL';
  } = {
    panX: 0,
    panY: 0,
    scale: 1,
    pivotX: 640,
    pivotY: 310,
    shot: 'WIDE',
  };

  // Far-left Orchestrator semicircle & Deputy supervision/emitter zone state
  private orchestratorHit: ControllerHit | null = null;
  private deputyHit: ControllerHit | null = null;
  private commandPulses: CommandPulse[] = [];
  private lastCommandPulseTime = -2;
  private absorbedTaskByAgent = new Map<string, AbsorbedTaskInfo>();
  private lastEmitterPulse = 0;
  private lastLayoutControllerGeom = {
    orchR: 112,
    depX: 204,
    depY: 310,
    depW: 104,
    depH: 66,
    emitX: 256,
    emitY: 310,
  };

  private width = 1280;
  private height = 720;
  private backingHeight = 720;
  private dpr = 1;
  private bloomW = 540;
  private bloomH = 304;

  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastFrameMs = performance.now();

  private simTime = 0;
  private ringScrollOffset = 0;
  private ringScrollVelMul = 1;
  private manualScrollVel = 0;
  private lastScrollDetent = 0;
  private gearPhase = 0;
  private currentCy = 310;

  private draggingRing = false;
  private dragPointerId: number | null = null;
  private dragStartY = 0;
  private dragLastY = 0;
  private dragLastMs = 0;
  private dragMoved = false;
  private isHoveringRing = false;
  private lastLayoutGeom = {
    cx: -260,
    cy: 310,
    innerR: 700,
    outerR: 840,
    bandThick: 140,
    heroTop: 52,
    heroBottom: 560,
  };

  private pointerX = 0;
  private pointerY = 0;
  private pointerPxX = -9999;
  private pointerPxY = -9999;
  private pointerActive = false;
  private reducedMotion = false;
  private destroyed = false;

  // Precomputed deterministic inner filament field & floating micro-ring nodes (60fps zero per-frame hash)
  private readonly innerFilaments: Array<{
    nx: number;
    ny: number;
    ang: number;
    len: number;
    weight: number;
    bucket: 0 | 1 | 2 | 3;
    phase: number;
    speed: number;
  }> = [];
  private readonly innerMicroNodes: Array<{
    nx: number;
    ny: number;
    r: number;
    paired: boolean;
    label: string | null;
    phase: number;
    rose: boolean;
  }> = [];
  private readonly jetShards: Array<{
    s1: number;
    s2: number;
    s3: number;
    s4: number;
    tier: 0 | 1 | 2;
  }> = [];

  constructor(
    canvas: HTMLCanvasElement,
    onSelect: (agentName: string | null) => void,
    onSelectTask?: (taskId: number) => void,
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) {
      throw new Error('2D canvas context unavailable');
    }
    this.ctx = context;
    this.onSelect = onSelect;
    this.onSelectTask = onSelectTask;

    const halton = (idx: number, base: number): number => {
      let f = 1;
      let r = 0;
      let k = idx + 1;
      while (k > 0) {
        f /= base;
        r += f * (k % base);
        k = Math.floor(k / base);
      }
      return r;
    };

    const tagPrefixes = ['o', 'n', 'x', '00'];
    for (let i = 0; i < 180; i += 1) {
      const s1 = halton(i + 17, 2);
      const s2 = halton(i + 17, 3);
      const s3 = hashSeed(`ang-${i * 79 + 11}`);
      const s4 = hashSeed(`len-${i * 131 + 29}`);
      const s5 = hashSeed(`bkt-${i * 197 + 43}`);
      const bucket: 0 | 1 | 2 | 3 = s5 > 0.87 ? 3 : s5 > 0.65 ? 2 : s5 > 0.32 ? 1 : 0;
      const baseAng = s3 * Math.PI;
      this.innerFilaments.push({
        nx: s1,
        ny: s2,
        ang: baseAng,
        len: 115 + s4 * 255,
        weight: 0.4 + s5 * 0.6,
        bucket,
        phase: s3 * Math.PI * 2,
        speed: 0.14 + s4 * 0.24,
      });
    }
    for (let i = 0; i < 34; i += 1) {
      const s1 = halton(i + 9, 5);
      const s2 = halton(i + 9, 7);
      const s3 = hashSeed(`rad-${i * 103 + 7}`);
      const s4 = hashSeed(`tag-${i * 157 + 19}`);
      const hasLabel = s4 > 0.62;
      const prefix = tagPrefixes[i % tagPrefixes.length];
      const numStr = String(14 + ((i * 19) % 79)).padStart(2, '0');
      this.innerMicroNodes.push({
        nx: s1,
        ny: s2,
        r: 2.3 + s3 * 1.6,
        paired: s4 < 0.28,
        label: hasLabel ? `${prefix}${numStr}` : null,
        phase: s3 * Math.PI * 2,
        rose: i % 7 === 0,
      });
    }
    for (let i = 0; i < 220; i += 1) {
      const s1 = halton(i + 31, 2);
      const s2 = halton(i + 31, 3);
      const s3 = hashSeed(`jsh-w-${i * 89 + 17}`);
      const s4 = hashSeed(`jsh-t-${i * 173 + 53}`);
      const tier: 0 | 1 | 2 = s4 > 0.62 ? 0 : s4 > 0.28 ? 2 : 1;
      this.jetShards.push({ s1, s2, s3, s4, tier });
    }

    if (typeof document !== 'undefined') {
      this.bloomCanvas = document.createElement('canvas');
      this.bloomCtx = this.bloomCanvas.getContext('2d', { alpha: true });
    } else {
      this.bloomCanvas = null;
      this.bloomCtx = null;
    }

    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const now = performance.now();
    this.cadence.setAnimationsEnabled(!this.reducedMotion && this.opts.animationsEnabled !== false, now);
    this.cadence.setHidden(typeof document !== 'undefined' ? document.hidden : false, now);

    this.updateSize();
    this.currentCy = this.height * 0.345;
    this.bindEvents();
    (this.canvas as unknown as { __haloDebug?: () => unknown }).__haloDebug = () => this.getLayoutSnapshot();
    this.rebuildDerivedCache();
    this.renderFrame(now, 0);
    if (this.isAnimationLoopActive()) {
      this.startLoop();
    }
  }

  private isAnimationLoopActive(): boolean {
    return !this.destroyed && this.opts.animationsEnabled !== false && !(typeof document !== 'undefined' && document.hidden);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private requestStaticRender(): void {
    if (this.destroyed || this.rafId !== null || this.staticRenderRafId !== null) return;
    this.staticRenderRafId = requestAnimationFrame((now) => {
      this.staticRenderRafId = null;
      if (this.destroyed) return;
      this.renderFrame(now, 0);
    });
  }

  private wakeFromEvent(now = performance.now()): void {
    this.cadence.markActivity(now);
    this.cardPhysicsSleep.wake();
    this.innerPhysicsSleep.wake();
    if (this.opts.animationsEnabled === false) {
      this.requestStaticRender();
    } else if (this.isAnimationLoopActive() && this.rafId === null) {
      this.lastFrameMs = now;
      this.startLoop();
    }
  }

  public getLayoutSnapshot(): {
    ringScrollOffset: number;
    camera: {
      panX: number;
      panY: number;
      scale: number;
      driftEnabled: boolean;
      shot: DirectorShot | 'MANUAL';
      audioLive: boolean;
      audioEnergy: number;
      beatPulse: number;
    };
    ring: { cx: number; cy: number; innerR: number; outerR: number; bandThick: number };
    orchestrator: { name: string; x: number; y: number; r: number } | null;
    deputy: { name: string; x: number; y: number; w: number; h: number } | null;
    ringAgents: string[];
    ringAgentColors: Record<string, string>;
    cards: Array<{ key: string; x: number; y: number; w: number; h: number }>;
    tethers: Array<{
      key: string;
      ax: number;
      ay: number;
      gx: number;
      cardX: number;
      midY: number;
      pts: Array<{ x: number; y: number }>;
    }>;
    innerOrbs: Array<{
      key: string;
      x: number;
      y: number;
      r: number;
      squeezing: boolean;
      targetAgent: string | null;
      accentRgb?: string;
      state: 'spawning' | 'pool' | 'absorbing';
      isCluster?: boolean;
      clusterCount?: number;
    }>;
    perf: {
      animationsEnabled: boolean;
      cadenceMode: FrameCadenceMode;
      activeBubbles: number;
      clusterBubbles: number;
      totalSourceItems: number;
      claimActive: number;
      claimPending: number;
      cardPhysicsSettled: boolean;
      innerPhysicsSettled: boolean;
    };
  } {
    const ringAgentColors: Record<string, string> = {};
    for (const [k, v] of this.agentColorMap.entries()) {
      ringAgentColors[k] = v;
    }
    return {
      ringScrollOffset: Number(this.ringScrollOffset.toFixed(4)),
      camera: {
        panX: Number(this.lastCameraState.panX.toFixed(2)),
        panY: Number(this.lastCameraState.panY.toFixed(2)),
        scale: Number(this.lastCameraState.scale.toFixed(4)),
        driftEnabled: this.opts.cameraDrift,
        shot: this.lastCameraState.shot,
        audioLive: this.lastAudio.live,
        audioEnergy: Number(this.lastAudio.energy.toFixed(3)),
        beatPulse: Number(this.lastAudio.beatPulse.toFixed(3)),
      },
      ring: {
        cx: Number(this.lastLayoutGeom.cx.toFixed(1)),
        cy: Number(this.lastLayoutGeom.cy.toFixed(1)),
        innerR: Number(this.lastLayoutGeom.innerR.toFixed(1)),
        outerR: Number(this.lastLayoutGeom.outerR.toFixed(1)),
        bandThick: Number(this.lastLayoutGeom.bandThick.toFixed(1)),
      },
      orchestrator: this.orchestratorHit
        ? {
            name: this.orchestratorHit.agentName,
            x: 0,
            y: Number(this.orchestratorHit.y.toFixed(1)),
            r: Number((this.orchestratorHit.r ?? 0).toFixed(1)),
          }
        : null,
      deputy: this.deputyHit
        ? {
            name: this.deputyHit.agentName,
            x: Number(this.deputyHit.x.toFixed(1)),
            y: Number(this.deputyHit.y.toFixed(1)),
            w: Number((this.deputyHit.w ?? 0).toFixed(1)),
            h: Number((this.deputyHit.h ?? 0).toFixed(1)),
          }
        : null,
      ringAgents: Array.from(
        new Set(
          this.ringCardSlots
            .map((s) => s.item.agentName)
            .filter((n): n is string => Boolean(n)),
        ),
      ),
      ringAgentColors,
      cards: this.floatingCardHits.map((c) => ({
        key: c.key,
        x: Number(c.x.toFixed(1)),
        y: Number(c.y.toFixed(1)),
        w: Number(c.w.toFixed(1)),
        h: Number(c.h.toFixed(1)),
      })),
      tethers: this.activeSlots
        .filter((s) => !s.isExiting)
        .map((s) => {
          const pxOff = this.lastCameraState.panX * 0.2;
          const pyOff = this.lastCameraState.panY * 0.2;
          return {
            key: s.key,
            ax: Number(s.ax.toFixed(1)),
            ay: Number(s.ay.toFixed(1)),
            gx: Number((s.gutterX + pxOff * 0.35).toFixed(1)),
            cardX: Number((s.cardX + pxOff).toFixed(1)),
            midY: Number((s.cardY + pyOff + s.cardH * 0.5).toFixed(1)),
            pts: this.samplePlanarTether(s, this.simTime, pxOff, pyOff),
          };
        }),
      innerOrbs: this.innerNodeHits.map((n) => ({
        key: n.key,
        x: Number(n.x.toFixed(1)),
        y: Number(n.y.toFixed(1)),
        r: Number(n.r.toFixed(1)),
        squeezing: n.squeezing,
        targetAgent: n.targetAgent,
        accentRgb: n.accentRgb,
        state: n.state,
        isCluster: n.isCluster,
        clusterCount: n.clusterCount,
      })),
      perf: {
        animationsEnabled: this.opts.animationsEnabled !== false,
        cadenceMode: this.lastCadenceMode,
        activeBubbles: this.cachedInnerActiveCount,
        clusterBubbles: this.cachedInnerClusterCount,
        totalSourceItems: this.cachedInnerTotalSource,
        claimActive: this.claimQueue.activeCount,
        claimPending: this.claimQueue.pendingCount,
        cardPhysicsSettled: this.cardPhysicsSleep.isSettled(),
        innerPhysicsSettled: this.innerPhysicsSleep.isSettled(),
      },
    };
  }

  private applyCameraTransform(ctx: CanvasRenderingContext2D, parallax = 1): void {
    const { panX, panY, scale, pivotX, pivotY } = this.lastCameraState;
    const layerScale = 1 + (scale - 1) * parallax;
    const layerPanX = panX * parallax;
    const layerPanY = panY * parallax;
    if (Math.abs(layerScale - 1) < 1e-5 && Math.abs(layerPanX) < 1e-3 && Math.abs(layerPanY) < 1e-3) {
      return;
    }
    ctx.translate(pivotX + layerPanX, pivotY + layerPanY);
    ctx.scale(layerScale, layerScale);
    ctx.translate(-pivotX, -pivotY);
  }

  private screenToWorld(sx: number, sy: number, parallax = 1): { x: number; y: number } {
    const { panX, panY, scale, pivotX, pivotY } = this.lastCameraState;
    const layerScale = Math.max(0.25, 1 + (scale - 1) * parallax);
    const layerPanX = panX * parallax;
    const layerPanY = panY * parallax;
    return {
      x: (sx - (pivotX + layerPanX)) / layerScale + pivotX,
      y: (sy - (pivotY + layerPanY)) / layerScale + pivotY,
    };
  }

  private bindEvents(): void {
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateSize());
      this.resizeObserver.observe(this.canvas);
    }
    window.addEventListener('resize', this.handleWindowResize);
    document.addEventListener('visibilitychange', this.handleVisibility);
    this.canvas.addEventListener('mousemove', this.handleMouseMove);
    this.canvas.addEventListener('mouseleave', this.handleMouseLeave);
    this.canvas.addEventListener('click', this.handleClick);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
  }

  private readonly handleWindowResize = (): void => {
    this.updateSize();
  };

  private readonly handleVisibility = (): void => {
    const now = performance.now();
    this.cadence.setHidden(document.hidden, now);
    if (document.hidden) {
      this.lastCadenceMode = 'background';
      this.stopLoop();
      return;
    }
    this.lastFrameMs = now;
    this.cardPhysicsSleep.wake();
    this.innerPhysicsSleep.wake();
    if (this.isAnimationLoopActive() && this.rafId === null) {
      this.startLoop();
    } else if (this.opts.animationsEnabled === false) {
      this.requestStaticRender();
    }
  };

  private getBandCardMetrics(innerR: number, outerR: number): {
    rIn: number;
    rOut: number;
    radialW: number;
    midR: number;
    slotArcH: number;
    gapPx: number;
    slotSpan: number;
  } {
    const rimPad = 16;
    const rIn = innerR + rimPad;
    const rOut = outerR - rimPad;
    const radialW = Math.max(130, rOut - rIn);
    const midR = (rIn + rOut) * 0.5;
    const slotArcH = Math.max(92, Math.min(116, Math.round(radialW * 0.38)));
    const gapPx = 5;
    const slotSpan = (slotArcH + gapPx) / Math.max(120, midR);
    return { rIn, rOut, radialW, midR, slotArcH, gapPx, slotSpan };
  }

  private traceRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const cr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    ctx.beginPath();
    ctx.moveTo(x + cr, y);
    ctx.lineTo(x + w - cr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + cr);
    ctx.lineTo(x + w, y + h - cr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - cr, y + h);
    ctx.lineTo(x + cr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - cr);
    ctx.lineTo(x, y + cr);
    ctx.quadraticCurveTo(x, y, x + cr, y);
    ctx.closePath();
  }

  private traceRoundedSectorPath(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    rIn: number,
    rOut: number,
    aStartIn: number,
    aEndIn: number,
    aStartOut: number,
    aEndOut: number,
    cornerR = 5,
  ): void {
    const tlX = cx + Math.cos(aStartIn) * rIn;
    const tlY = cy + Math.sin(aStartIn) * rIn;
    const trX = cx + Math.cos(aStartOut) * rOut;
    const trY = cy + Math.sin(aStartOut) * rOut;
    const brX = cx + Math.cos(aEndOut) * rOut;
    const brY = cy + Math.sin(aEndOut) * rOut;
    const blX = cx + Math.cos(aEndIn) * rIn;
    const blY = cy + Math.sin(aEndIn) * rIn;

    const r = Math.max(
      1,
      Math.min(cornerR, (rOut - rIn) * 0.22, rIn * Math.max(0.01, aEndIn - aStartIn) * 0.22),
    );
    const dIn = r / Math.max(40, rIn);
    const dOut = r / Math.max(40, rOut);

    const tLen = Math.hypot(trX - tlX, trY - tlY) || 1;
    const ux1 = (trX - tlX) / tLen;
    const uy1 = (trY - tlY) / tLen;
    const bLen = Math.hypot(blX - brX, blY - brY) || 1;
    const ux2 = (blX - brX) / bLen;
    const uy2 = (blY - brY) / bLen;

    ctx.beginPath();
    ctx.moveTo(tlX + ux1 * r, tlY + uy1 * r);
    ctx.lineTo(trX - ux1 * r, trY - uy1 * r);
    ctx.quadraticCurveTo(
      trX,
      trY,
      cx + Math.cos(aStartOut + dOut) * rOut,
      cy + Math.sin(aStartOut + dOut) * rOut,
    );
    ctx.arc(cx, cy, rOut, aStartOut + dOut, aEndOut - dOut, false);
    ctx.quadraticCurveTo(brX, brY, brX + ux2 * r, brY + uy2 * r);
    ctx.lineTo(blX - ux2 * r, blY - uy2 * r);
    ctx.quadraticCurveTo(
      blX,
      blY,
      cx + Math.cos(aEndIn - dIn) * rIn,
      cy + Math.sin(aEndIn - dIn) * rIn,
    );
    ctx.arc(cx, cy, rIn, aEndIn - dIn, aStartIn + dIn, true);
    ctx.quadraticCurveTo(tlX, tlY, tlX + ux1 * r, tlY + uy1 * r);
    ctx.closePath();
  }

  private getTetherGeometry(
    slot: ActiveBeamSlot,
    simTime: number,
    pxOff = 0,
    pyOff = 0,
  ): {
    ax: number;
    ay: number;
    gx: number;
    entryY: number;
    cardX: number;
    midY: number;
    cp1x: number;
    cp1y: number;
    cp2x: number;
    cp2y: number;
    cpAx: number;
    cpAy: number;
    cpBx: number;
    cpBy: number;
  } {
    const bandTop = slot.cardY + pyOff + 7;
    const bandBot = slot.cardY + pyOff + slot.cardH - 7;
    const midY = slot.cardY + pyOff + slot.cardH * 0.5;
    const gx = slot.gutterX + pxOff * 0.35;
    const cardX = slot.cardX + pxOff;
    const span = Math.max(0, cardX - gx);
    const waveScale = Math.max(0.35, Math.min(1, span / 60));
    const waveOff =
      (slot.archSign * Math.min(18, slot.cardH * 0.26) +
        Math.sin(simTime * 1.1 + slot.anchorAngle * 5) * 4) *
      waveScale;
    const entryY = Math.max(bandTop, Math.min(bandBot, midY + waveOff));
    const dxGutter = Math.max(12, gx - slot.ax);
    const cp1x = slot.ax + dxGutter * 0.5;
    const cp1y = slot.ay;
    const cp2x = gx - dxGutter * 0.42;
    const cp2y = entryY;
    const cpAx = gx + span * 0.36;
    const cpAy = Math.max(bandTop, Math.min(bandBot, entryY + slot.archSign * 8 * waveScale));
    const cpBx = cardX - span * 0.36;
    const cpBy = Math.max(
      bandTop,
      Math.min(bandBot, midY - slot.archSign * Math.min(16, slot.cardH * 0.24) * waveScale),
    );
    return {
      ax: slot.ax,
      ay: slot.ay,
      gx,
      entryY,
      cardX,
      midY,
      cp1x,
      cp1y,
      cp2x,
      cp2y,
      cpAx,
      cpAy,
      cpBx,
      cpBy,
    };
  }

  private samplePlanarTether(
    slot: ActiveBeamSlot,
    simTime: number,
    pxOff = 0,
    pyOff = 0,
  ): Array<{ x: number; y: number }> {
    const g = this.getTetherGeometry(slot, simTime, pxOff, pyOff);
    const pts: Array<{ x: number; y: number }> = [];
    const evalCubic = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
      const mt = 1 - t;
      return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
    };
    const steps1 = 8;
    for (let i = 0; i <= steps1; i += 1) {
      const t = i / steps1;
      pts.push({
        x: Number(evalCubic(g.ax, g.cp1x, g.cp2x, g.gx, t).toFixed(1)),
        y: Number(evalCubic(g.ay, g.cp1y, g.cp2y, g.entryY, t).toFixed(1)),
      });
    }
    if (g.cardX > g.gx) {
      const steps2 = 12;
      for (let i = 1; i <= steps2; i += 1) {
        const t = i / steps2;
        pts.push({
          x: Number(evalCubic(g.gx, g.cpAx, g.cpBx, g.cardX, t).toFixed(1)),
          y: Number(evalCubic(g.entryY, g.cpAy, g.cpBy, g.midY, t).toFixed(1)),
        });
      }
    }
    return pts;
  }

  private hitTestBandCard(sx: number, sy: number): BandCardHit | null {
    const pt = this.screenToWorld(sx, sy, 1.0);
    const { cx, cy } = this.lastLayoutGeom;
    const r = Math.hypot(pt.x - cx, pt.y - cy);
    const a = Math.atan2(pt.y - cy, pt.x - cx);
    for (let i = this.bandCardHits.length - 1; i >= 0; i -= 1) {
      const c = this.bandCardHits[i];
      if (r >= c.rIn && r <= c.rOut && a >= c.aStart && a <= c.aEnd) {
        return c;
      }
    }
    return null;
  }

  private hitTestFloatingCard(sx: number, sy: number): FloatingCardHit | null {
    const pt = this.screenToWorld(sx, sy, 1.0);
    for (let i = this.floatingCardHits.length - 1; i >= 0; i -= 1) {
      const c = this.floatingCardHits[i];
      if (pt.x >= c.x && pt.x <= c.x + c.w && pt.y >= c.y && pt.y <= c.y + c.h) {
        return c;
      }
    }
    return null;
  }

  private hitTestInnerNode(sx: number, sy: number): InnerNodeHit | null {
    const pt = this.screenToWorld(sx, sy, 1.0);
    let best: InnerNodeHit | null = null;
    let bestDist = Infinity;
    for (let i = this.innerNodeHits.length - 1; i >= 0; i -= 1) {
      const n = this.innerNodeHits[i];
      const d = Math.hypot(pt.x - n.x, pt.y - n.y);
      const hitR = Math.max(9, n.r + 6);
      if (d <= hitR && d < bestDist) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  }

  private hitTestController(sx: number, sy: number): ControllerHit | null {
    const pt = this.screenToWorld(sx, sy, 1.0);
    if (this.deputyHit) {
      const d = this.deputyHit;
      const hw = (d.w ?? 104) * 0.5;
      const hh = (d.h ?? 66) * 0.5;
      if (pt.x >= d.x - hw && pt.x <= d.x + hw && pt.y >= d.y - hh && pt.y <= d.y + hh) {
        return d;
      }
    }
    if (this.orchestratorHit) {
      const o = this.orchestratorHit;
      const r = o.r ?? 108;
      if (pt.x >= -12 && pt.x <= r + 6 && Math.hypot(pt.x - o.x, pt.y - o.y) <= r + 6) {
        return o;
      }
    }
    return null;
  }

  private triggerOrchestratorCommand(accentRgb = ORCHESTRATOR_RGB): void {
    this.commandPulses.push({ t: 0, accentRgb });
    this.lastCommandPulseTime = this.simTime;
    this.rimFlash = Math.min(1.1, this.rimFlash + 0.25);
  }

  private triggerDeputyBurst(): void {
    this.wakeFromEvent();
    this.lastEmitterPulse = 1.0;
    this.triggerOrchestratorCommand(DEPUTY_RGB);
    // Find nearest individual pool orb and pull it into absorption
    let bestKey: string | null = null;
    let bestX = -Infinity;
    for (const h of this.innerNodeHits) {
      if (h.state === 'pool' && !h.isCluster && h.x > bestX) {
        bestX = h.x;
        bestKey = h.key;
      }
    }
    if (bestKey) {
      this.triggerOrbSqueeze(bestKey);
    }
  }

  private readonly handleWheel = (ev: WheelEvent): void => {
    if (this.opts.dimmed) return;
    const rect = this.canvas.getBoundingClientRect();
    const sy = ev.clientY - rect.top;
    const { heroTop, heroBottom } = this.lastLayoutGeom;
    if (sy < heroTop || sy > heroBottom) return;

    ev.preventDefault();
    soundFx.unlock();
    this.userCameraYieldTimer = 2.8;

    const modeMul = ev.deltaMode === 1 ? 18 : ev.deltaMode === 2 ? 220 : 1;
    const normDelta = ev.deltaY * modeMul;
    const dSlots = normDelta / 120;
    this.ringScrollOffset += dSlots * 0.42;
    this.gearPhase += dSlots * 0.025;
    this.manualScrollVel = Math.max(-14, Math.min(14, this.manualScrollVel + dSlots * 3.8));
    this.ringKineticBoost = Math.min(2.4, this.ringKineticBoost + Math.min(0.28, Math.abs(normDelta) * 0.002));
    this.wakeFromEvent();
  };

  private readonly handlePointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 || this.opts.dimmed) return;
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    const { heroTop, heroBottom } = this.lastLayoutGeom;
    if (sy < heroTop || sy > heroBottom) return;
    if (this.hitTestFloatingCard(sx, sy)) return;

    this.dragPointerId = ev.pointerId;
    this.draggingRing = true;
    this.dragStartY = sy;
    this.dragLastY = sy;
    this.dragLastMs = performance.now();
    this.dragMoved = false;
    this.userCameraYieldTimer = 2.8;
    soundFx.unlock();
    this.wakeFromEvent();
  };

  private readonly handlePointerMove = (ev: PointerEvent): void => {
    if (!this.draggingRing || ev.pointerId !== this.dragPointerId) return;
    const rect = this.canvas.getBoundingClientRect();
    const sy = ev.clientY - rect.top;
    const now = performance.now();
    const dy = sy - this.dragLastY;
    const dtSec = Math.max(0.004, (now - this.dragLastMs) / 1000);

    if (Math.abs(sy - this.dragStartY) > 5) {
      this.dragMoved = true;
    }
    const { slotArcH, gapPx } = this.getBandCardMetrics(this.lastLayoutGeom.innerR, this.lastLayoutGeom.outerR);
    const slotArcPx = slotArcH + gapPx;
    const dSlots = dy / Math.max(40, slotArcPx);
    this.ringScrollOffset += dSlots;
    this.gearPhase += dSlots * 0.045;
    this.manualScrollVel = Math.max(-14, Math.min(14, dSlots / dtSec));

    this.dragLastY = sy;
    this.dragLastMs = now;
    this.canvas.style.cursor = 'grabbing';
    this.wakeFromEvent(now);
  };

  private readonly handlePointerUp = (ev: PointerEvent): void => {
    if (ev.pointerId !== this.dragPointerId) return;
    this.draggingRing = false;
    this.dragPointerId = null;
    this.canvas.style.cursor = this.isHoveringRing ? 'grab' : 'crosshair';
  };

  private readonly handleMouseMove = (ev: MouseEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    this.pointerPxX = sx;
    this.pointerPxY = sy;
    this.pointerX = (sx / Math.max(1, rect.width)) * 2 - 1;
    this.pointerY = (sy / Math.max(1, rect.height)) * 2 - 1;
    this.pointerActive = true;

    const { cx, cy, innerR, outerR, heroTop, heroBottom } = this.lastLayoutGeom;
    const ringPt = this.screenToWorld(sx, sy, 1.0);
    const distFromCenter = Math.hypot(ringPt.x - cx, ringPt.y - cy);
    this.isHoveringRing = sy >= heroTop && sy <= heroBottom && distFromCenter >= innerR - 16 && distFromCenter <= outerR + 26;

    const prevKey = this.hoveredFloatingKey || this.hoveredBandKey || this.hoveredNodeKey || this.hoveredController;

    const fHit = this.hitTestFloatingCard(sx, sy);
    const bHit = fHit ? null : this.hitTestBandCard(sx, sy);
    const nHit = fHit || bHit ? null : this.hitTestInnerNode(sx, sy);
    const cHit = fHit || bHit || nHit ? null : this.hitTestController(sx, sy);

    this.hoveredFloatingKey = fHit?.key ?? null;
    this.hoveredBandKey = bHit?.key ?? null;
    this.hoveredNodeKey = nHit?.key ?? null;
    this.hoveredController = cHit?.kind ?? null;
    if (this.isHoveringRing || fHit || bHit || nHit || cHit) {
      this.userCameraYieldTimer = 2.8;
    }

    const nextKey = this.hoveredFloatingKey || this.hoveredBandKey || this.hoveredNodeKey || this.hoveredController;
    if (nextKey && nextKey !== prevKey) {
      const pitchScale = this.hoveredFloatingKey
        ? 1.0
        : this.hoveredBandKey
        ? 1.06
        : this.hoveredController
        ? 0.94
        : 1.12;
      soundFx.playHover(pitchScale);
    }

    if (this.draggingRing) {
      this.canvas.style.cursor = 'grabbing';
    } else if (fHit || bHit || nHit || cHit) {
      this.canvas.style.cursor = 'pointer';
    } else if (this.isHoveringRing) {
      this.canvas.style.cursor = 'grab';
    } else {
      this.canvas.style.cursor = 'crosshair';
    }
    const hoverTitle = bHit?.fullSessionId
      ? `${this.data.lang === 'zh' ? '会话 ID' : 'Session ID'}: ${bHit.fullSessionId}`
      : nHit && !nHit.isCluster
      ? `${nHit.statusLabel} · ${nHit.label} ${nHit.title}`
      : '';
    if (this.canvas.title !== hoverTitle) {
      this.canvas.title = hoverTitle;
    }
    this.wakeFromEvent();
  };

  private readonly handleMouseLeave = (): void => {
    this.pointerActive = false;
    this.pointerPxX = -9999;
    this.pointerPxY = -9999;
    this.isHoveringRing = false;
    this.hoveredFloatingKey = null;
    this.hoveredBandKey = null;
    this.hoveredNodeKey = null;
    this.hoveredController = null;
    this.canvas.style.cursor = 'crosshair';
    if (this.canvas.title) {
      this.canvas.title = '';
    }
    if (this.opts.animationsEnabled === false) {
      this.requestStaticRender();
    }
  };

  private readonly handleClick = (ev: MouseEvent): void => {
    this.wakeFromEvent();
    if (this.dragMoved) {
      this.dragMoved = false;
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;

    const fHit = this.hitTestFloatingCard(sx, sy);
    if (fHit) {
      soundFx.playClick();
      if (fHit.agentName) {
        this.onSelect(fHit.agentName);
      } else if (fHit.taskId !== undefined && this.onSelectTask) {
        this.onSelectTask(fHit.taskId);
      }
      return;
    }

    const bHit = this.hitTestBandCard(sx, sy);
    if (bHit) {
      soundFx.playClick();
      if (bHit.agentName) {
        this.onSelect(bHit.agentName);
      } else if (bHit.taskId !== undefined && this.onSelectTask) {
        this.onSelectTask(bHit.taskId);
      }
      return;
    }

    const nHit = this.hitTestInnerNode(sx, sy);
    if (nHit) {
      soundFx.playClick();
      if (!nHit.isCluster) {
        this.triggerOrbSqueeze(nHit.key);
      }
      if (nHit.taskId !== undefined && this.onSelectTask) {
        this.onSelectTask(nHit.taskId);
      }
      return;
    }

    const cHit = this.hitTestController(sx, sy);
    if (cHit) {
      soundFx.playClick();
      if (cHit.kind === 'orchestrator') {
        this.triggerOrchestratorCommand();
      } else {
        this.triggerDeputyBurst();
      }
      this.onSelect(cHit.agentName);
      return;
    }

    if (this.data.selectedAgent !== null) {
      this.onSelect(null);
    }
  };

  private startOrbSqueezeNow(key: string): boolean {
    const body = this.innerNodeBodies.get(key);
    if (!body || (body.squeezeState !== 'pool' && body.squeezeState !== 'spawning')) {
      return false;
    }
    const { cx, cy } = this.lastLayoutGeom;
    body.squeezeState = 'squeezing';
    body.squeezeT = 0;
    body.absorbStartX = body.x;
    body.absorbStartY = body.y;
    const targetSlot = body.targetAgent ? this.visibleSlotByAgent.get(body.targetAgent) : undefined;
    body.squeezeAngle = targetSlot
      ? targetSlot.angle
      : Math.max(-0.52, Math.min(0.52, Math.atan2(body.y - cy, body.x - cx)));
    this.innerPhysicsSleep.wake();
    return true;
  }

  private triggerOrbSqueeze(key: string): void {
    if (key.startsWith('cluster-')) return;
    if (this.opts.animationsEnabled === false) return;
    const body = this.innerNodeBodies.get(key);
    if (body && body.squeezeState === 'squeezing') return;
    const canStartImmediately = this.claimQueue.enqueue(key);
    if (canStartImmediately) {
      if (!this.startOrbSqueezeNow(key)) {
        // Orb body may not be spawned yet; keep it active so drawInnerCavity picks it up on next frame
        // or if not in cache, rebuild cache so activeSqueezingKeys includes it.
        this.cacheDirty = true;
      }
    }
    this.wakeFromEvent();
  }

  private syncBackingHeight(): void {
    const targetH = this.opts.cinemaMode ? this.height : Math.max(240, Math.round(this.height * 0.635) + 4);
    const desiredPx = Math.round(targetH * this.dpr);
    if (this.backingHeight === targetH && this.canvas.height === desiredPx) return;
    this.backingHeight = targetH;
    this.canvas.style.height = `${targetH}px`;
    this.canvas.height = desiredPx;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private updateSize(): void {
    this.width = Math.max(320, Math.round(window.innerWidth || this.canvas.clientWidth || 1280));
    this.height = Math.max(240, Math.round(window.innerHeight || 720));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.backingHeight = 0;
    this.syncBackingHeight();

    if (this.bloomCanvas) {
      this.bloomW = Math.max(160, Math.round(this.width * 0.22));
      this.bloomH = Math.max(100, Math.round(this.height * 0.22));
      this.bloomCanvas.width = this.bloomW;
      this.bloomCanvas.height = this.bloomH;
    }

    this.cardPhysicsSleep.wake();
    this.innerPhysicsSleep.wake();
    this.bandCardHeaderCache.clear();
    this.innerOrbSpriteCache.clear();
    if (this.opts.animationsEnabled === false) {
      this.renderFrame(performance.now(), 0);
    }
  }

  public setData(next: HaloData): void {
    const now = performance.now();
    const tasks = next.tasks ?? [];
    const sig = tasks.map((t) => `${t.id}:${t.step}:${t.agent ?? ''}`).join('|');
    const latestEvt = next.recentEvents?.at(-1);
    const evtSig = latestEvt ? `${latestEvt.n}:${latestEvt.ts}:${next.recentEvents?.length ?? 0}` : '';
    const hasChanges =
      (this.prevTaskSignature !== '' && sig !== this.prevTaskSignature) ||
      (this.lastEventSignature !== '' && evtSig !== this.lastEventSignature);

    if (this.prevTaskSignature && sig !== this.prevTaskSignature) {
      // Any task transition energizes the ring automatically so the team looks alive!
      this.ringKineticBoost = Math.min(2.4, this.ringKineticBoost + 1.05);
      this.rimFlash = Math.min(1.1, this.rimFlash + 0.55);
      const prevParts = new Map(
        this.prevTaskSignature.split('|').map((s) => {
          const [id, step] = s.split(':');
          return [id, step];
        }),
      );
      for (let i = 0; i < tasks.length; i += 1) {
        const t = tasks[i];
        if (prevParts.get(String(t.id)) !== t.step) {
          this.slotImpulses.set(`tk:${t.id}`, 1.0);
          if (t.agent) this.slotImpulses.set(`ag:${t.agent}`, 0.9);
          if (t.step === 'dispatched' || t.step === 'working') {
            this.triggerOrbSqueeze(`t-${t.id}`);
          }
        }
      }
    }
    this.prevTaskSignature = sig;
    this.lastEventSignature = evtSig;
    this.data = next;
    this.cacheDirty = true;
    this.rebuildDerivedCache();
    this.cardPhysicsSleep.wake();
    this.innerPhysicsSleep.wake();

    if (hasChanges) {
      this.wakeFromEvent(now);
    } else if (this.opts.animationsEnabled === false) {
      this.requestStaticRender();
    }
  }

  public setVisualOptions(next: Partial<HaloVisualOptions>): void {
    const now = performance.now();
    const prevPreset = this.opts.preset;
    const prevAnim = this.opts.animationsEnabled !== false;
    const prevCinema = Boolean(this.opts.cinemaMode);
    this.opts = { ...this.opts, ...next };
    const nextAnim = this.opts.animationsEnabled !== false;

    if (prevPreset !== this.opts.preset) {
      this.cacheDirty = true;
    }
    if (prevCinema !== Boolean(this.opts.cinemaMode)) {
      this.syncBackingHeight();
    }

    this.cadence.setAnimationsEnabled(nextAnim, now);
    if (!nextAnim) {
      this.lastCadenceMode = 'off';
      this.stopLoop();
      this.claimQueue.clear();
      this.camPanX = 0;
      this.camPanY = 0;
      this.camScale = 1;
      this.camBeatZoom = 0;
      this.requestStaticRender();
    } else if (!prevAnim && nextAnim) {
      this.lastFrameMs = now;
      this.wakeFromEvent(now);
    } else {
      this.cadence.markActivity(now);
    }
  }

  public pulseBeam(from: string, to: string, _kind: EventKind, taskId?: number | null): void {
    this.ringKineticBoost = Math.min(2.4, this.ringKineticBoost + 1.15);
    this.rimFlash = Math.min(1.1, this.rimFlash + 0.72);
    if (from) {
      this.slotImpulses.set(`ag:${from}`, 1.0);
    }
    if (to) {
      this.slotImpulses.set(`ag:${to}`, Math.max(this.slotImpulses.get(`ag:${to}`) ?? 0, 0.75));
    }
    if (taskId != null) {
      this.slotImpulses.set(`tk:${taskId}`, 1.0);
      this.triggerOrbSqueeze(`t-${taskId}`);
    }
    this.wakeFromEvent();
  }

  private hasActiveVisualTransition(): boolean {
    if (
      this.claimQueue.activeCount > 0 ||
      this.claimQueue.pendingCount > 0 ||
      this.draggingRing ||
      Math.abs(this.manualScrollVel) > 0.05 ||
      this.ringKineticBoost > 0.05 ||
      this.rimFlash > 0.05 ||
      this.commandPulses.length > 0 ||
      this.innerRipples.length > 0
    ) {
      return true;
    }
    for (const b of this.bubbleBodies.values()) {
      if (b.exiting || !b.hasDocked || b.ejectT < 1) return true;
    }
    return false;
  }

  private startLoop(): void {
    if (this.rafId !== null || this.destroyed) return;
    const step = (now: number): void => {
      if (this.destroyed || this.opts.animationsEnabled === false) {
        this.rafId = null;
        return;
      }
      const decision = this.cadence.evaluate(now, this.hasActiveVisualTransition());
      this.lastCadenceMode = decision.mode;
      if (decision.render) {
        this.lastFrameMs = now;
        this.renderFrame(now, decision.dtSec);
      }
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private updateKinematics(dt: number): { beat: number; surge: number; workingRatio: number; effDt: number } {
    const animOn = this.opts.animationsEnabled !== false;
    const baseSpeed = Math.max(0.25, Math.min(2.4, this.opts.speed ?? 1));
    const dimSpeed = this.opts.dimmed ? 0.3 : 1.0;
    const effDt = animOn ? dt * baseSpeed * dimSpeed : 0;

    // Precomputed Team Busy Ratio (cached on setData, zero per-frame filter)
    const workingRatio = this.cachedWorkingRatio;

    // Exponential decay of kinetic impulses (~2.6s tail for ring velocity, ~1.1s for rim flash)
    if (effDt > 0) {
      this.ringKineticBoost *= Math.exp(-effDt * 1.15);
      if (this.ringKineticBoost < 0.005) this.ringKineticBoost = 0;

      this.rimFlash *= Math.exp(-effDt * 2.2);
      if (this.rimFlash < 0.005) this.rimFlash = 0;

      for (const [k, v] of this.slotImpulses.entries()) {
        const nextV = v * Math.exp(-effDt * 1.1);
        if (nextV < 0.01) this.slotImpulses.delete(k);
        else this.slotImpulses.set(k, nextV);
      }
    }

    const audio = soundFx.sampleAudioTelemetry(this.simTime, dt);
    this.lastAudio = audio;
    this.userCameraYieldTimer = Math.max(0, this.userCameraYieldTimer - dt);

    // Visibly roll ring & floating cards at steady pace, surging smoothly on BGM beats & task activity!
    const baseRingVel = workingRatio > 0 ? 0.26 + workingRatio * 0.24 : 0.20;
    const musicRingSurge = audio.bass * 0.20 + audio.beatPulse * 0.38;
    const kineticVel = baseRingVel + musicRingSurge + this.ringKineticBoost * 0.55;

    const pauseAutoDrift =
      this.draggingRing || this.isHoveringRing || Boolean(this.hoveredBandKey || this.hoveredNodeKey);
    const targetMul = pauseAutoDrift ? 0 : 1;
    this.ringScrollVelMul += (targetMul - this.ringScrollVelMul) * Math.min(1, dt * 10);

    const surge = Math.min(1.4, workingRatio * 0.4 + audio.energy * 0.38 + this.ringKineticBoost * 0.65);
    this.simTime += effDt * (0.9 + workingRatio * 0.5 + audio.energy * 0.25 + this.ringKineticBoost * 0.65);

    const autoDelta = effDt * kineticVel * this.ringScrollVelMul;
    const manualDelta = dt * this.manualScrollVel;
    this.ringScrollOffset += autoDelta + manualDelta;
    this.gearPhase += (autoDelta + manualDelta) * 0.09 + effDt * this.ringKineticBoost * 0.14;

    if (dt > 0) {
      this.manualScrollVel *= Math.exp(-dt * 4.6);
      if (Math.abs(this.manualScrollVel) < 0.004) this.manualScrollVel = 0;
    }

    const detent = Math.floor(this.ringScrollOffset);
    if (detent !== this.lastScrollDetent) {
      if (Math.abs(this.manualScrollVel) > 0.2 || this.draggingRing) {
        soundFx.playScrollTick(Math.min(1, Math.abs(this.manualScrollVel) / 6));
      }
      this.lastScrollDetent = detent;
    }

    const targetCy = this.opts.cinemaMode ? this.height * 0.5 : Math.max(205, this.height * 0.345);
    const cyEase = dt === 0 ? 1 : Math.min(1, dt * 6);
    this.currentCy += (targetCy - this.currentCy) * cyEase;

    const SHOTS: readonly DirectorShot[] = ['WIDE', 'RING_HERO', 'ORCH_CORE', 'JET_CARDS'];
    if (this.opts.cameraDrift && !this.opts.dimmed && this.userCameraYieldTimer <= 0) {
      this.directorShotElapsed += effDt;
      if (
        this.directorShotElapsed >= this.directorShotDuration ||
        (this.directorShotElapsed >= 3.6 && audio.beatPulse > 0.52)
      ) {
        this.directorShotIndex = (this.directorShotIndex + 1) % SHOTS.length;
        this.directorShotElapsed = 0;
        this.directorShotDuration = 4.6 + (this.directorShotIndex % 2) * 1.1;
      }

      const shot = SHOTS[this.directorShotIndex];
      const p = Math.min(1, this.directorShotElapsed / Math.max(1, this.directorShotDuration));
      const sweep = Math.sin((p - 0.5) * Math.PI);

      let baseScale = 1.0;
      let basePanX = 0;
      let basePanY = 0;
      if (shot === 'WIDE') {
        baseScale = 0.94 + 0.08 * (0.5 + 0.5 * sweep);
        basePanX = sweep * this.width * 0.055;
        basePanY = Math.cos(this.simTime * 0.55) * this.height * 0.045;
      } else if (shot === 'RING_HERO') {
        baseScale = 1.34 + 0.09 * Math.sin(p * Math.PI);
        basePanX = -this.width * 0.03 + Math.sin(this.simTime * 0.7) * 26;
        basePanY = sweep * this.height * 0.12;
      } else if (shot === 'ORCH_CORE') {
        baseScale = 1.30 + 0.10 * Math.sin(p * Math.PI);
        basePanX = this.width * 0.16 + sweep * this.width * 0.04;
        basePanY = -sweep * this.height * 0.08;
      } else {
        baseScale = 1.26 + 0.10 * Math.sin(p * Math.PI);
        basePanX = -this.width * 0.17 - sweep * this.width * 0.035;
        basePanY = sweep * this.height * 0.10;
      }

      const targetBeatZoom = audio.swell * 0.075 + audio.bass * 0.055 + audio.beatPulse * 0.095;
      this.camBeatZoom += (targetBeatZoom - this.camBeatZoom) * Math.min(1, (dt || 0.016) * 8.5);
      const musicWaveX = Math.sin(this.simTime * 1.45) * (10 + audio.energy * 24);
      const musicWaveY = Math.cos(this.simTime * 1.15) * (8 + audio.bass * 22);

      const camEase = dt === 0 ? 1 : Math.min(1, dt * 2.4);
      this.camScale += (baseScale + this.camBeatZoom - this.camScale) * camEase;
      this.camPanX += (basePanX + musicWaveX - this.camPanX) * camEase;
      this.camPanY += (basePanY + musicWaveY - this.camPanY) * camEase;
    } else {
      const yieldEase = dt === 0 ? 1 : Math.min(1, dt * 5.2);
      this.camBeatZoom += (0 - this.camBeatZoom) * yieldEase;
      this.camScale += (1 - this.camScale) * yieldEase;
      this.camPanX += (0 - this.camPanX) * yieldEase;
      this.camPanY += (0 - this.camPanY) * yieldEase;
    }

    const beat = Math.min(
      1.35,
      0.16 +
        0.22 * workingRatio +
        audio.bass * 0.32 +
        audio.beatPulse * 0.36 +
        0.12 * Math.sin(this.simTime * 2.0) * (0.35 + workingRatio) +
        this.ringKineticBoost * 0.42,
    );
    return { beat, surge, workingRatio, effDt };
  }

  private rebuildDerivedCache(): void {
    const lang = this.data.lang ?? 'en';
    const tasks = this.data.tasks ?? [];
    const agents = this.data.agents ?? [];
    const recentEvents = this.data.recentEvents ?? [];
    const palette = PRESET_PALETTES[this.opts.preset] ?? PRESET_PALETTES.mono;

    // 1. Hierarchy & working ratio
    const orchName = this.data.orchestratorName || 'lead';
    let orchestrator: PaneHealthRow | null = null;
    let deputy: PaneHealthRow | null = null;
    const workers: PaneHealthRow[] = [];
    let workingCount = 0;
    for (let i = 0; i < agents.length; i += 1) {
      const ag = agents[i];
      if (ag.status === 'working') workingCount += 1;
      if (!orchestrator && isOrchestratorAgent(ag, orchName)) {
        orchestrator = ag;
      } else if (!deputy && isDeputyAgent(ag, orchName)) {
        deputy = ag;
      } else {
        workers.push(ag);
      }
    }
    const resolvedWorkers = workers.length > 0 ? workers : agents;
    this.cachedHierarchy = { orchestrator, deputy, workers: resolvedWorkers };
    this.cachedWorkingRatio = agents.length === 0 ? 0 : workingCount / agents.length;

    // 2. Index tasks by id and recentEvents by agent/task in a single O(T + E) pass
    const taskById = new Map<number, Task>();
    for (let i = 0; i < tasks.length; i += 1) {
      taskById.set(tasks[i].id, tasks[i]);
    }

    const evtCountByAgent = new Map<string, number>();
    const lastEvtByAgent = new Map<string, Event>();
    const evtCountByTask = new Map<number, number>();
    const lastEvtByTask = new Map<number, Event>();
    const latestOutgoing = new Map<string, { to: string; kind: EventKind; taskId?: number | string | null }>();
    const latestIncoming = new Map<string, { from: string; kind: EventKind; taskId?: number | string | null }>();

    for (const edge of this.data.activeEdges ?? []) {
      if (edge.from && edge.to && edge.from !== edge.to) {
        latestOutgoing.set(edge.from, { to: edge.to, kind: edge.kind, taskId: edge.taskId });
        latestIncoming.set(edge.to, { from: edge.from, kind: edge.kind, taskId: edge.taskId });
      }
    }
    for (let i = 0; i < recentEvents.length; i += 1) {
      const ev = recentEvents[i];
      if (ev.who) {
        evtCountByAgent.set(ev.who, (evtCountByAgent.get(ev.who) ?? 0) + 1);
        lastEvtByAgent.set(ev.who, ev);
      }
      if (ev.task != null) {
        evtCountByTask.set(ev.task, (evtCountByTask.get(ev.task) ?? 0) + 1);
        lastEvtByTask.set(ev.task, ev);
      }
      if (ev.who && ev.to && ev.who !== ev.to) {
        latestOutgoing.set(ev.who, { to: ev.to, kind: ev.kind, taskId: ev.task });
        latestIncoming.set(ev.to, { from: ev.who, kind: ev.kind, taskId: ev.task });
      }
    }

    // Precompute handoff candidate edges (newest first, deduplicated)
    const handoffSeen = new Set<string>();
    const handoffs: Array<{ from: string; to: string; kind: EventKind }> = [];
    for (let i = recentEvents.length - 1; i >= 0; i -= 1) {
      const ev = recentEvents[i];
      if (!ev.who || !ev.to || ev.who === ev.to) continue;
      const pk = `${ev.who}->${ev.to}`;
      if (handoffSeen.has(pk)) continue;
      handoffSeen.add(pk);
      handoffs.push({ from: ev.who, to: ev.to, kind: ev.kind });
    }
    for (const ed of this.data.activeEdges ?? []) {
      if (!ed.from || !ed.to || ed.from === ed.to) continue;
      const pk = `${ed.from}->${ed.to}`;
      if (handoffSeen.has(pk)) continue;
      handoffSeen.add(pk);
      handoffs.push({ from: ed.from, to: ed.to, kind: ed.kind });
    }
    this.cachedHandoffEdges = handoffs;

    // 3. Build ring items and color maps (outside render loop)
    const items: RingSlotItem[] = [];
    let activeCandidates = 0;
    this.agentColorMap.clear();
    this.taskColorMap.clear();
    this.agentColorMap.set(orchestrator?.name ?? orchName, ORCHESTRATOR_RGB);
    if (deputy) {
      this.agentColorMap.set(deputy.name, DEPUTY_RGB);
    }

    if (resolvedWorkers.length > 0) {
      for (let agIdx = 0; agIdx < resolvedWorkers.length; agIdx += 1) {
        const ag = resolvedWorkers[agIdx];
        const accentRgb = resolveAgentAccentRgb(agIdx, ag.name);
        this.agentColorMap.set(ag.name, accentRgb);
        const task = ag.currentTaskId != null ? taskById.get(ag.currentTaskId) : undefined;
        if (task?.id != null) {
          this.taskColorMap.set(task.id, accentRgb);
        }
        const abs = this.absorbedTaskByAgent.get(ag.name);
        const absMatchesTask = Boolean(abs && (!task || abs.label === `#${task.id}`));
        const useAbs = Boolean(abs && absMatchesTask && (ag.status !== 'working' || this.simTime - abs.at < 14));
        const outEdge = latestOutgoing.get(ag.name);
        const inEdge = latestIncoming.get(ag.name);

        const isBlocked = ag.status === 'blocked' || task?.step === 'blocked';
        const isMissing = !isBlocked && ag.status === 'unknown' && Boolean(ag.interrupted);
        const isQuietNoReport =
          !isBlocked &&
          !isMissing &&
          (ag.quietLevel === 'warn' || ag.quietLevel === 'bad') &&
          ag.quietMinutes != null &&
          ag.quietMinutes > 0;
        const quietBadge = isQuietNoReport
          ? lang === 'zh'
            ? `${Math.round(ag.quietMinutes!)}m 无回报`
            : `${Math.round(ag.quietMinutes!)}m quiet`
          : null;
        const isVerify = task?.step === 'verify';
        const isReview =
          task != null &&
          (task.step === 'in_review' ||
            task.step === 'reviewed' ||
            task.step === 'delivered' ||
            task.step === 'accepted');

        const tone: RingSlotItem['tone'] =
          isBlocked || isVerify
            ? 'rose'
            : ag.status === 'working' || useAbs
            ? 'mint'
            : isReview
            ? 'lavender'
            : 'silver';

        const badge = isBlocked
          ? lang === 'zh'
            ? '阻塞'
            : 'BLOCK'
          : isMissing
          ? lang === 'zh'
            ? '未知'
            : 'MISSING'
          : isVerify
          ? lang === 'zh'
            ? '验收'
            : 'VERIFY'
          : ag.status === 'working' || useAbs
          ? lang === 'zh'
            ? '运行中'
            : 'WORK'
          : isReview
          ? lang === 'zh'
            ? '评审'
            : 'REVIEW'
          : lang === 'zh'
          ? '待命'
          : 'IDLE';

        const agEvt = lastEvtByAgent.get(ag.name);
        const tkEvt = task ? lastEvtByTask.get(task.id) : undefined;
        const matchEvt =
          agEvt && tkEvt ? (agEvt.n >= tkEvt.n ? agEvt : tkEvt) : agEvt ?? tkEvt;
        const evtCount =
          (evtCountByAgent.get(ag.name) ?? 0) + (task ? evtCountByTask.get(task.id) ?? 0 : 0);

        const handoffMeta =
          useAbs && abs
            ? `${abs.label} · ${abs.title}`
            : outEdge
            ? `→ @${outEdge.to}${outEdge.taskId != null ? ` · #${outEdge.taskId}` : ''}`
            : inEdge
            ? `← @${inEdge.from}${inEdge.taskId != null ? ` · #${inEdge.taskId}` : ''}`
            : task
            ? `#${task.id} · ${task.title}`
            : ag.deliverable || uiAgentStatus(lang, ag.status);

        const isActive = ag.status === 'working' || ag.status === 'blocked' || task != null || useAbs;
        if (isActive) activeCandidates += 1;
        const step =
          task?.step ??
          (ag.status === 'working' || useAbs ? 'working' : ag.status === 'blocked' ? 'blocked' : 'queued');
        const hSeed = hashSeed(ag.name);

        const shortSid = formatShortSessionId(ag.paneId);

        items.push({
          key: `ag-${ag.name}`,
          taskId: task?.id ?? ag.currentTaskId ?? undefined,
          agentName: ag.name,
          idLabel: `${(ag.kind ?? 'agent').toUpperCase()} · ${ag.runtime.toUpperCase()}${shortSid ? ` · ${shortSid.short}` : ''}`,
          fullSessionId: shortSid?.full ?? null,
          badge,
          quietBadge,
          title: `@${ag.name} · ${ag.role}`,
          meta: handoffMeta,
          step,
          tone,
          seed: hSeed * 10 + 1.7,
          seedInt: Math.floor(hSeed * 1_000_000) + agIdx * 97 + 1,
          isActive,
          isWorking: ag.status === 'working' || useAbs,
          isBlocked: Boolean(isBlocked),
          header:
            useAbs && abs
              ? `${abs.label} · ${abs.subTag} · ${lang === 'zh' ? '执行中' : 'ACTIVE'}`
              : task
              ? `#${task.id} · ${task.priority} · ${uiStep(lang, task.step)}`
              : `PANEL · ${ag.runtime.toUpperCase()} · ${uiAgentStatus(lang, ag.status)}`,
          statusText: `@${ag.name}`,
          tipText:
            useAbs && abs
              ? `${lang === 'zh' ? '已吸收气泡' : 'Absorbed bubble'} · ${abs.title}`
              : matchEvt?.text ?? (outEdge ? `→ @${outEdge.to}` : ag.deliverable ?? ag.role),
          priorityWeight:
            task?.priority === 'P0' || (task?.history.length ?? 0) >= 4
              ? 0
              : task?.priority === 'P2'
              ? 2
              : ag.status === 'working' || useAbs
              ? 1
              : 2,
          sinceSec: task ? task.since : null,
          fallbackElapsedSec: Math.max(15, ((ag.quietMinutes ?? 0) + 1) * 45),
          evtCount,
          accentRgb,
        });
      }
    } else {
      // Fallback when no team roster is registered yet
      for (let tIdx = 0; tIdx < tasks.length; tIdx += 1) {
        const t = tasks[tIdx];
        const accentRgb = resolveAgentAccentRgb(tIdx, t.agent ?? t.title);
        this.taskColorMap.set(t.id, accentRgb);
        if (t.agent && !this.agentColorMap.has(t.agent)) {
          this.agentColorMap.set(t.agent, accentRgb);
        }
        const tone: RingSlotItem['tone'] =
          t.step === 'working' || t.step === 'dispatched'
            ? 'mint'
            : t.step === 'verify' || t.step === 'blocked'
            ? 'rose'
            : t.step === 'in_review' || t.step === 'reviewed' || t.step === 'delivered' || t.step === 'accepted'
            ? 'lavender'
            : t.step === 'done'
            ? 'white'
            : 'silver';
        const matchEvt = lastEvtByTask.get(t.id);
        const evtCount = evtCountByTask.get(t.id) ?? 0;
        const isActive = t.step !== 'done' && t.step !== 'queued';
        if (isActive) activeCandidates += 1;
        items.push({
          key: `tk-${t.id}`,
          taskId: t.id,
          agentName: t.agent ?? null,
          idLabel: `#${t.id} · ${t.priority}`,
          badge: uiStep(lang, t.step),
          title: t.title,
          meta: `${t.agent ? `@${t.agent}` : uiT(lang, 'unassigned')} · ${uiStep(lang, t.step)}`,
          step: t.step,
          tone,
          seed: t.id * 1.37,
          seedInt: t.id * 7919 + 13,
          isActive,
          isWorking: t.step === 'working',
          isBlocked: t.step === 'blocked',
          header: `#${t.id} · ${t.priority}`,
          statusText: uiStep(lang, t.step),
          tipText: matchEvt?.text ?? t.acceptanceCriteria ?? (t.milestoneId ?? 'PLAN'),
          priorityWeight: t.priority === 'P0' ? 0 : t.priority === 'P2' ? 2 : 1,
          sinceSec: t.since,
          fallbackElapsedSec: 60,
          evtCount,
          accentRgb,
        });
      }
    }

    this.cachedRingItems = items;
    this.totalActiveCandidateCount = activeCandidates;

    // 4. Partition inner cavity bubbles: individual bubbles ONLY for working/verify/dispatched,
    //    rest clustered by status with counts.
    const partitioned = partitionInnerBubbles({
      tasks,
      planItems: this.data.planItems ?? [],
      issues: this.data.issues ?? [],
      workers: resolvedWorkers,
      lang,
      agentColorMap: this.agentColorMap,
      taskColorMap: this.taskColorMap,
      roseRgb: palette.roseRgb,
      activeSqueezingKeys: this.claimQueue.getActiveKeys(),
      stepLabel: (step) => uiStep(lang, step),
    });
    this.cachedInnerItems = partitioned.items;
    this.cachedInnerActiveCount = partitioned.activeCount;
    this.cachedInnerClusterCount = partitioned.clusterCount;
    this.cachedInnerTotalSource = partitioned.totalSourceItems;

    // Prune stale innerNodeBodies & claim queue entries so Maps never leak across data changes
    const validKeys = new Set<string>();
    const validIndividualKeys = new Set<string>();
    for (let i = 0; i < partitioned.items.length; i += 1) {
      const it = partitioned.items[i];
      validKeys.add(it.key);
      if (!it.isCluster) validIndividualKeys.add(it.key);
    }
    for (const k of this.innerNodeBodies.keys()) {
      if (!validKeys.has(k)) {
        this.innerNodeBodies.delete(k);
      }
    }
    const promoted = this.claimQueue.prune(validIndividualKeys);
    for (let i = 0; i < promoted.length; i += 1) {
      this.startOrbSqueezeNow(promoted[i]);
    }

    this.bandCardHeaderCache.clear();
    this.innerOrbSpriteCache.clear();
    this.cacheDirty = false;
  }

  private getOrCreateInnerOrbSprite(
    h: InnerNodeHit,
    fRgb: string,
    palette: PresetPalette,
    isHovered: boolean,
  ): { canvas: HTMLCanvasElement; logicalSize: number } | null {
    if (typeof document === 'undefined') return null;
    const cacheKey = `${h.key}|${h.r}|${h.label}|${h.subTag}|${fRgb}|${isHovered ? 1 : 0}|${h.isCluster ? 1 : 0}|${this.opts.preset}|${this.dpr}`;
    const existing = this.innerOrbSpriteCache.get(cacheKey);
    if (existing) return existing;

    // Cap cache size to prevent unbounded memory growth (supports 200+ individual bubbles + hover states)
    if (this.innerOrbSpriteCache.size > 640) {
      this.innerOrbSpriteCache.clear();
    }

    const auraR = Math.ceil(h.r * (isHovered ? 2.45 : h.isCluster ? 1.9 : 2.15));
    const logicalSize = (auraR + 4) * 2;
    const half = logicalSize * 0.5;
    const off = document.createElement('canvas');
    off.width = Math.max(8, Math.ceil(logicalSize * this.dpr));
    off.height = Math.max(8, Math.ceil(logicalSize * this.dpr));
    const octx = off.getContext('2d');
    if (!octx) return null;

    octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    octx.translate(half, half);

    // 1. Wide multi-stop bioluminescent fluorescent bloom aura
    const auraGrad = octx.createRadialGradient(0, 0, h.r * 0.3, 0, 0, auraR);
    auraGrad.addColorStop(0, `rgba(${fRgb}, ${isHovered ? 0.52 : h.isCluster ? 0.28 : 0.38})`);
    auraGrad.addColorStop(0.45, `rgba(${fRgb}, ${isHovered ? 0.22 : h.isCluster ? 0.11 : 0.16})`);
    auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    octx.fillStyle = auraGrad;
    octx.beginPath();
    octx.arc(0, 0, auraR, 0, Math.PI * 2);
    octx.fill();

    // 2. Luminous translucent fluorescent glass sphere body
    const orbGrad = octx.createRadialGradient(-h.r * 0.28, -h.r * 0.28, h.r * 0.08, 0, 0, h.r);
    orbGrad.addColorStop(0, `rgba(${palette.coreWhite}, ${isHovered ? 0.5 : h.isCluster ? 0.28 : 0.34})`);
    orbGrad.addColorStop(0.48, `rgba(${fRgb}, ${isHovered ? 0.44 : h.isCluster ? 0.26 : 0.34})`);
    orbGrad.addColorStop(0.88, 'rgba(10, 14, 22, 0.9)');
    orbGrad.addColorStop(1, `rgba(${fRgb}, ${h.isCluster ? 0.72 : 0.82})`);

    octx.fillStyle = orbGrad;
    octx.beginPath();
    octx.arc(0, 0, h.r, 0, Math.PI * 2);
    octx.fill();

    // Crisp glowing glass rim
    octx.strokeStyle = isHovered ? `rgb(${palette.coreWhite})` : `rgba(${fRgb}, ${h.isCluster ? 0.85 : 0.95})`;
    octx.lineWidth = isHovered ? 1.6 : 1.25;
    octx.stroke();

    // Specular crescent highlight on top-left
    octx.strokeStyle = `rgba(${palette.coreWhite}, ${isHovered ? 0.92 : 0.65})`;
    octx.lineWidth = 1.2;
    octx.beginPath();
    octx.arc(0, 0, Math.max(3, h.r - 2.6), -Math.PI * 0.85, -Math.PI * 0.38);
    octx.stroke();

    // Crisp ID/count & micro priority/status label inside the glowing sphere
    if (h.r >= 11 || isHovered) {
      octx.textAlign = 'center';
      octx.textBaseline = 'middle';
      const showSub = h.r >= 17;
      const fontPx = h.isCluster ? '11px' : h.r >= 21 ? '10px' : h.r >= 16 ? '9px' : '8px';
      octx.font = `700 ${fontPx} "JetBrains Mono", monospace`;
      octx.fillStyle = '#ffffff';
      octx.fillText(h.label, 0, showSub ? -4.2 : 0);
      if (showSub) {
        octx.font = `600 ${h.isCluster ? '7.5px' : '7px'} "JetBrains Mono", monospace`;
        octx.fillStyle = `rgba(${fRgb}, 0.96)`;
        octx.fillText(h.subTag, 0, 6.8);
      }
    }

    const entry = { canvas: off, logicalSize };
    this.innerOrbSpriteCache.set(cacheKey, entry);
    return entry;
  }

  private getOrCreateBandHeaderSprite(
    item: RingSlotItem,
    contentW: number,
    contentH: number,
  ): { canvas: HTMLCanvasElement; w: number; h: number } | null {
    if (typeof document === 'undefined') return null;
    const cw = Math.max(40, Math.round(contentW));
    const ch = Math.max(46, Math.round(contentH));
    const cacheKey = `${item.key}|${item.badge}|${item.quietBadge ?? ''}|${item.title}|${item.meta}|${item.accentRgb}|${cw}x${ch}|${this.dpr}`;
    const existing = this.bandCardHeaderCache.get(cacheKey);
    if (existing) return existing;

    if (this.bandCardHeaderCache.size > 160) {
      this.bandCardHeaderCache.clear();
    }

    const padX = 5;
    const padY = 4;
    const w = cw + padX * 2;
    const h = ch + padY * 2;
    const off = document.createElement('canvas');
    off.width = Math.max(8, Math.ceil(w * this.dpr));
    off.height = Math.max(8, Math.ceil(h * this.dpr));
    const octx = off.getContext('2d');
    if (!octx) return null;

    octx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const rgb = item.accentRgb;
    const x0 = padX;
    const yTop = padY;

    // 4 crisp 3px L-bracket instrument corner fiducials
    octx.strokeStyle = `rgba(${rgb}, 0.55)`;
    octx.lineWidth = 0.85;
    octx.beginPath();
    octx.moveTo(x0 - 3, yTop + 2);
    octx.lineTo(x0 - 3, yTop - 1);
    octx.lineTo(x0, yTop - 1);
    octx.moveTo(x0 + cw, yTop - 1);
    octx.lineTo(x0 + cw + 3, yTop - 1);
    octx.lineTo(x0 + cw + 3, yTop + 2);
    octx.moveTo(x0 - 3, yTop + ch - 2);
    octx.lineTo(x0 - 3, yTop + ch + 1);
    octx.lineTo(x0, yTop + ch + 1);
    octx.moveTo(x0 + cw, yTop + ch + 1);
    octx.lineTo(x0 + cw + 3, yTop + ch + 1);
    octx.lineTo(x0 + cw + 3, yTop + ch - 2);
    octx.stroke();

    octx.font = '600 8px "JetBrains Mono", monospace';
    octx.textBaseline = 'top';
    octx.textAlign = 'left';
    const badgeW = octx.measureText(item.badge).width + 8;
    let quietPillW = 0;
    if (item.quietBadge) {
      quietPillW = octx.measureText(item.quietBadge).width + 12;
    }
    octx.fillStyle = 'rgba(156, 156, 172, 0.92)';
    octx.fillText(fitText(octx, item.idLabel, Math.max(30, cw - badgeW - quietPillW)), x0, yTop);

    if (item.quietBadge) {
      const qRight = x0 + cw - badgeW + 2;
      const qBoxW = quietPillW - 4;
      const qBoxX = qRight - qBoxW;
      octx.fillStyle = 'rgba(251, 191, 36, 0.14)';
      octx.strokeStyle = 'rgba(251, 191, 36, 0.52)';
      octx.lineWidth = 0.8;
      octx.beginPath();
      octx.roundRect(qBoxX, yTop - 1.5, qBoxW, 11.5, 3);
      octx.fill();
      octx.stroke();
      octx.textAlign = 'center';
      octx.fillStyle = '#fbbf24';
      octx.fillText(item.quietBadge, qBoxX + qBoxW * 0.5, yTop);
    }

    octx.textAlign = 'right';
    octx.fillStyle = item.isBlocked
      ? 'rgb(248, 113, 113)'
      : item.isWorking
      ? 'rgb(74, 222, 128)'
      : `rgb(${rgb})`;
    octx.fillText(item.badge, x0 + cw, yTop);

    octx.textAlign = 'left';
    octx.font = '600 10.5px "JetBrains Mono", "Inter", sans-serif';
    octx.fillStyle = '#f4f4f6';
    octx.fillText(fitText(octx, item.title, cw), x0, yTop + 14);

    octx.font = '500 8.5px "JetBrains Mono", "Inter", sans-serif';
    octx.fillStyle = `rgba(${rgb}, 0.88)`;
    octx.fillText(fitText(octx, item.meta, cw), x0, yTop + 29);

    const entry = { canvas: off, w, h };
    this.bandCardHeaderCache.set(cacheKey, entry);
    return entry;
  }

  private computeRingAndActiveSlots(
    cx: number,
    cy: number,
    innerR: number,
    outerR: number,
    _bandThick: number,
    w: number,
    heroTop: number,
    heroBottom: number,
    dt: number,
  ): void {
    if (this.cacheDirty) {
      this.rebuildDerivedCache();
    }
    const items = this.cachedRingItems;
    const { midR, slotSpan } = this.getBandCardMetrics(innerR, outerR);
    const nowSec = Date.now() / 1000;

    const startA = -0.78;
    const endA = 0.78;
    const baseIdx = Math.floor(this.ringScrollOffset);
    const scrollFrac = this.ringScrollOffset - baseIdx;
    const totalSlots = Math.ceil((endA - startA) / slotSpan) + 3;

    const ringSlots: RingCardSlot[] = [];
    this.visibleSlotByAgent.clear();
    const activeRingSlots: RingCardSlot[] = [];

    if (items.length > 0) {
      for (let s = -3; s <= totalSlots; s += 1) {
        const a = startA + (s + scrollFrac) * slotSpan;
        if (a < startA - 0.14 || a > endA + 0.14) continue;
        const slotId = s - baseIdx;
        const itemIdx = ((slotId % items.length) + items.length) % items.length;
        const cycle = Math.floor(slotId / items.length);
        const item = items[itemIdx];
        const stableKey = `${item.key}@${cycle}`;
        const slot: RingCardSlot = {
          slotId,
          item,
          angle: a,
          ax: cx + Math.cos(a) * (outerR + 9.5),
          ay: cy + Math.sin(a) * (outerR + 9.5),
          sx: cx + Math.cos(a) * midR,
          sy: cy + Math.sin(a) * midR,
          cycle,
          stableKey,
        };
        ringSlots.push(slot);
        if (item.agentName && Math.abs(a) <= 0.56) {
          const existing = this.visibleSlotByAgent.get(item.agentName);
          if (!existing || Math.abs(a) < Math.abs(existing.angle)) {
            this.visibleSlotByAgent.set(item.agentName, slot);
          }
        }
        if ((item.isActive || items.length <= 4) && slot.ay >= heroTop - 42 && slot.ay <= heroBottom + 42) {
          activeRingSlots.push(slot);
        }
      }
    }
    this.ringCardSlots = ringSlots;

    const ringRightX = cx + outerR + 9.5;
    const rightSpace = Math.max(240, w - ringRightX - 18);
    const activeCount = activeRingSlots.length;
    const cardW =
      activeCount <= 3
        ? Math.min(360, Math.max(250, Math.round(rightSpace * 0.48)))
        : activeCount === 4
        ? Math.min(325, Math.max(230, Math.round(rightSpace * 0.44)))
        : Math.min(295, Math.max(210, Math.round(rightSpace * 0.4)));
    const cardH = activeCount <= 3 ? 74 : activeCount === 4 ? 66 : 58;
    const gutterX = Math.round(ringRightX + 32);
    const minCardX = gutterX + 12;

    const activeKeys = new Set<string>();
    const activeBodies: CardBubbleBody[] = [];

    for (let i = 0; i < activeRingSlots.length; i += 1) {
      const rs = activeRingSlots[i];
      const item = rs.item;
      const bodyKey = `fc-${rs.stableKey}`;
      activeKeys.add(bodyKey);

      const prevGap = i > 0 ? Math.abs(rs.angle - activeRingSlots[i - 1].angle) : 0.24;
      const nextGap = i < activeRingSlots.length - 1 ? Math.abs(activeRingSlots[i + 1].angle - rs.angle) : 0.24;
      const slotAngularGap = Math.min(prevGap, nextGap);
      const baseHalfAngle = item.priorityWeight === 0 ? 0.044 : item.priorityWeight === 1 ? 0.028 : 0.015;
      const halfAngle = Math.min(baseHalfAngle, Math.max(0.011, slotAngularGap * 0.38));
      const scanlineCount = item.priorityWeight === 0 ? 32 : item.priorityWeight === 1 ? 18 : 9;

      const agImpulse = item.agentName ? this.slotImpulses.get(`ag:${item.agentName}`) ?? 0 : 0;
      const tkImpulse = item.taskId != null ? this.slotImpulses.get(`tk:${item.taskId}`) ?? 0 : 0;
      const impulse = Math.min(1.2, Math.max(agImpulse, tkImpulse));

      const elapsedSec = item.sinceSec != null ? Math.max(5, nowSec - item.sinceSec) : item.fallbackElapsedSec;
      const targetLen =
        item.step === 'done'
          ? 0.04
          : Math.min(
              0.46,
              Math.max(0.14, 0.15 + 0.11 * Math.log10(1 + elapsedSec / 12) + Math.min(0.08, item.evtCount * 0.014)),
            ) +
            impulse * 0.13;
      const targetAlpha = item.isWorking ? 0.94 : 0.66;
      const shardSpeed = item.isWorking ? 1.35 + impulse * 0.85 : item.isBlocked ? 0.95 : 0.42;

      const prevBeam = this.beamLerpMap.get(bodyKey) ?? {
        len: targetLen * 0.82,
        alpha: targetAlpha,
        shardClock: fastIntHash01(item.seedInt, rs.cycle, 11) * 10,
      };
      const lerpFactor = dt === 0 ? 1 : Math.min(1, dt * 3.8);
      const curLenFrac = prevBeam.len + (targetLen - prevBeam.len) * lerpFactor;
      const curAlpha = prevBeam.alpha + (targetAlpha - prevBeam.alpha) * lerpFactor;
      const baseSpeed = Math.max(0.25, Math.min(2.4, this.opts.speed ?? 1));
      const nextClock = prevBeam.shardClock + dt * baseSpeed * shardSpeed * (this.opts.dimmed ? 0.3 : 1);
      this.beamLerpMap.set(bodyKey, { len: curLenFrac, alpha: curAlpha, shardClock: nextClock });

      const lane = ((rs.slotId % 3) + 3) % 3;
      const minX = Math.max(rs.ax + 40, minCardX);
      const maxX = Math.max(minX + 10, w - cardW - 16);
      const availSpan = Math.max(0, maxX - minX);
      const laneFrac = lane === 0 ? 0.0 : lane === 1 ? 0.48 : 0.94;
      const targetX = Math.round(minX + availSpan * laneFrac);
      const targetY = rs.ay - cardH * 0.5;
      const slotGutterX = Math.max(rs.ax + 28, gutterX);

      let body = this.bubbleBodies.get(bodyKey);
      if (!body) {
        const seed = fastIntHash01(item.seedInt, rs.cycle, 23);
        const popFromRing = this.initialSpawnDone && this.opts.animationsEnabled !== false;
        this.cardPhysicsSleep.wake();
        body = {
          key: bodyKey,
          x: popFromRing ? slotGutterX + 6 : targetX,
          y: targetY + (popFromRing ? (seed - 0.5) * 14 : 0),
          vx: popFromRing ? 380 + seed * 80 : 0,
          vy: (seed - 0.5) * 20,
          w: cardW,
          h: cardH,
          targetX,
          targetY,
          minX,
          maxX,
          seed,
          phase: seed * Math.PI * 2,
          dockProgress: popFromRing ? 0 : 1,
          dockFlash: popFromRing ? 1.0 : 0,
          ejectT: popFromRing ? 0 : 1,
          ejectPulse: popFromRing ? 1.0 : 0,
          hasDocked: !popFromRing,
          exiting: false,
          opacity: popFromRing ? 0.28 : 1.0,
          scale: popFromRing ? 0.36 : 1.0,
          ax: rs.ax,
          ay: rs.ay,
          gutterX: slotGutterX,
          meta: {
            key: bodyKey,
            agentName: item.agentName,
            taskId: item.taskId,
            header: item.header,
            statusText: item.statusText,
            title: item.title,
            tipText: item.tipText,
            tone: item.tone === 'silver' ? 'white' : item.tone,
            isWorking: item.isWorking,
            isBlocked: item.isBlocked,
            scanlineCount,
            halfAngle,
            anchorAngle: rs.angle,
            curLenFrac,
            curAlpha,
            shardSpeed,
            impulse,
            ax: rs.ax,
            ay: rs.ay,
            gutterX: slotGutterX,
            accentRgb: item.accentRgb,
            archSign: ((rs.slotId % 2) + 2) % 2 === 0 ? 1 : -1,
          },
        };
        this.bubbleBodies.set(bodyKey, body);
      } else {
        body.exiting = false;
        body.w = cardW;
        body.h = cardH;
        body.targetX = targetX;
        body.targetY = targetY;
        body.minX = minX;
        body.maxX = maxX;
        body.ax = rs.ax;
        body.ay = rs.ay;
        body.gutterX = slotGutterX;
        body.meta.agentName = item.agentName;
        body.meta.taskId = item.taskId;
        body.meta.header = item.header;
        body.meta.statusText = item.statusText;
        body.meta.title = item.title;
        body.meta.tipText = item.tipText;
        body.meta.tone = item.tone === 'silver' ? 'white' : item.tone;
        body.meta.isWorking = item.isWorking;
        body.meta.isBlocked = item.isBlocked;
        body.meta.scanlineCount = scanlineCount;
        body.meta.halfAngle = halfAngle;
        body.meta.anchorAngle = rs.angle;
        body.meta.curLenFrac = curLenFrac;
        body.meta.curAlpha = curAlpha;
        body.meta.shardSpeed = shardSpeed;
        body.meta.impulse = impulse;
        body.meta.ax = rs.ax;
        body.meta.ay = rs.ay;
        body.meta.gutterX = slotGutterX;
        body.meta.accentRgb = item.accentRgb;
        body.meta.archSign = ((rs.slotId % 2) + 2) % 2 === 0 ? 1 : -1;
      }
      activeBodies.push(body);
    }

    // Release ("吸出") cards that left the ring window
    let hasExiting = false;
    for (const [k, b] of this.bubbleBodies.entries()) {
      if (!activeKeys.has(k)) {
        b.exiting = true;
        hasExiting = true;
      }
    }
    if (hasExiting) {
      this.cardPhysicsSleep.wake();
    }

    this.stepBubblePhysics(activeBodies, dt, heroTop, heroBottom);

    if (!this.initialSpawnDone && dt > 0) {
      this.initialSpawnDone = true;
    }

    const computed: ActiveBeamSlot[] = [];
    for (const b of this.bubbleBodies.values()) {
      if (b.exiting && b.opacity <= 0.02) continue;
      computed.push({
        ...b.meta,
        cardX: Math.round(b.x),
        cardY: Math.round(b.y),
        cardW: b.w,
        cardH: b.h,
        targetX: b.targetX,
        targetY: b.targetY,
        dockProgress: b.dockProgress,
        dockFlash: b.dockFlash,
        cardOpacity: b.opacity,
        cardScale: b.scale,
        isExiting: b.exiting,
      });
    }

    this.activeSlots = computed;
  }

  private stepBubblePhysics(
    activeBodies: CardBubbleBody[],
    dt: number,
    heroTop: number,
    heroBottom: number,
  ): void {
    const scrollMoved = Math.abs(this.ringScrollOffset - this.lastRingScrollForPhysics) > 1e-4;
    this.lastRingScrollForPhysics = this.ringScrollOffset;
    const isScrolling = Math.abs(this.manualScrollVel) > 0.15 || this.draggingRing || scrollMoved;
    const animOn = this.opts.animationsEnabled !== false;
    const pointerNearCards = this.pointerActive && activeBodies.length > 0 && this.pointerPxX > activeBodies[0].minX - 80;
    let hasTransient = false;
    for (let i = 0; i < activeBodies.length; i += 1) {
      const b = activeBodies[i];
      if (!b.hasDocked || b.ejectT < 1 || b.dockFlash > 0.01) {
        hasTransient = true;
        break;
      }
    }

    // Wake physics if scrolling, pointer near cards, or any card is ejecting/docking
    if (isScrolling || pointerNearCards || hasTransient) {
      this.cardPhysicsSleep.wake();
    }

    const safeDt = dt === 0 ? 0.016 : Math.min(0.05, dt);
    if (!this.cardPhysicsSleep.isSettled() && activeBodies.length > 0) {
      const subSteps = 2;
      const hDt = safeDt / subSteps;
      let maxSpeed = 0;
      let maxTargetErr = 0;

      for (let step = 0; step < subSteps; step += 1) {
        for (let i = 0; i < activeBodies.length; i += 1) {
          const b = activeBodies[i];
          const dxTarget = b.targetX - b.x;
          const dyTarget = b.targetY - b.y;
          const kX = b.hasDocked ? 24 : 28;
          const kY = isScrolling ? 62 : 36;

          let fx = dxTarget * kX;
          let fy = dyTarget * kY;

          // Underwater gentle buoyant float (active only when animations enabled)
          if (animOn && this.lastCadenceMode === 'active') {
            fx += Math.sin(this.simTime * 1.15 + b.phase) * 14;
            fy += Math.cos(this.simTime * 0.92 + b.phase * 1.3) * 8;
          }

          // Cursor water-wake displacement on non-hovered cards
          const isHovered = this.hoveredFloatingKey === b.key;
          if (this.pointerActive && !isHovered && this.pointerPxX > b.minX - 60) {
            const cxCard = b.x + b.w * 0.5;
            const cyCard = b.y + b.h * 0.5;
            const mdx = cxCard - this.pointerPxX;
            const mdy = cyCard - this.pointerPxY;
            const md = Math.hypot(mdx, mdy);
            const wakeR = 165;
            if (md > 1 && md < wakeR) {
              const push = (1 - md / wakeR) * 300;
              fx += (mdx / md) * push;
              fy += (mdy / md) * push;
            }
          }

          b.vx += fx * hDt;
          b.vy += fy * hDt;
        }

        // Spatial-grid bucketed soft underwater bubble repulsion (O(n) instead of O(n^2))
        applyCardRepulsionGrid(activeBodies, hDt, this.cardSpatialGrid, 22, 16);

        const damp = Math.exp(-hDt * 7.4);
        for (let i = 0; i < activeBodies.length; i += 1) {
          const b = activeBodies[i];
          b.vx *= damp;
          b.vy *= damp;
          b.x += b.vx * hDt;
          b.y += b.vy * hDt;
        }
      }

      // Check monotonic order by ay; only sort if out-of-order (avoids per-frame sort allocation)
      let needsSort = false;
      for (let i = 1; i < activeBodies.length; i += 1) {
        if (activeBodies[i - 1].ay > activeBodies[i].ay) {
          needsSort = true;
          break;
        }
      }
      if (needsSort) {
        activeBodies.sort((a, b) => a.ay - b.ay);
      }

      for (let i = 0; i < activeBodies.length; i += 1) {
        const b = activeBodies[i];
        const floorX = b.ejectT < 1 ? b.gutterX + 6 : b.minX;
        b.x = Math.max(floorX, Math.min(b.maxX, b.x));
        if (b.y < heroTop + 42 && this.width - 430 - b.w > b.minX) {
          b.x = Math.max(floorX, Math.min(b.x, this.width - 430 - b.w));
        }
      }

      const minGapY = 14;
      if (activeBodies.length > 1) {
        for (let i = 1; i < activeBodies.length; i += 1) {
          const prev = activeBodies[i - 1];
          const cur = activeBodies[i];
          const floorY = prev.y + prev.h + minGapY;
          if (cur.y < floorY) {
            cur.y = floorY;
          }
        }

        let totalShift = 0;
        for (let i = 0; i < activeBodies.length; i += 1) {
          totalShift += activeBodies[i].y - activeBodies[i].targetY;
        }
        const meanShift = totalShift / activeBodies.length;
        if (Math.abs(meanShift) > 1) {
          for (let i = 0; i < activeBodies.length; i += 1) {
            activeBodies[i].y -= meanShift * 0.55;
          }
          for (let i = 1; i < activeBodies.length; i += 1) {
            const prev = activeBodies[i - 1];
            const cur = activeBodies[i];
            const floorY = prev.y + prev.h + minGapY;
            if (cur.y < floorY) {
              cur.y = floorY;
            }
          }
        }
      }

      for (let i = 0; i < activeBodies.length; i += 1) {
        const b = activeBodies[i];
        const spd = Math.hypot(b.vx, b.vy);
        if (spd > maxSpeed) maxSpeed = spd;
        const err = Math.hypot(b.targetX - b.x, b.targetY - b.y);
        if (err > maxTargetErr) maxTargetErr = err;
      }
      this.cardPhysicsSleep.observe(
        maxSpeed,
        maxTargetErr,
        isScrolling || pointerNearCards || hasTransient || (animOn && this.lastCadenceMode === 'active'),
      );
    }

    // Magnetic docking / outward ejection state, dock ripple pulse & edge fade
    for (const b of activeBodies) {
      b.ejectT = Math.min(1, b.ejectT + safeDt / 0.46);
      b.ejectPulse *= Math.exp(-safeDt * 2.5);
      if (b.ejectPulse < 0.01) b.ejectPulse = 0;

      const dist = Math.hypot(b.targetX - b.x, b.targetY - b.y);
      if (!b.hasDocked && dist < 34 && b.ejectT > 0.6) {
        b.hasDocked = true;
        b.dockFlash = Math.max(b.dockFlash, 0.85);
        this.rimFlash = Math.min(1.1, this.rimFlash + 0.14);
        if (this.initialSpawnDone && dt > 0) {
          soundFx.playDock();
        }
      }
      b.dockFlash = Math.max(b.dockFlash * Math.exp(-safeDt * 3.2), b.ejectPulse);
      if (b.dockFlash < 0.01) b.dockFlash = 0;

      const targetDock = b.hasDocked ? 1 : Math.max(0.08, Math.min(1, 1 - dist / 340) * b.ejectT);
      b.dockProgress += (targetDock - b.dockProgress) * Math.min(1, safeDt * 8);

      const isHovered = this.hoveredFloatingKey === b.key;
      const ejectScale = 0.36 + 0.64 * (1 - Math.pow(1 - b.ejectT, 3));
      const targetScale = (isHovered ? 1.025 : 0.88 + 0.12 * b.dockProgress) * ejectScale;
      b.scale += (targetScale - b.scale) * Math.min(1, safeDt * 14);

      // Soft edge fade when crossing above heroTop or below heroBottom
      const topVis = Math.max(0, Math.min(1, (b.y + b.h - (heroTop - 6)) / (b.h * 0.85)));
      const botVis = Math.max(0, Math.min(1, (heroBottom + 6 - b.y) / (b.h * 0.85)));
      const edgeFade = Math.min(topVis, botVis) * Math.min(1, 0.35 + b.ejectT * 0.65);
      b.opacity += (edgeFade - b.opacity) * Math.min(1, safeDt * 14);
    }

    // Update & purge exiting ("吸出") bubbles
    for (const [k, b] of this.bubbleBodies.entries()) {
      if (!b.exiting) continue;
      b.vx += 240 * safeDt;
      b.x += b.vx * safeDt;
      b.opacity = Math.max(0, b.opacity - safeDt * 3.2);
      b.scale = Math.max(0.75, b.scale - safeDt * 0.3);
      if (b.opacity <= 0.02) {
        this.bubbleBodies.delete(k);
        this.beamLerpMap.delete(k);
      }
    }
  }

  private triggerCardEjection(
    agentName: string,
    info: { label: string; title: string; subTag: string; statusLabel: string },
  ): void {
    this.absorbedTaskByAgent.set(agentName, {
      label: info.label,
      title: info.title,
      subTag: info.subTag,
      statusLabel: info.statusLabel,
      at: this.simTime,
    });
    this.cacheDirty = true;
    this.cardPhysicsSleep.wake();
    const prefix = `fc-ag-${agentName}@`;
    for (const [k, body] of this.bubbleBodies.entries()) {
      if (!k.startsWith(prefix)) continue;
      body.exiting = false;
      body.x = body.gutterX + 6;
      body.y = body.ay - body.h * 0.5;
      body.vx = 440;
      body.vy = (body.targetY - body.y) * 1.8;
      body.ejectT = 0;
      body.ejectPulse = 1.0;
      body.hasDocked = false;
      body.dockProgress = 0;
      body.dockFlash = 1.0;
      body.scale = 0.36;
      body.opacity = 0.28;
      break;
    }
  }

  private updateFrameFocus(): void {
    let focusedAgent: string | null = null;
    let focusedTaskId: number | undefined;

    if (this.hoveredFloatingKey) {
      for (let i = 0; i < this.floatingCardHits.length; i += 1) {
        if (this.floatingCardHits[i].key === this.hoveredFloatingKey) {
          focusedAgent = this.floatingCardHits[i].agentName;
          focusedTaskId = this.floatingCardHits[i].taskId;
          break;
        }
      }
    } else if (this.hoveredBandKey) {
      for (let i = 0; i < this.bandCardHits.length; i += 1) {
        if (this.bandCardHits[i].key === this.hoveredBandKey) {
          focusedAgent = this.bandCardHits[i].agentName ?? null;
          focusedTaskId = this.bandCardHits[i].taskId;
          break;
        }
      }
    } else if (this.hoveredNodeHit) {
      focusedTaskId = this.hoveredNodeHit.taskId;
      if (this.hoveredNodeHit.targetAgent) {
        focusedAgent = this.hoveredNodeHit.targetAgent;
      }
    } else if (this.data.selectedAgent) {
      focusedAgent = this.data.selectedAgent;
    }

    this.frameFocus.hasFocus = focusedAgent !== null || focusedTaskId !== undefined;
    this.frameFocus.focusedAgent = focusedAgent;
    this.frameFocus.focusedTaskId = focusedTaskId;
  }

  private isSlotSpotlighted(slot: ActiveBeamSlot): { hasFocus: boolean; matched: boolean } {
    if (!this.frameFocus.hasFocus) return { hasFocus: false, matched: false };
    const matched =
      (this.frameFocus.focusedTaskId !== undefined && slot.taskId === this.frameFocus.focusedTaskId) ||
      (this.frameFocus.focusedAgent !== null && slot.agentName === this.frameFocus.focusedAgent);
    return { hasFocus: true, matched };
  }

  private renderFrame(_nowMs: number, dt: number): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const palette = PRESET_PALETTES[this.opts.preset] ?? PRESET_PALETTES.mono;
    const glowMul = this.opts.glow === 'overdrive' ? 1.85 : this.opts.glow === 'low' ? 0.35 : 1.0;
    const dimMul = this.opts.dimmed ? 0.15 : 1.0;

    const { beat, surge, workingRatio, effDt } = this.updateKinematics(dt);

    ctx.fillStyle = '#050507';
    ctx.fillRect(0, 0, w, this.backingHeight);

    const outerR = Math.max(w * 0.78, h * 0.86);
    const bandThick = Math.max(228, Math.min(340, Math.round(w * 0.232)));
    const minInnerWallX = Math.max(270, Math.min(w * 0.3, 390));
    const rawRightX = Math.max(minInnerWallX + bandThick, Math.round(w * 0.55));
    const cx = rawRightX - outerR;
    const cy = this.currentCy;
    const innerR = outerR - bandThick;

    const SHOTS: readonly DirectorShot[] = ['WIDE', 'RING_HERO', 'ORCH_CORE', 'JET_CARDS'];
    const currentShot: DirectorShot | 'MANUAL' =
      this.opts.cameraDrift && !this.opts.dimmed && this.userCameraYieldTimer <= 0
        ? SHOTS[this.directorShotIndex]
        : 'MANUAL';

    const heroTop = this.opts.cinemaMode ? 0 : 52;
    const heroBottom = this.opts.cinemaMode ? h : Math.round(h * 0.635);
    this.lastLayoutGeom = { cx, cy, innerR, outerR, bandThick, heroTop, heroBottom };
    this.lastCameraState = {
      panX: this.camPanX,
      panY: this.camPanY,
      scale: this.camScale,
      pivotX: Math.round(w * 0.44),
      pivotY: cy,
      shot: currentShot,
    };

    // Compute synchronized ring slots + active tether bubbles BEFORE drawing layers
    this.computeRingAndActiveSlots(cx, cy, innerR, outerR, bandThick, w, heroTop, heroBottom, effDt);
    this.updateFrameFocus();

    // =====================================================
    // LAYER 1: Inner Circle Cavity — Spider-Web + ALL To-Do Task Nodes (1.0x unified camera space)
    // =====================================================
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, heroTop, w, heroBottom - heroTop);
    ctx.clip();
    this.applyCameraTransform(ctx, 1.0);
    this.drawInnerCavityAndTaskNodes(ctx, cx, cy, innerR, w, heroTop, heroBottom, palette, glowMul, dimMul, beat, effDt);
    ctx.restore();

    // =====================================================
    // LAYER 2 & 3: Mechanical Ring + Cards + Optical Beams (1.0x unified camera space)
    // =====================================================
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, heroTop, w, heroBottom - heroTop);
    ctx.clip();
    this.applyCameraTransform(ctx, 1.0);
    this.drawDynamicTaskBeams(ctx, cx, cy, outerR, w, heroBottom, beat, palette, glowMul * dimMul);
    this.drawBandTaskCards(ctx, cx, cy, innerR, outerR, bandThick, palette, glowMul, dimMul);
    this.drawHistogramBoundaries(ctx, cx, cy, innerR, outerR, beat, surge, workingRatio, palette, glowMul, dimMul);
    ctx.restore();

    // =====================================================
    // OFFSCREEN DUAL-PASS RESTRAINED CORE BLOOM (1.0x camera parallax)
    // =====================================================
    this.renderAndCompositeBloom(ctx, cx, cy, outerR, w, h, heroTop, heroBottom, beat, palette, glowMul, dimMul);

    // =====================================================
    // LAYER 4: Outer Halo Linked Floating Cards + Inner Node Tooltip (crisp above bloom)
    // =====================================================
    if (!this.opts.dimmed) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, heroTop, w, heroBottom - heroTop);
      ctx.clip();
      this.applyCameraTransform(ctx, 1.0);
      this.drawHaloLinkedCards(ctx, palette, glowMul);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, heroTop, w, heroBottom - heroTop);
      ctx.clip();
      this.applyCameraTransform(ctx, 1.0);
      this.drawHoveredNodeTooltip(ctx, w, heroTop, heroBottom, palette);
      ctx.restore();
    } else {
      this.floatingCardHits = [];
    }

    if (this.opts.cameraDrift && !this.opts.dimmed) {
      this.drawDirectorCameraBadge(ctx, heroTop, palette, currentShot);
    }
  }

  private drawDirectorCameraBadge(
    ctx: CanvasRenderingContext2D,
    heroTop: number,
    palette: PresetPalette,
    shot: DirectorShot | 'MANUAL',
  ): void {
    const shotLabel =
      shot === 'RING_HERO'
        ? 'RING HERO'
        : shot === 'ORCH_CORE'
        ? 'ORCH CORE'
        : shot === 'JET_CARDS'
        ? 'JET CARDS'
        : shot === 'MANUAL'
        ? 'MANUAL'
        : 'WIDE';
    const zoomStr = `${this.camScale.toFixed(2)}×`;
    const syncLabel = this.lastAudio.live ? '♫ SYNC' : 'PULSE';

    ctx.save();
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    const textLeft = `CAM · ${shotLabel} · ${zoomStr}`;
    const textLeftW = ctx.measureText(textLeft).width;
    const textRightW = ctx.measureText(syncLabel).width;
    const eqW = 5 * 4 + 4 * 2;
    const padX = 10;
    const w = padX * 2 + textLeftW + 10 + eqW + 8 + textRightW;
    const h = 22;
    const x = 14;
    const y = heroTop + 10;

    ctx.fillStyle = 'rgba(6, 7, 11, 0.72)';
    ctx.strokeStyle = `rgba(${palette.primaryRgb}, 0.34)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = `rgba(${palette.primaryRgb}, 0.92)`;
    ctx.textBaseline = 'middle';
    ctx.fillText(textLeft, x + padX, y + h * 0.5 + 0.5);

    const eqX = x + padX + textLeftW + 10;
    const bands = this.lastAudio.bands;
    for (let i = 0; i < bands.length; i += 1) {
      const level = Math.max(0.18, Math.min(1, bands[i]));
      const bh = Math.round(3 + level * 9);
      const bx = eqX + i * 6;
      const by = y + (h - bh) * 0.5;
      ctx.fillStyle =
        i >= 3
          ? `rgba(${palette.secondaryRgb}, ${0.55 + level * 0.45})`
          : `rgba(${palette.primaryRgb}, ${0.55 + level * 0.45})`;
      ctx.fillRect(bx, by, 3, bh);
    }

    ctx.fillStyle = 'rgba(215, 224, 238, 0.78)';
    ctx.fillText(syncLabel, eqX + eqW + 8, y + h * 0.5 + 0.5);
    ctx.restore();
  }

  private drawInnerCavityAndTaskNodes(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    innerR: number,
    _w: number,
    heroTop: number,
    heroBottom: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
    beat: number,
    dt: number,
  ): void {
    const isTinted = this.opts.preset !== 'mono';
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 4, -Math.PI * 0.52, Math.PI * 0.52);
    ctx.lineTo(-640, heroBottom + 440);
    ctx.lineTo(-640, heroTop - 440);
    ctx.closePath();
    ctx.clip();

    // Pure clean dark void with spectrum atmospheric tint near inner rim
    const innerEdgeBg = ctx.createRadialGradient(cx, cy, Math.max(10, innerR - 140), cx, cy, innerR);
    innerEdgeBg.addColorStop(0, 'rgba(4, 4, 6, 0)');
    innerEdgeBg.addColorStop(
      0.78,
      isTinted ? `rgba(${palette.primaryRgb}, ${Math.min(0.14, 0.05 * glowMul)})` : 'rgba(4, 4, 6, 0.22)',
    );
    innerEdgeBg.addColorStop(
      1,
      isTinted ? `rgba(${palette.primaryRgb}, ${Math.min(0.28, 0.14 * glowMul)})` : 'rgba(4, 4, 6, 0.58)',
    );
    ctx.fillStyle = innerEdgeBg;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, -Math.PI * 0.52, Math.PI * 0.52);
    ctx.lineTo(-640, heroBottom + 440);
    ctx.lineTo(-640, heroTop - 440);
    ctx.closePath();
    ctx.fill();

    const safeDt = dt === 0 ? 0.016 : Math.min(0.08, dt);
    const animOn = this.opts.animationsEnabled !== false;
    this.drawDeputyPatrolBackdrop(ctx, cx, cy, innerR, heroTop, heroBottom, palette, glowMul, dimMul);
    const { orchR, depX, depY, depW, depH, emitX, emitY } = this.lastLayoutControllerGeom;

    if (this.cacheDirty) {
      this.rebuildDerivedCache();
    }
    const lang = this.data.lang ?? 'en';
    const nodes = this.cachedInnerItems;
    const total = nodes.length;
    const nextHits: InnerNodeHit[] = [];
    const pressures: Array<{ angle: number; strength: number; tone: InnerNodeHit['tone']; accentRgb?: string }> = [];
    this.hoveredNodeHit = null;

    // Advance and purge rim shockwave ripples
    for (let rIdx = this.innerRipples.length - 1; rIdx >= 0; rIdx -= 1) {
      this.innerRipples[rIdx].life -= safeDt * 1.65;
      if (this.innerRipples[rIdx].life <= 0.01) {
        this.innerRipples.splice(rIdx, 1);
      }
    }

    if (total > 0) {
      const minY = heroTop + 26;
      const maxY = heroBottom - 30;
      const maxSpanA = Math.min(0.38, Math.max(0.18, ((maxY - minY) * 0.44) / Math.max(200, innerR)));

      const baseScale = total <= 18 ? 1.0 : total <= 48 ? 0.94 : 0.88;
      if (
        animOn &&
        this.lastCadenceMode === 'active' &&
        this.claimQueue.activeCount === 0 &&
        this.claimQueue.pendingCount === 0 &&
        !this.opts.dimmed &&
        this.simTime - this.lastAutoSqueezeTime >= 3.4
      ) {
        let bestKey: string | null = null;
        let bestScore = -Infinity;
        for (let i = 0; i < total; i += 1) {
          const nd = nodes[i];
          if (nd.isCluster || !nd.waiting || !nd.targetAgent) continue;
          const b = this.innerNodeBodies.get(nd.key);
          if (!b || b.squeezeState !== 'pool') continue;
          const visibleSlot = this.visibleSlotByAgent.get(nd.targetAgent);
          if (!visibleSlot || Math.abs(visibleSlot.angle) > 0.48) continue;
          const score = b.x + 240;
          if (score > bestScore) {
            bestScore = score;
            bestKey = nd.key;
          }
        }
        if (bestKey) {
          this.triggerOrbSqueeze(bestKey);
          this.lastAutoSqueezeTime = this.simTime;
        }
      }

      const pointerInCavity =
        this.pointerActive && this.screenToWorld(this.pointerPxX, this.pointerPxY, 1.0).x < cx + innerR;
      const innerPtr = pointerInCavity ? this.screenToWorld(this.pointerPxX, this.pointerPxY, 1.0) : null;
      const ringMoving =
        Math.abs(this.manualScrollVel) > 0.05 ||
        this.draggingRing ||
        this.ringKineticBoost > 0.05;

      if (pointerInCavity || ringMoving || this.claimQueue.activeCount > 0) {
        this.innerPhysicsSleep.wake();
      }

      const poolEntries: Array<{ nd: InnerBubbleItem; body: InnerNodeBody; orbR: number }> = [];
      const poolBodies: InnerNodeBody[] = [];
      const completedSqueezes: string[] = [];
      let hasTransientOrb = false;
      let maxOrbSpeed = 0;

      const densePool = total > 45;
      const minRadialEdge = Math.abs(cx) + Math.max(orchR + 30, depX + depW * 0.5 + 24);
      const availRadialDepth = Math.max(150, innerR - minRadialEdge);
      for (let i = 0; i < total; i += 1) {
        const nd = nodes[i];
        const clusterBonus =
          nd.isCluster && nd.clusterCount ? Math.min(7, Math.round(Math.log10(Math.max(1, nd.clusterCount)) * 3.0)) : 0;
        const priR = nd.isCluster
          ? 21 + clusterBonus
          : nd.orbitLayer === 'active'
          ? nd.priorityRank === 0
            ? 24
            : nd.priorityRank === 1
            ? 22
            : 20
          : // Planned / queued pickup bubbles: clearly readable spheres lining the outer pickup band
            densePool
            ? nd.priorityRank === 0
              ? 19
              : nd.priorityRank === 1
              ? 17.5
              : 16.5
            : nd.priorityRank === 0
            ? 21
            : nd.priorityRank === 1
            ? 19
            : 17.5;
        const orbR = Math.max(14, Math.round(priR * (nd.isCluster ? Math.max(0.92, baseScale) : baseScale)));
        const seedA = fastIntHash01(i + 1, nd.isCluster ? 997 : 131, nd.taskId ?? nd.clusterCount ?? i);
        const seedR = fastIntHash01(i + 7, nd.isCluster ? 613 : 257, nd.taskId ?? nd.clusterCount ?? i);
        const visibleTargetSlot = nd.targetAgent ? this.visibleSlotByAgent.get(nd.targetAgent) : undefined;
        const baseSlotAngle = -maxSpanA + ((i + 0.5) / total) * (maxSpanA * 2) + (seedA - 0.5) * 0.08;
        const restAngle = visibleTargetSlot
          ? Math.max(-maxSpanA, Math.min(maxSpanA, visibleTargetSlot.angle + (seedA - 0.5) * 0.16))
          : baseSlotAngle;
        // 3 radial bands utilizing the wide cavity between @deputy and the rotating agent panel ring:
        // - Active / claimed (colored) bubbles hug the ring wall right beside their rotating agent panels
        // - Unclaimed queued / planned bubbles queue right behind them, ready to feed into the ring
        // - Cluster orbs (open issues) sit neatly on the innermost edge beside @deputy
        const isRingFront = nd.orbitLayer === 'active' || (!nd.isCluster && Boolean(nd.targetAgent));
        const frontSpan = densePool ? Math.min(54, availRadialDepth * 0.18) : Math.min(36, availRadialDepth * 0.22);
        const queueBase = frontSpan + 44;
        const queueSpan = Math.max(80, Math.min(220, availRadialDepth - queueBase - 56));
        const clusterBase = Math.min(availRadialDepth - orbR - 16, Math.max(queueBase + queueSpan * 0.85, availRadialDepth * 0.82));
        const restWallOffset = nd.isCluster
          ? clusterBase + orbR
          : isRingFront
          ? 8 + orbR + nd.priorityRank * 6 + seedR * frontSpan
          : queueBase + orbR + nd.priorityRank * 10 + seedR * queueSpan;
        const targetR = Math.max(Math.abs(cx) + orchR + orbR + 24, innerR - restWallOffset);

        let body = this.innerNodeBodies.get(nd.key);
        if (!body) {
          const spawnY = Math.max(minY + orbR, Math.min(maxY - orbR, cy + Math.sin(restAngle) * targetR));
          const initialPoolX = Math.max(emitX + orbR + 18, cx + Math.cos(restAngle) * targetR);
          const shouldSpawnAnim = this.initialSpawnDone && animOn && !nd.isCluster;
          body = {
            x: shouldSpawnAnim ? emitX + 4 : initialPoolX,
            y: shouldSpawnAnim ? emitY + (seedA - 0.5) * 16 : spawnY,
            vx: shouldSpawnAnim ? 190 + seedA * 80 : 0,
            vy: shouldSpawnAnim ? Math.sin(restAngle) * 140 : 0,
            r: orbR,
            phase: seedA * Math.PI * 2,
            squeezeState: shouldSpawnAnim ? 'spawning' : 'pool',
            spawnT: shouldSpawnAnim ? 0 : 1,
            squeezeT: 0,
            squeezeAngle: restAngle,
            targetAgent: nd.targetAgent,
            absorbStartX: initialPoolX,
            absorbStartY: spawnY,
            cooldownT: 0,
          };
          this.innerNodeBodies.set(nd.key, body);
          this.innerPhysicsSleep.wake();
          if (shouldSpawnAnim) {
            this.lastEmitterPulse = Math.max(this.lastEmitterPulse, 0.85);
          }
        }
        body.r = orbR;
        body.targetAgent = nd.targetAgent;

        // If this orb was promoted in claimQueue while spawning/just created, begin its squeeze now
        if (!nd.isCluster && body.squeezeState !== 'squeezing' && this.claimQueue.isActive(nd.key)) {
          this.startOrbSqueezeNow(nd.key);
        }

        if (body.squeezeState === 'spawning') {
          hasTransientOrb = true;
          body.spawnT = Math.min(1, body.spawnT + safeDt / 0.42);
          body.x += body.vx * safeDt;
          body.y += body.vy * safeDt;
          body.y = Math.max(minY + orbR, Math.min(maxY - orbR, body.y));
          if (body.spawnT >= 1) {
            body.squeezeState = 'pool';
          }
          const hit: InnerNodeHit = {
            key: nd.key,
            x: body.x,
            y: body.y,
            r: orbR,
            label: nd.label,
            subTag: nd.subTag,
            title: nd.title,
            statusLabel: nd.statusLabel,
            tone: nd.tone,
            accentRgb: nd.accentRgb,
            targetAgent: nd.targetAgent,
            state: 'spawning',
            taskId: nd.taskId,
            milestoneId: nd.milestoneId,
            squeezing: false,
            isCluster: nd.isCluster,
            clusterCount: nd.clusterCount,
          };
          nextHits.push(hit);
          if (this.hoveredNodeKey === hit.key) this.hoveredNodeHit = hit;
          continue;
        }

        if (body.squeezeState === 'squeezing') {
          hasTransientOrb = true;
          const prevT = body.squeezeT;
          body.squeezeT = Math.min(1, body.squeezeT + safeDt / 0.92);
          const targetAng = visibleTargetSlot ? visibleTargetSlot.angle : body.squeezeAngle;
          body.squeezeAngle = targetAng;

          const rimX = cx + Math.cos(targetAng) * innerR;
          const rimY = cy + Math.sin(targetAng) * innerR;
          const destX = cx + Math.cos(targetAng) * (innerR + 24);
          const destY = cy + Math.sin(targetAng) * (innerR + 24);
          const easeT = body.squeezeT * body.squeezeT * (3 - 2 * body.squeezeT);
          body.x = body.absorbStartX + (destX - body.absorbStartX) * easeT;
          body.y = body.absorbStartY + (destY - body.absorbStartY) * easeT;

          // Colored neon suction tether filament pulling the matching bubble into the worker sector
          if (body.squeezeT < 0.85) {
            const sRgb = nd.accentRgb ?? fluorescentRgb(nd.tone);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = `rgba(${sRgb}, ${(1 - body.squeezeT) * 0.65 * dimMul})`;
            ctx.lineWidth = 4.5;
            ctx.beginPath();
            ctx.moveTo(body.x, body.y);
            ctx.lineTo(rimX, rimY);
            ctx.stroke();
            ctx.strokeStyle = `rgba(255, 255, 255, ${(1 - body.squeezeT) * 0.85 * dimMul})`;
            ctx.lineWidth = 1.25;
            ctx.stroke();
            ctx.restore();
          }

          if (prevT < 0.66 && body.squeezeT >= 0.66) {
            this.rimFlash = Math.min(1.1, this.rimFlash + 0.32);
            this.innerRipples.push({
              angle: targetAng,
              life: 1.0,
              tone: nd.tone,
              accentRgb: nd.accentRgb,
            });
            if (nd.targetAgent) {
              this.slotImpulses.set(`ag:${nd.targetAgent}`, 1.25);
              this.triggerCardEjection(nd.targetAgent, {
                label: nd.label,
                title: nd.title,
                subTag: nd.subTag,
                statusLabel: nd.statusLabel,
              });
            }
            this.triggerOrchestratorCommand(nd.accentRgb ?? ORCHESTRATOR_RGB);
            if (this.initialSpawnDone && dt > 0) {
              soundFx.playDock();
            }
          }

          if (body.squeezeT >= 1) {
            body.squeezeState = 'spawning';
            body.spawnT = 0;
            body.squeezeT = 0;
            body.x = emitX + 4;
            body.y = emitY + (seedA - 0.5) * 16;
            body.vx = 200 + seedA * 90;
            body.vy = Math.sin(restAngle) * 150;
            this.lastEmitterPulse = Math.max(this.lastEmitterPulse, 0.9);
            completedSqueezes.push(nd.key);
          }

          const hit: InnerNodeHit = {
            key: nd.key,
            x: body.x,
            y: body.y,
            r: orbR,
            label: nd.label,
            subTag: nd.subTag,
            title: nd.title,
            statusLabel: nd.statusLabel,
            tone: nd.tone,
            accentRgb: nd.accentRgb,
            targetAgent: nd.targetAgent,
            state: 'absorbing',
            taskId: nd.taskId,
            milestoneId: nd.milestoneId,
            squeezing: true,
            isCluster: false,
          };
          nextHits.push(hit);
          if (this.hoveredNodeKey === hit.key) this.hoveredNodeHit = hit;
          pressures.push({ angle: targetAng, strength: 1.0, tone: nd.tone, accentRgb: nd.accentRgb });
          continue;
        }

        // Pool orb physics: skip force integration when settled & quiet
        if (!this.innerPhysicsSleep.isSettled()) {
          const curDx = body.x - cx;
          const curDy = body.y - cy;
          const curR = Math.max(10, Math.hypot(curDx, curDy));
          const curAng = Math.atan2(curDy, curDx);
          const ux = curDx / curR;
          const uy = curDy / curR;

          const maxWallR = innerR - orbR - 22;
          const pressureStrength = nd.waiting ? 34 : 18;
          const targetPullR = Math.min(maxWallR, targetR + 22);
          const radialErr = targetPullR - curR;
          let fx = ux * (radialErr * 8.5 + pressureStrength);
          let fy = uy * (radialErr * 8.5 + pressureStrength);

          const scrollWaveA = animOn ? Math.sin(this.ringScrollOffset * 0.45 + body.phase) * 0.05 : 0;
          const targetAng = Math.max(-maxSpanA, Math.min(maxSpanA, restAngle + scrollWaveA));
          const angErr = targetAng - curAng;
          const tx = -uy;
          const ty = ux;
          const tangForce = angErr * curR * 6.5;
          fx += tx * tangForce;
          fy += ty * tangForce;
          if (animOn && this.lastCadenceMode === 'active') {
            fx += Math.sin(this.simTime * 1.4 + body.phase) * 22;
            fy += Math.cos(this.simTime * 1.15 + body.phase * 1.3) * 18;
          }

          if (innerPtr && this.hoveredNodeKey !== nd.key) {
            const mdx = body.x - innerPtr.x;
            const mdy = body.y - innerPtr.y;
            const md = Math.hypot(mdx, mdy);
            if (md > 1 && md < 105) {
              const pForce = (1 - md / 105) * 460;
              fx += (mdx / md) * pForce;
              fy += (mdy / md) * pForce;
            }
          }

          const orbDamp = Math.exp(-safeDt * 5.8);
          body.vx = (body.vx + fx * safeDt) * orbDamp;
          body.vy = (body.vy + fy * safeDt) * orbDamp;
          body.x += body.vx * safeDt;
          body.y += body.vy * safeDt;
          const spd = Math.hypot(body.vx, body.vy);
          if (spd > maxOrbSpeed) maxOrbSpeed = spd;
        }
        poolEntries.push({ nd, body, orbR });
        poolBodies.push(body);
      }

      // Promote queued claim animations as active ones complete
      for (let cIdx = 0; cIdx < completedSqueezes.length; cIdx += 1) {
        const promoted = this.claimQueue.complete(completedSqueezes[cIdx]);
        for (let pIdx = 0; pIdx < promoted.length; pIdx += 1) {
          this.startOrbSqueezeNow(promoted[pIdx]);
        }
      }

      // Spatial-grid elastic collision clamping (O(n) instead of 6-pass O(n^2)), skipped when settled
      if (!this.innerPhysicsSleep.isSettled() && poolBodies.length > 0) {
        const clampOrb = (body: InnerNodeBody): void => {
          const orbR = body.r;
          body.x = Math.max(orbR + 14, body.x);
          body.y = Math.max(minY + orbR, Math.min(maxY - orbR, body.y));

          // 1) Exclude far-left Orchestrator semicircle (0, cy, orchR)
          const dOrch = Math.hypot(body.x, body.y - cy);
          const minOrchD = orchR + orbR + 14;
          if (dOrch < minOrchD) {
            const ox = dOrch > 0.01 ? body.x / dOrch : 1;
            const oy = dOrch > 0.01 ? (body.y - cy) / dOrch : 0;
            body.x = Math.max(orbR + 14, ox * minOrchD);
            body.y = Math.max(minY + orbR, Math.min(maxY - orbR, cy + oy * minOrchD));
          }

          // 2) Exclude Deputy emitter pod AABB so pool bubbles queue cleanly rightward/above/below
          const ex = depW * 0.5 + orbR + 12;
          const ey = depH * 0.5 + orbR + 12;
          const dxDep = body.x - depX;
          const dyDep = body.y - depY;
          if (Math.abs(dxDep) < ex && Math.abs(dyDep) < ey) {
            const penX = ex - Math.abs(dxDep);
            const penY = ey - Math.abs(dyDep);
            if (penX < penY || dxDep >= 0) {
              body.x = dxDep >= 0 ? depX + ex : Math.max(orchR + orbR + 14, depX - ex);
            } else {
              body.y = Math.max(minY + orbR, Math.min(maxY - orbR, dyDep >= 0 ? depY + ey : depY - ey));
            }
          }

          // 3) Inner wall boundary
          const dx = body.x - cx;
          const dy = body.y - cy;
          const d = Math.max(1, Math.hypot(dx, dy));
          const maxAllowedR = innerR - orbR - 22;
          if (d > maxAllowedR) {
            body.x = cx + (dx / d) * maxAllowedR;
            body.y = cy + (dy / d) * maxAllowedR;
            const radialV = body.vx * (dx / d) + body.vy * (dy / d);
            if (radialV > 0) {
              body.vx -= (dx / d) * radialV * 1.25;
              body.vy -= (dy / d) * radialV * 1.25;
            }
          }
        };

        const solverIters = poolBodies.length > 60 ? 2 : 3;
        const orbGap = poolBodies.length > 60 ? 4 : 6;
        const { maxDisplacement } = resolveOrbCollisionsGrid(poolBodies, this.orbSpatialGrid, clampOrb, solverIters, orbGap);
        this.innerPhysicsSleep.observe(
          maxOrbSpeed,
          maxDisplacement,
          hasTransientOrb || pointerInCavity || ringMoving || (animOn && this.lastCadenceMode === 'active'),
        );
      }

      for (let i = 0; i < poolEntries.length; i += 1) {
        const { nd, body, orbR } = poolEntries[i];
        const ang = Math.atan2(body.y - cy, body.x - cx);
        const distToWall = Math.max(0, innerR - orbR - Math.hypot(body.x - cx, body.y - cy));
        if (distToWall < 55) {
          pressures.push({
            angle: ang,
            strength: Math.max(0.2, 1 - distToWall / 55),
            tone: nd.tone,
            accentRgb: nd.accentRgb,
          });
        }
        const hit: InnerNodeHit = {
          key: nd.key,
          x: body.x,
          y: body.y,
          r: orbR,
          label: nd.label,
          subTag: nd.subTag,
          title: nd.title,
          statusLabel: nd.statusLabel,
          tone: nd.tone,
          accentRgb: nd.accentRgb,
          targetAgent: nd.targetAgent,
          state: 'pool',
          taskId: nd.taskId,
          milestoneId: nd.milestoneId,
          squeezing: false,
          isCluster: nd.isCluster,
          clusterCount: nd.clusterCount,
        };
        nextHits.push(hit);
        if (this.hoveredNodeKey === hit.key) this.hoveredNodeHit = hit;
      }

      // Render soft-fluorescent glowing glass task bubbles + status cluster orbs (using cached offscreen sprites)
      for (let i = 0; i < nextHits.length; i += 1) {
        const h = nextHits[i];
        const body = this.innerNodeBodies.get(h.key);
        const fRgb = h.accentRgb ?? fluorescentRgb(h.tone);
        const isHovered = this.hoveredNodeKey === h.key;

        let alpha = dimMul;
        let sx = 1;
        let sy = 1;
        let drawAng = 0;
        if (h.state === 'spawning' && body) {
          const sp = 0.28 + 0.72 * (1 - Math.pow(1 - body.spawnT, 3));
          sx = sp;
          sy = sp;
          alpha = dimMul * Math.min(1, 0.25 + body.spawnT * 0.75);
        } else if (h.squeezing && body) {
          const st = Math.sin(body.squeezeT * Math.PI);
          sx = 1 + 0.48 * st;
          sy = 1 - 0.28 * st;
          drawAng = body.squeezeAngle;
          alpha = dimMul * Math.max(0.05, 1 - Math.max(0, (body.squeezeT - 0.58) / 0.42));
        }

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(h.x, h.y);
        if (drawAng !== 0) ctx.rotate(drawAng);
        if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);

        const sprite = this.getOrCreateInnerOrbSprite(h, fRgb, palette, isHovered);
        if (sprite) {
          const half = sprite.logicalSize * 0.5;
          ctx.drawImage(sprite.canvas, -half, -half, sprite.logicalSize, sprite.logicalSize);
        }

        // Cluster concentric dashed outer ring OR active ambient pulse ring
        if (h.isCluster) {
          const ringR = h.r + (isHovered ? 5.5 : 3.5);
          ctx.setLineDash([3.5, 3]);
          ctx.strokeStyle = `rgba(${fRgb}, ${Math.min(0.92, (isHovered ? 0.85 : 0.5) * Math.max(0.5, glowMul) * dimMul)})`;
          ctx.lineWidth = isHovered ? 1.35 : 0.95;
          ctx.beginPath();
          ctx.arc(0, 0, ringR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (isHovered || h.squeezing || h.tone === 'mint' || h.tone === 'rose') {
          const haloR = h.r + (isHovered ? 6.5 : 3.2 + beat * 1.8);
          ctx.strokeStyle = `rgba(${fRgb}, ${Math.min(0.95, (isHovered ? 0.95 : 0.45) * Math.max(0.5, glowMul) * dimMul)})`;
          ctx.lineWidth = isHovered ? 1.45 : 0.95;
          ctx.beginPath();
          ctx.arc(0, 0, haloR, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      }
    }

    this.innerWallPressures = pressures;
    this.innerNodeHits = nextHits;

    // Draw far-left Orchestrator semicircle, command conduit, and Deputy emitter capsule ABOVE spawning bubbles
    this.drawOrchestratorAndDeputyForeground(ctx, cx, cy, palette, glowMul, dimMul, beat, safeDt);

    if (!this.opts.dimmed && total > 0) {
      ctx.font = '500 8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(156, 156, 172, 0.78)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      const summaryLabel =
        lang === 'zh'
          ? `活跃气泡 ${this.cachedInnerActiveCount} · 状态团 ${this.cachedInnerClusterCount} (共 ${this.cachedInnerTotalSource} 项) · ${uiT(lang, 'scrollRingHint')}`
          : `ACTIVE ${this.cachedInnerActiveCount} · CLUSTERS ${this.cachedInnerClusterCount} (${this.cachedInnerTotalSource} ITEMS) · ${uiT(lang, 'scrollRingHint')}`;
      ctx.fillText(summaryLabel, 14, heroBottom - 8);
    }

    ctx.restore();
  }

  private drawDeputyPatrolBackdrop(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    innerR: number,
    heroTop: number,
    heroBottom: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
  ): void {
    const isTinted = this.opts.preset !== 'mono';
    const heroH = Math.max(240, heroBottom - heroTop);
    const orchR = Math.max(82, Math.min(110, Math.round(heroH * 0.21)));
    const depW = 104;
    const depH = 66;
    const depX = Math.round(orchR + 30 + depW * 0.5);
    const depY = cy;
    const emitX = depX + depW * 0.5;
    const emitY = depY;
    this.lastLayoutControllerGeom = { orchR, depX, depY, depW, depH, emitX, emitY };

    const cavMaxX = Math.max(180, cx + innerR - 14);
    const cavH = Math.max(140, heroBottom - heroTop);

    ctx.save();
    ctx.globalAlpha = 1;

    // Subtle inner-ring supervision rail
    const guideR = Math.max(orchR + 28, innerR - 175);
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.32, 0.14 * glowMul * dimMul)})`
      : `rgba(188, 198, 218, ${0.07 * dimMul})`;
    ctx.lineWidth = 0.75;
    ctx.setLineDash([3, 6]);
    ctx.beginPath();
    ctx.arc(cx, cy, guideR, -0.5, 0.5);
    ctx.stroke();
    ctx.setLineDash([]);

    // 1. Batched high-density fine crossing filament fiber web across entire left inner cavity
    const glowVis = Math.max(0.55, Math.min(1.65, glowMul));
    const bucketStyles: Array<{ stroke: string; lineWidth: number }> = [
      {
        stroke: isTinted
          ? `rgba(${palette.primaryRgb}, ${Math.min(0.24, 0.08 * glowVis * dimMul)})`
          : `rgba(195, 202, 218, ${0.075 * dimMul})`,
        lineWidth: 0.5,
      },
      {
        stroke: isTinted
          ? `rgba(${palette.primaryRgb}, ${Math.min(0.38, 0.16 * glowVis * dimMul)})`
          : `rgba(218, 224, 236, ${0.135 * dimMul})`,
        lineWidth: 0.65,
      },
      {
        stroke: isTinted
          ? `rgba(${palette.primaryRgb}, ${Math.min(0.54, 0.25 * glowVis * dimMul)})`
          : `rgba(238, 242, 250, ${0.21 * dimMul})`,
        lineWidth: 0.78,
      },
      {
        stroke: isTinted
          ? `rgba(${palette.secondaryRgb}, ${Math.min(0.58, 0.26 * glowVis * dimMul)})`
          : `rgba(222, 118, 152, ${0.22 * dimMul})`,
        lineWidth: 0.72,
      },
    ];

    const maxWaveR = Math.max(260, cx + innerR - depX + 52);
    const activeWaves: Array<{ r: number; fade: number }> = [];
    for (let wIdx = 0; wIdx < 2; wIdx += 1) {
      const wavePhase = (this.simTime * 0.28 + wIdx / 2) % 1;
      const r = 46 + Math.pow(wavePhase, 0.92) * maxWaveR;
      const fade = Math.sin(wavePhase * Math.PI) * (1 - wavePhase * 0.25);
      activeWaves.push({ r, fade });
    }

    const waveLitSegs: Array<{ x0: number; y0: number; x1: number; y1: number; alpha: number }> = [];

    for (let b = 0; b < 4; b += 1) {
      ctx.beginPath();
      for (let i = 0; i < this.innerFilaments.length; i += 1) {
        const f = this.innerFilaments[i];
        if (f.bucket !== b) continue;
        const driftX = Math.sin(this.simTime * f.speed + f.phase) * 4.5;
        const driftY = Math.cos(this.simTime * f.speed * 0.85 + f.phase) * 4.5;
        const mx = f.nx * cavMaxX + driftX;
        const my = heroTop + f.ny * cavH + driftY;
        const hl = f.len * 0.5;
        const dx = Math.cos(f.ang) * hl;
        const dy = Math.sin(f.ang) * hl;
        const x0 = mx - dx;
        const y0 = my - dy;
        const x1 = mx + dx;
        const y1 = my + dy;
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);

        // Record sparse wave-resonance highlights on stronger/upper-tier filaments
        if (b >= 1 && (i & 3) === 0) {
          const dm = Math.hypot(mx - depX, my - depY);
          for (let wIdx = 0; wIdx < activeWaves.length; wIdx += 1) {
            const wv = activeWaves[wIdx];
            const delta = Math.abs(wv.r - dm);
            if (delta < 20) {
              const hitAlpha = (1 - delta / 20) * wv.fade * 0.24 * glowVis * dimMul;
              if (hitAlpha > 0.025) {
                waveLitSegs.push({ x0, y0, x1, y1, alpha: Math.min(0.65, hitAlpha) });
              }
            }
          }
        }
      }
      ctx.strokeStyle = bucketStyles[b].stroke;
      ctx.lineWidth = bucketStyles[b].lineWidth;
      ctx.stroke();
    }

    // Beaded micro-arc along bottom-left edge of inner ring track
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.55, 0.28 * glowVis * dimMul)})`
      : `rgba(200, 206, 220, ${0.22 * dimMul})`;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let a = 0.08; a <= 0.52; a += 0.012) {
      const bx = cx + Math.cos(a) * (innerR - 22);
      const by = cy + Math.sin(a) * (innerR - 22);
      if (bx < 8 || by > heroBottom - 4) continue;
      ctx.moveTo(bx + 1.9, by);
      ctx.arc(bx, by, 1.9, 0, Math.PI * 2);
    }
    ctx.stroke();

    // 2. Micro-ring nodes (including paired double-rings "oo") & tiny JetBrains Mono telemetry coordinates
    const nodeTextAlpha = 0.36 * dimMul;
    ctx.font = '500 6.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    ctx.beginPath();
    for (let i = 0; i < this.innerMicroNodes.length; i += 1) {
      const nd = this.innerMicroNodes[i];
      if (nd.rose) continue;
      const nx = 14 + nd.nx * (cavMaxX - 28) + Math.sin(this.simTime * 0.35 + nd.phase) * 3;
      const ny = heroTop + 14 + nd.ny * (cavH - 28) + Math.cos(this.simTime * 0.28 + nd.phase) * 3;
      if (Math.hypot(nx - cx, ny - cy) > innerR - 24) continue;
      if (Math.hypot(nx, ny - cy) < orchR + 14) continue;
      ctx.moveTo(nx + nd.r, ny);
      ctx.arc(nx, ny, nd.r, 0, Math.PI * 2);
      if (nd.paired) {
        const ox = nx + nd.r * 2.05;
        ctx.moveTo(ox + nd.r * 0.88, ny);
        ctx.arc(ox, ny, nd.r * 0.88, 0, Math.PI * 2);
      }
    }
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.65, 0.38 * dimMul)})`
      : `rgba(216, 222, 236, ${0.34 * dimMul})`;
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // Accent micro-rings & text coordinate labels
    ctx.beginPath();
    for (let i = 0; i < this.innerMicroNodes.length; i += 1) {
      const nd = this.innerMicroNodes[i];
      const nx = 14 + nd.nx * (cavMaxX - 28) + Math.sin(this.simTime * 0.35 + nd.phase) * 3;
      const ny = heroTop + 14 + nd.ny * (cavH - 28) + Math.cos(this.simTime * 0.28 + nd.phase) * 3;
      if (Math.hypot(nx - cx, ny - cy) > innerR - 24) continue;
      if (Math.hypot(nx, ny - cy) < orchR + 14) continue;
      if (nd.rose) {
        ctx.moveTo(nx + nd.r, ny);
        ctx.arc(nx, ny, nd.r, 0, Math.PI * 2);
      }
      if (nd.label) {
        const labelX = nx + nd.r * (nd.paired ? 3.3 : 1.5) + 2;
        ctx.fillStyle = nd.rose
          ? `rgba(${isTinted ? palette.secondaryRgb : '224, 128, 162'}, ${(nodeTextAlpha * 0.95).toFixed(3)})`
          : `rgba(${isTinted ? palette.primaryRgb : '192, 198, 214'}, ${nodeTextAlpha.toFixed(3)})`;
        ctx.fillText(nd.label, labelX, ny + 0.5);
      }
    }
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.secondaryRgb}, ${0.42 * dimMul})`
      : `rgba(224, 128, 162, ${0.36 * dimMul})`;
    ctx.lineWidth = 0.75;
    ctx.stroke();

    // 9 crisp micro-crosshair starlight intersections across the filament field
    ctx.strokeStyle = `rgba(240, 244, 255, ${0.34 * dimMul})`;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    for (let s = 0; s < 9; s += 1) {
      const idx = (s * 29 + 7) % this.innerFilaments.length;
      const f = this.innerFilaments[idx];
      const sx = f.nx * cavMaxX + Math.sin(this.simTime * f.speed + f.phase) * 4.5;
      const sy = heroTop + f.ny * cavH + Math.cos(this.simTime * f.speed * 0.85 + f.phase) * 4.5;
      if (Math.hypot(sx - cx, sy - cy) > innerR - 28) continue;
      if (Math.hypot(sx, sy - cy) < orchR + 16) continue;
      ctx.moveTo(sx - 3, sy);
      ctx.lineTo(sx + 3, sy);
      ctx.moveTo(sx, sy - 3);
      ctx.lineTo(sx, sy + 3);
    }
    ctx.stroke();
    ctx.fillStyle = `rgba(255, 255, 255, ${0.65 * dimMul})`;
    for (let s = 0; s < 9; s += 1) {
      const idx = (s * 29 + 7) % this.innerFilaments.length;
      const f = this.innerFilaments[idx];
      const sx = f.nx * cavMaxX + Math.sin(this.simTime * f.speed + f.phase) * 4.5;
      const sy = heroTop + f.ny * cavH + Math.cos(this.simTime * f.speed * 0.85 + f.phase) * 4.5;
      if (Math.hypot(sx - cx, sy - cy) > innerR - 28) continue;
      if (Math.hypot(sx, sy - cy) < orchR + 16) continue;
      ctx.fillRect(sx - 0.8, sy - 0.8, 1.6, 1.6);
    }

    // 3. Restrained, ultra-thin radar energy waves (Orchestrator foreground halo covers left semicircle cleanly)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const wavePrimaryRgb = isTinted ? palette.primaryRgb : '220, 234, 242';
    const waveHaloRgb = isTinted ? palette.secondaryRgb : DEPUTY_RGB;

    for (let sIdx = 0; sIdx < waveLitSegs.length; sIdx += 1) {
      const seg = waveLitSegs[sIdx];
      ctx.strokeStyle = `rgba(${wavePrimaryRgb}, ${seg.alpha.toFixed(3)})`;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(seg.x0, seg.y0);
      ctx.lineTo(seg.x1, seg.y1);
      ctx.stroke();
    }

    for (let wIdx = 0; wIdx < activeWaves.length; wIdx += 1) {
      const { r, fade } = activeWaves[wIdx];
      ctx.strokeStyle = `rgba(${waveHaloRgb}, ${Math.min(0.28, 0.08 * glowVis * fade * dimMul).toFixed(4)})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(depX, depY, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(${wavePrimaryRgb}, ${Math.min(0.55, 0.22 * glowVis * fade * dimMul).toFixed(4)})`;
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.arc(depX, depY, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Subtle radial ping ripple when radar wavefront crosses a task bubble
    for (let i = 0; i < this.innerNodeHits.length; i += 1) {
      const h = this.innerNodeHits[i];
      const d = Math.hypot(h.x - depX, h.y - depY);
      let bestPing = 0;
      for (let wIdx = 0; wIdx < activeWaves.length; wIdx += 1) {
        const wv = activeWaves[wIdx];
        const delta = Math.abs(wv.r - d);
        if (delta < 20) {
          const ping = (1 - delta / 20) * wv.fade;
          if (ping > bestPing) bestPing = ping;
        }
      }
      if (bestPing > 0.05) {
        const echoR = h.r + 3 + (1 - bestPing) * 7;
        const eRgb = h.accentRgb ?? DEPUTY_RGB;
        ctx.strokeStyle = `rgba(${eRgb}, ${Math.min(0.75, 0.38 * glowVis * bestPing * dimMul).toFixed(4)})`;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.arc(h.x, h.y, echoR, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();

    ctx.restore();
  }

  private drawOrchestratorAndDeputyForeground(
    ctx: CanvasRenderingContext2D,
    _cx: number,
    cy: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
    beat: number,
    safeDt: number,
  ): void {
    const isTinted = this.opts.preset !== 'mono';
    const orchRimRgb = isTinted ? palette.primaryRgb : ORCHESTRATOR_RGB;
    const depRimRgb = isTinted ? palette.secondaryRgb : DEPUTY_RGB;
    const glowVis = Math.max(0.45, Math.min(1.8, glowMul));
    const lang = this.data.lang ?? 'en';
    const { orchestrator, deputy, workers } = this.cachedHierarchy;
    const { orchR, depX, depY, depW, depH, emitX, emitY } = this.lastLayoutControllerGeom;

    // Periodic ambient Orchestrator -> Deputy command pulse every ~3.8s
    if (this.opts.animationsEnabled !== false && this.lastCadenceMode === 'active' && !this.opts.dimmed && this.simTime - this.lastCommandPulseTime >= 3.8) {
      this.triggerOrchestratorCommand(orchRimRgb);
    }

    for (let i = this.commandPulses.length - 1; i >= 0; i -= 1) {
      const prevT = this.commandPulses[i].t;
      this.commandPulses[i].t += safeDt * 1.45;
      if (prevT < 0.92 && this.commandPulses[i].t >= 0.92) {
        this.lastEmitterPulse = 1.0;
      }
      if (this.commandPulses[i].t >= 1) {
        this.commandPulses.splice(i, 1);
      }
    }
    this.lastEmitterPulse *= Math.exp(-safeDt * 2.8);
    if (this.lastEmitterPulse < 0.01) this.lastEmitterPulse = 0;

    const orchName = orchestrator?.name ?? (this.data.orchestratorName || 'lead');
    const depName = deputy?.name ?? 'deputy';
    const isOrchHot = this.hoveredController === 'orchestrator' || this.data.selectedAgent === orchName;
    const isDepHot = this.hoveredController === 'deputy' || this.data.selectedAgent === depName;

    ctx.save();
    ctx.globalAlpha = dimMul;

    // Soft dark obsidian radial backing halos so @lead and @deputy stay razor-sharp over dense filament mesh
    const orchBacking = ctx.createRadialGradient(0, cy, orchR * 0.55, 0, cy, orchR + 24);
    orchBacking.addColorStop(0, 'rgba(4, 4, 7, 0.86)');
    orchBacking.addColorStop(0.76, 'rgba(4, 4, 7, 0.72)');
    orchBacking.addColorStop(1, 'rgba(4, 4, 7, 0)');
    ctx.fillStyle = orchBacking;
    ctx.beginPath();
    ctx.arc(0, cy, orchR + 24, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.lineTo(-140, cy + orchR + 24);
    ctx.lineTo(-140, cy - orchR - 24);
    ctx.closePath();
    ctx.fill();

    const depBackingR = Math.max(depW, depH) * 0.65 + 22;
    const depBacking = ctx.createRadialGradient(depX, depY, 12, depX, depY, depBackingR);
    depBacking.addColorStop(0, 'rgba(4, 4, 7, 0.86)');
    depBacking.addColorStop(0.68, 'rgba(4, 4, 7, 0.62)');
    depBacking.addColorStop(1, 'rgba(4, 4, 7, 0)');
    ctx.fillStyle = depBacking;
    ctx.beginPath();
    ctx.arc(depX, depY, depBackingR, 0, Math.PI * 2);
    ctx.fill();

    // 1. Command Conduit (Orchestrator semicircle -> Deputy emitter pod)
    const bridgeStartX = orchR - 2;
    const bridgeEndX = depX - depW * 0.5 + 2;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(${orchRimRgb}, ${Math.min(0.85, (isOrchHot || isDepHot ? 0.45 : 0.24) * glowVis)})`;
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(bridgeStartX, cy);
    ctx.lineTo(bridgeEndX, depY);
    ctx.stroke();

    ctx.strokeStyle = `rgba(${depRimRgb}, 0.82)`;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    for (const pulse of this.commandPulses) {
      const px = bridgeStartX + (bridgeEndX - bridgeStartX) * pulse.t;
      ctx.fillStyle = `rgba(${pulse.accentRgb}, 0.48)`;
      ctx.beginPath();
      ctx.arc(px, cy, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(${palette.coreWhite})`;
      ctx.beginPath();
      ctx.arc(px, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 2. Far-left Orchestrator Semicircle (总控)
    ctx.save();
    const orchFill = ctx.createRadialGradient(8, cy, 10, 0, cy, orchR);
    orchFill.addColorStop(0, isOrchHot ? 'rgba(18, 28, 42, 0.98)' : 'rgba(10, 14, 24, 0.96)');
    orchFill.addColorStop(0.75, 'rgba(10, 16, 28, 0.94)');
    orchFill.addColorStop(1, `rgba(${orchRimRgb}, ${Math.min(0.45, (isOrchHot ? 0.28 : 0.14) * glowVis)})`);
    ctx.fillStyle = orchFill;
    ctx.beginPath();
    ctx.arc(0, cy, orchR, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.lineTo(-140, cy + orchR);
    ctx.lineTo(-140, cy - orchR);
    ctx.closePath();
    ctx.fill();

    // Neon rim around Orchestrator semicircle
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(${orchRimRgb}, ${Math.min(0.85, (isOrchHot ? 0.46 : 0.24 + beat * 0.1) * glowVis)})`;
    ctx.lineWidth = isOrchHot ? 5.2 : 4.0;
    ctx.beginPath();
    ctx.arc(0, cy, orchR, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = isOrchHot ? `rgb(${palette.coreWhite})` : `rgba(${orchRimRgb}, 0.92)`;
    ctx.lineWidth = isOrchHot ? 1.8 : 1.4;
    ctx.beginPath();
    ctx.arc(0, cy, orchR, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.stroke();

    // Expanding command wave ripple along semicircle
    for (const pulse of this.commandPulses) {
      if (pulse.t < 0.45) {
        const waveR = orchR + pulse.t * 28;
        ctx.strokeStyle = `rgba(${pulse.accentRgb}, ${(1 - pulse.t / 0.45) * 0.72})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, cy, waveR, -Math.PI * 0.42, Math.PI * 0.42);
        ctx.stroke();
      }
    }

    // Left-aligned Orchestrator typography inside semicircle
    const tx = Math.max(12, 14 - Math.round(this.lastCameraState.panX * 0.55));
    const tMaxW = Math.max(54, orchR - tx - 10);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 8px "JetBrains Mono", monospace';
    ctx.fillStyle = `rgb(${orchRimRgb})`;
    ctx.fillText(fitText(ctx, lang === 'zh' ? '总控 · ORCH' : 'ORCHESTRATOR', tMaxW), tx, cy - 26);

    ctx.font = '700 12px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(fitText(ctx, `@${orchName}`, tMaxW), tx, cy - 6);

    ctx.font = '500 8px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(176, 184, 200, 0.9)';
    const orchKind = (orchestrator?.kind ?? 'claude').toUpperCase();
    const orchRt = (orchestrator?.runtime ?? 'mcp').toUpperCase();
    ctx.fillText(fitText(ctx, `${orchKind} · ${orchRt}`, tMaxW), tx, cy + 12);

    ctx.fillStyle = `rgb(${orchRimRgb})`;
    ctx.beginPath();
    ctx.arc(tx + 3, cy + 28, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '600 7.5px "JetBrains Mono", monospace';
    ctx.fillStyle = `rgba(${orchRimRgb}, 0.92)`;
    ctx.fillText(fitText(ctx, lang === 'zh' ? '指令调度中' : 'COMMAND LIVE', tMaxW - 10), tx + 10, cy + 28);
    ctx.restore();

    // 3. Deputy Supervision Emitter Pod (辅控)
    ctx.save();
    const depLeft = depX - depW * 0.5;
    const depTop = depY - depH * 0.5;
    this.traceRoundedRect(ctx, depLeft, depTop, depW, depH, 12);
    ctx.fillStyle = isDepHot ? 'rgba(14, 24, 28, 0.98)' : 'rgba(7, 11, 16, 0.95)';
    ctx.fill();

    ctx.save();
    this.traceRoundedRect(ctx, depLeft, depTop, depW, depH, 12);
    ctx.clip();
    const depWash = ctx.createLinearGradient(depLeft, depTop, depLeft + depW, depTop);
    depWash.addColorStop(0, `rgba(${depRimRgb}, ${isDepHot ? 0.2 : 0.1})`);
    depWash.addColorStop(1, 'rgba(7, 11, 16, 0)');
    ctx.fillStyle = depWash;
    ctx.fillRect(depLeft, depTop, depW, depH);
    ctx.fillStyle = `rgb(${DEPUTY_RGB})`;
    ctx.fillRect(depLeft, depTop, 3.5, depH);
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    this.traceRoundedRect(ctx, depLeft, depTop, depW, depH, 12);
    ctx.strokeStyle = `rgba(${DEPUTY_RGB}, ${isDepHot ? 0.45 : 0.22 + this.lastEmitterPulse * 0.25})`;
    ctx.lineWidth = isDepHot ? 4.2 : 3.2;
    ctx.stroke();
    ctx.restore();

    this.traceRoundedRect(ctx, depLeft, depTop, depW, depH, 12);
    ctx.strokeStyle = isDepHot ? `rgb(${palette.coreWhite})` : `rgba(${DEPUTY_RGB}, 0.88)`;
    ctx.lineWidth = isDepHot ? 1.6 : 1.25;
    ctx.stroke();

    // Right-edge Bubble Emitter Nozzle & Pulse Ring
    ctx.fillStyle = `rgb(${DEPUTY_RGB})`;
    ctx.beginPath();
    ctx.arc(emitX, emitY, 3.2 + this.lastEmitterPulse * 1.8, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.fill();
    if (this.lastEmitterPulse > 0.04) {
      const eRipR = 6 + (1 - this.lastEmitterPulse) * 20;
      ctx.strokeStyle = `rgba(${DEPUTY_RGB}, ${this.lastEmitterPulse * 0.75})`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(emitX, emitY, eRipR, -Math.PI * 0.46, Math.PI * 0.46);
      ctx.stroke();
    }

    // Typography inside Deputy pod
    const dPadX = depLeft + 10;
    const dMaxW = depW - 18;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 7.8px "JetBrains Mono", monospace';
    ctx.fillStyle = `rgb(${DEPUTY_RGB})`;
    ctx.fillText(fitText(ctx, lang === 'zh' ? '辅控 · 巡检' : 'DEPUTY · WATCH', dMaxW), dPadX, depY - 17);

    ctx.font = '700 11px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(fitText(ctx, `@${depName}`, dMaxW), dPadX, depY + 1);

    ctx.font = '500 7.6px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(176, 184, 200, 0.88)';
    const watchText = lang === 'zh' ? `盯守 ${workers.length} 子体` : `WATCH ${workers.length} RING`;
    ctx.fillText(fitText(ctx, watchText, dMaxW), dPadX, depY + 18);
    ctx.restore();

    ctx.restore();

    this.orchestratorHit = {
      kind: 'orchestrator',
      agentName: orchName,
      x: 0,
      y: cy,
      r: orchR,
    };
    this.deputyHit = {
      kind: 'deputy',
      agentName: depName,
      x: depX,
      y: depY,
      w: depW,
      h: depH,
    };
  }

  private drawBandTaskCards(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    innerR: number,
    outerR: number,
    _bandThick: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
  ): void {
    const startA = -0.68;
    const endA = 0.68;
    const { rIn, rOut, radialW, gapPx, slotSpan } = this.getBandCardMetrics(innerR, outerR);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, startA, endA, false);
    ctx.arc(cx, cy, innerR, endA, startA, true);
    ctx.closePath();
    ctx.fillStyle = `rgba(6, 6, 9, ${dimMul > 0.3 ? 0.96 : 0.72})`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, rOut, startA, endA, false);
    ctx.arc(cx, cy, rIn, endA, startA, true);
    ctx.closePath();
    ctx.save();
    ctx.clip();

    const cardHits: BandCardHit[] = [];

    for (let s = 0; s < this.ringCardSlots.length; s += 1) {
      const slot = this.ringCardSlots[s];
      if (slot.angle < startA - 0.12 || slot.angle > endA + 0.12) continue;
      const item = slot.item;
      const a = slot.angle;
      const aTop = a - slotSpan * 0.5;
      const aBot = a + slotSpan * 0.5;
      const gapIn = (gapPx * 0.5) / Math.max(120, rIn);
      const gapOut = (gapPx * 0.5) / Math.max(120, rOut);
      const aStartIn = aTop + gapIn;
      const aEndIn = aBot - gapIn;
      const aStartOut = aTop + gapOut;
      const aEndOut = aBot - gapOut;
      if (aEndIn <= aStartIn || aEndOut <= aStartOut) continue;

      const hitKey = `bt-${slot.stableKey}`;
      const linkedHovered = this.hoveredFloatingKey === `fc-${slot.stableKey}`;
      const isHovered = this.hoveredBandKey === hitKey || linkedHovered;

      cardHits.push({
        key: hitKey,
        rIn,
        rOut,
        aStart: aTop,
        aEnd: aBot,
        agentName: item.agentName,
        taskId: item.taskId,
        fullSessionId: item.fullSessionId ?? null,
      });

      const rgb = item.accentRgb;

      // 1. Rounded curved annular sector fill + clipped interior content (build sector path once per card via Path2D)
      const sectorPath = typeof Path2D !== 'undefined' ? new Path2D() : null;
      if (sectorPath) {
        const tlX = cx + Math.cos(aStartIn) * rIn;
        const tlY = cy + Math.sin(aStartIn) * rIn;
        const trX = cx + Math.cos(aStartOut) * rOut;
        const trY = cy + Math.sin(aStartOut) * rOut;
        const brX = cx + Math.cos(aEndOut) * rOut;
        const brY = cy + Math.sin(aEndOut) * rOut;
        const blX = cx + Math.cos(aEndIn) * rIn;
        const blY = cy + Math.sin(aEndIn) * rIn;
        const cr = Math.max(1, Math.min(5, (rOut - rIn) * 0.22, rIn * Math.max(0.01, aEndIn - aStartIn) * 0.22));
        const dIn = cr / Math.max(40, rIn);
        const dOut = cr / Math.max(40, rOut);
        const tLen = Math.hypot(trX - tlX, trY - tlY) || 1;
        const ux1 = (trX - tlX) / tLen;
        const uy1 = (trY - tlY) / tLen;
        const bLen = Math.hypot(blX - brX, blY - brY) || 1;
        const ux2 = (blX - brX) / bLen;
        const uy2 = (blY - brY) / bLen;
        sectorPath.moveTo(tlX + ux1 * cr, tlY + uy1 * cr);
        sectorPath.lineTo(trX - ux1 * cr, trY - uy1 * cr);
        sectorPath.quadraticCurveTo(trX, trY, cx + Math.cos(aStartOut + dOut) * rOut, cy + Math.sin(aStartOut + dOut) * rOut);
        sectorPath.arc(cx, cy, rOut, aStartOut + dOut, aEndOut - dOut, false);
        sectorPath.quadraticCurveTo(brX, brY, brX + ux2 * cr, brY + uy2 * cr);
        sectorPath.lineTo(blX - ux2 * cr, blY - uy2 * cr);
        sectorPath.quadraticCurveTo(blX, blY, cx + Math.cos(aEndIn - dIn) * rIn, cy + Math.sin(aEndIn - dIn) * rIn);
        sectorPath.arc(cx, cy, rIn, aEndIn - dIn, aStartIn + dIn, true);
        sectorPath.quadraticCurveTo(tlX, tlY, tlX + ux1 * cr, tlY + uy1 * cr);
        sectorPath.closePath();
      }

      ctx.save();
      ctx.globalAlpha = dimMul > 0.3 ? 1 : 0.35;
      ctx.fillStyle = isHovered ? 'rgba(18, 20, 30, 0.98)' : 'rgba(8, 9, 15, 0.94)';
      if (sectorPath) {
        ctx.fill(sectorPath);
      } else {
        this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
        ctx.fill();
      }

      // Fill interior wash directly with sectorPath (avoids expensive per-card curved ctx.clip mask!)
      const washGrad = ctx.createLinearGradient(
        cx + Math.cos(aStartIn) * rIn,
        cy + Math.sin(aStartIn) * rIn,
        cx + Math.cos(aEndOut) * rOut,
        cy + Math.sin(aEndOut) * rOut,
      );
      washGrad.addColorStop(0, `rgba(${rgb}, ${isHovered ? 0.12 : 0.05})`);
      washGrad.addColorStop(1, 'rgba(6, 7, 12, 0)');
      ctx.fillStyle = washGrad;
      if (sectorPath) {
        ctx.fill(sectorPath);
      } else {
        this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
        ctx.fill();
      }

      // Slim precision colored seam accent along upper radial edge
      ctx.strokeStyle = `rgb(${rgb})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(aStartIn) * rIn, cy + Math.sin(aStartIn) * rIn);
      ctx.lineTo(cx + Math.cos(aStartOut) * rOut, cy + Math.sin(aStartOut) * rOut);
      ctx.stroke();

      // Local content box fitted inside inner-arc chord so no text touches slanted/curved edges
      ctx.save();
      ctx.translate(slot.sx, slot.sy);
      ctx.rotate(a);

      const x0 = -radialW * 0.5 + 11;
      const contentW = radialW - 22;
      const innerChordH = rIn * (aEndIn - aStartIn);
      const yTop = -innerChordH * 0.5 + 7;
      const contentH = innerChordH - 13;

      // Blit pre-rendered card header/text + fiducials sprite (eliminates per-frame rotated CJK glyph shaping!)
      const headerSprite = this.getOrCreateBandHeaderSprite(item, contentW, contentH);
      if (headerSprite) {
        ctx.drawImage(headerSprite.canvas, x0 - 5, yTop - 4, headerSprite.w, headerSprite.h);
      }

      const chartX = x0;
      const chartY = yTop + 42;
      const chartW = contentW;
      const chartH = Math.max(22, contentH - 43);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.032)';
      ctx.fillRect(chartX, chartY, chartW, chartH);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 0.6;
      ctx.strokeRect(chartX, chartY, chartW, chartH);

      if (item.step === 'working' || item.step === 'dispatched') {
        const leftW = Math.floor(chartW * 0.58);
        const rightX = chartX + leftW + 5;
        const rightW = chartW - leftW - 7;
        ctx.font = '500 6.5px "JetBrains Mono", monospace';
        ctx.textBaseline = 'middle';
        for (let r = 0; r < 5; r += 1) {
          const ly = chartY + 3.5 + r * ((chartH - 5) / 4.4);
          const frac = 0.26 + 0.68 * Math.abs(Math.sin(this.simTime * (1.8 + r * 0.25) + r * 1.4 + item.seed * 6));
          const barMaxW = leftW - 24;
          ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
          ctx.fillRect(chartX + 3, ly, barMaxW, 1.8);
          ctx.fillStyle = r === 0 ? `rgba(${rgb}, 0.92)` : 'rgba(232, 236, 244, 0.68)';
          ctx.fillRect(chartX + 3, ly, barMaxW * frac, 1.8);
          ctx.textAlign = 'right';
          ctx.fillStyle = 'rgba(182, 188, 204, 0.86)';
          ctx.fillText(frac.toFixed(2), chartX + leftW - 1, ly + 0.9);
        }
        const cols = 16;
        const stepX = rightW / cols;
        const tick = Math.floor(this.simTime * 5.0);
        for (let c = 0; c < cols; c += 1) {
          const v = 0.18 + 0.82 * fastIntHash01(item.seedInt, c, (tick + c) % 11);
          const bh = Math.max(2, (chartH - 5) * v);
          const bx = rightX + c * stepX;
          const by = chartY + chartH - 2.5 - bh;
          ctx.fillStyle = c % 4 === 0 ? `rgba(${rgb}, 0.9)` : 'rgba(218, 224, 238, 0.52)';
          ctx.fillRect(bx, by, Math.max(1, stepX - 1.1), bh);
          if (v > 0.7) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.fillRect(bx, by - 1.5, Math.max(1, stepX - 1.1), 1.1);
          }
        }
      } else if (item.step === 'verify' || item.step === 'blocked') {
        const leftW = Math.floor(chartW * 0.52);
        const rightX = chartX + leftW + 5;
        const rightW = chartW - leftW - 7;
        const tick = Math.floor(this.simTime * 4.5);
        // Left 16x6 precision pixel heat-dot matrix
        const cellW = (leftW - 4) / 16;
        const cellH = (chartH - 4) / 6;
        for (let r = 0; r < 6; r += 1) {
          for (let c = 0; c < 16; c += 1) {
            const v = fastIntHash01(item.seedInt + r * 31, c, (tick + c + r) % 9);
            ctx.fillStyle =
              v > 0.84
                ? `rgba(${palette.roseRgb}, 0.92)`
                : v > 0.62
                ? `rgba(${rgb}, 0.84)`
                : v > 0.34
                ? 'rgba(232, 236, 244, 0.44)'
                : 'rgba(255, 255, 255, 0.08)';
            ctx.fillRect(chartX + 2 + c * cellW, chartY + 2 + r * cellH, Math.min(2.2, cellW - 0.7), Math.min(2.2, cellH - 0.7));
          }
        }
        // Right oscilloscope polyline curve with 3 horizontal micro grid lines
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.lineWidth = 0.55;
        for (let g = 1; g <= 3; g += 1) {
          const gy = chartY + (chartH * g) / 4;
          ctx.beginPath();
          ctx.moveTo(rightX, gy);
          ctx.lineTo(rightX + rightW, gy);
          ctx.stroke();
        }
        ctx.beginPath();
        const pts = 18;
        const peaks: Array<{ x: number; y: number }> = [];
        for (let p = 0; p < pts; p += 1) {
          const px = rightX + (p / (pts - 1)) * rightW;
          const val = 0.18 + 0.68 * fastIntHash01(item.seedInt + 73, p, (tick + p) % 13);
          const py = chartY + chartH - 2.5 - val * (chartH - 5);
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          if (val > 0.68) peaks.push({ x: px, y: py });
        }
        ctx.strokeStyle = `rgba(${rgb}, 0.92)`;
        ctx.lineWidth = 1.05;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        for (let k = 0; k < peaks.length; k += 1) {
          ctx.fillRect(peaks[k].x - 0.9, peaks[k].y - 0.9, 1.8, 1.8);
        }
      } else if (item.step === 'in_review' || item.step === 'reviewed' || item.step === 'delivered' || item.step === 'accepted') {
        const leftW = Math.floor(chartW * 0.52);
        const rightX = chartX + leftW + 5;
        const rightW = chartW - leftW - 7;
        // Left 6 rows of segmented diff scanlines
        for (let r = 0; r < 6; r += 1) {
          const ly = chartY + 3 + r * ((chartH - 5) / 5.4);
          let curX = chartX + 3;
          for (let seg = 0; seg < 4; seg += 1) {
            const sLen = 4 + fastIntHash01(item.seedInt + 149, r, seg) * (leftW * 0.24);
            if (curX + sLen > chartX + leftW - 2) break;
            ctx.fillStyle = seg === 0 ? `rgba(${rgb}, 0.84)` : seg === 2 ? 'rgba(232, 236, 244, 0.55)' : 'rgba(162, 168, 184, 0.32)';
            ctx.fillRect(curX, ly, sLen, 1.5);
            curX += sLen + 2.5;
          }
        }
        // Right ultra-dense vertical spectrum micro-bars (1.2px wide)
        const cols = 32;
        const barStep = rightW / cols;
        const tick = Math.floor(this.simTime * 6.0);
        for (let b = 0; b < cols; b += 1) {
          const baseH = fastIntHash01(item.seedInt + 211, b, 1);
          const pulse = fastIntHash01(item.seedInt + 307, b, (tick + b * 2) % 11);
          const val = 0.14 + 0.56 * baseH + 0.3 * pulse;
          const bh = Math.max(2, (chartH - 5) * val);
          const bx = rightX + b * barStep;
          const by = chartY + chartH - 2.5 - bh;
          ctx.fillStyle = b % 3 === 0 ? `rgba(${rgb}, 0.9)` : 'rgba(220, 224, 238, 0.42)';
          ctx.fillRect(bx, by, 1.2, bh);
          if (val > 0.72) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.fillRect(bx, by - 1.5, 1.2, 1.1);
          }
        }
      } else if (item.step === 'done') {
        const blocks = 14;
        const usableW = chartW - 34;
        const bw = usableW / blocks;
        const my = chartY + chartH * 0.42;
        for (let b = 0; b < blocks; b += 1) {
          ctx.fillStyle = `rgba(${palette.mintRgb}, 0.85)`;
          ctx.fillRect(chartX + 3 + b * bw, my - 2, Math.max(2, bw - 1.8), 4);
        }
        ctx.strokeStyle = 'rgba(218, 224, 236, 0.35)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        for (let b = 0; b <= blocks; b += 2) {
          const tx = chartX + 3 + b * bw;
          ctx.moveTo(tx, my + 4);
          ctx.lineTo(tx, my + 7);
        }
        ctx.stroke();
        ctx.font = '600 7px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = `rgb(${palette.mintRgb})`;
        ctx.fillText('100%', chartX + chartW - 3, my);
      } else {
        const cols = 18;
        const rows = 4;
        const scanCol = Math.floor(this.simTime * 3.5 + item.seed * 12) % cols;
        const cellW = (chartW - 6) / cols;
        const cellH = (chartH - 6) / rows;
        // Batched into 3 fill() calls instead of 72 individual fillRect + fillStyle state switches
        ctx.fillStyle = 'rgba(156, 156, 172, 0.16)';
        ctx.beginPath();
        for (let c = 0; c < cols; c += 1) {
          if (c === scanCol) continue;
          const rx = chartX + 3 + c * cellW;
          for (let r = 0; r < rows; r += 1) {
            if ((c + r) % 3 === 0) continue;
            ctx.rect(rx, chartY + 3 + r * cellH, 2.2, 2.2);
          }
        }
        ctx.fill();

        ctx.fillStyle = 'rgba(244, 244, 248, 0.42)';
        ctx.beginPath();
        for (let c = 0; c < cols; c += 1) {
          if (c === scanCol) continue;
          const rx = chartX + 3 + c * cellW;
          for (let r = 0; r < rows; r += 1) {
            if ((c + r) % 3 !== 0) continue;
            ctx.rect(rx, chartY + 3 + r * cellH, 2.2, 2.2);
          }
        }
        ctx.fill();

        ctx.fillStyle = `rgba(${rgb}, 0.88)`;
        ctx.beginPath();
        const sx = chartX + 3 + scanCol * cellW;
        for (let r = 0; r < rows; r += 1) {
          ctx.rect(sx, chartY + 3 + r * cellH, 2.2, 2.2);
        }
        ctx.fill();
      }

      ctx.restore();

      // 2. Refined precision instrument sector outline + restrained glow
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.65, (isHovered ? 0.36 : item.isActive ? 0.16 : 0.08) * Math.max(0.5, glowMul))})`;
      ctx.lineWidth = isHovered ? 2.6 : 1.5;
      if (sectorPath) {
        ctx.stroke(sectorPath);
      } else {
        this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
        ctx.stroke();
      }
      ctx.restore();

      ctx.strokeStyle = isHovered ? `rgb(${palette.coreWhite})` : `rgba(${rgb}, ${item.isActive ? 0.74 : 0.44})`;
      ctx.lineWidth = isHovered ? 1.4 : 0.95;
      if (sectorPath) {
        ctx.stroke(sectorPath);
      } else {
        this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
        ctx.stroke();
      }

      ctx.restore();
    }
    ctx.restore(); // release sector clip so handoff arcs render cleanly in [innerR, rIn] track

    // Draw glowing Agent-to-Agent handoff flow arcs strictly inside the [innerR, rIn] inner track
    // Uses precomputed cachedHandoffEdges (zero per-frame event scanning/dedup)
    const visibleByAgent = new Map<string, RingCardSlot>();
    for (let i = 0; i < this.ringCardSlots.length; i += 1) {
      const slot = this.ringCardSlots[i];
      if (slot.angle < startA || slot.angle > endA || !slot.item.agentName) continue;
      if (!visibleByAgent.has(slot.item.agentName)) {
        visibleByAgent.set(slot.item.agentName, slot);
      }
    }

    const flowEdges: Array<{ from: string; to: string; kind: EventKind }> = [];
    for (let i = 0; i < this.cachedHandoffEdges.length; i += 1) {
      const ed = this.cachedHandoffEdges[i];
      if (visibleByAgent.has(ed.from) && visibleByAgent.has(ed.to)) {
        flowEdges.push(ed);
        if (flowEdges.length >= 3) break;
      }
    }

    const rFlow = innerR + 4.5;
    for (let fIdx = 0; fIdx < flowEdges.length; fIdx += 1) {
      const fe = flowEdges[fIdx];
      const sA = visibleByAgent.get(fe.from)!;
      const sB = visibleByAgent.get(fe.to)!;
      const a0 = sA.angle;
      const a1 = sB.angle;
      const anticlockwise = a1 < a0;
      const trackR = rFlow + fIdx * 2.8;
      const flowRgb = fe.kind === 'blocked' ? fluorescentRgb('rose') : sA.item.accentRgb;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.85 * dimMul;
      ctx.strokeStyle = `rgba(${flowRgb}, 0.28)`;
      ctx.lineWidth = 4.2;
      ctx.beginPath();
      ctx.arc(cx, cy, trackR, a0, a1, anticlockwise);
      ctx.stroke();

      ctx.strokeStyle = `rgba(${flowRgb}, 0.84)`;
      ctx.lineWidth = 1.45;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(cx, cy, trackR, a0, a1, anticlockwise);
      ctx.stroke();
      ctx.setLineDash([]);

      // Traveling energy bead from Agent A -> Agent B
      const prog = (this.simTime * 0.75 + fIdx * 0.33) % 1;
      const ab = a0 + (a1 - a0) * prog;
      const bx = cx + Math.cos(ab) * trackR;
      const by = cy + Math.sin(ab) * trackR;
      ctx.fillStyle = `rgb(${palette.coreWhite})`;
      ctx.beginPath();
      ctx.arc(bx, by, 2.3, 0, Math.PI * 2);
      ctx.fill();

      // Arrival dot at destination Agent sector
      const ex = cx + Math.cos(a1) * trackR;
      const ey = cy + Math.sin(a1) * trackR;
      ctx.fillStyle = `rgb(${flowRgb})`;
      ctx.beginPath();
      ctx.arc(ex, ey, 3.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    this.bandCardHits = cardHits;
    ctx.restore();
  }

  /**
   * Dual precision vernier/gear-scale bezel tracks synchronized with team busy ratio, inner orb pressure, and active slots.
   */
  private drawHistogramBoundaries(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    innerR: number,
    outerR: number,
    beat: number,
    surge: number,
    workingRatio: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
  ): void {
    const startA = -0.68;
    const endA = 0.68;
    const isTinted = this.opts.preset !== 'mono';
    const majorTickRgb = isTinted ? palette.primaryRgb : '232, 236, 244';
    const minorTickRgb = isTinted ? palette.secondaryRgb : '170, 178, 194';

    ctx.save();

    // 1. Dark metallic obsidian bezel channels: [innerR - 15, innerR] and [outerR, outerR + 15]
    ctx.strokeStyle = `rgba(16, 17, 23, ${0.95 * dimMul})`;
    ctx.lineWidth = 15;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 7.5, startA, endA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, outerR + 7.5, startA, endA);
    ctx.stroke();

    // Subtle dashed instrument inner-edge segmented indicator strip (2px wide)
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.6, 0.34 * Math.max(0.55, glowMul)) * dimMul})`
      : `rgba(210, 218, 232, ${0.26 * dimMul})`;
    ctx.lineWidth = 2.0;
    ctx.setLineDash([6, 2.5]);
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 12.5, startA, endA);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, outerR + 2.0, startA, endA);
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Inner precision vernier gear-scale ticks ([innerR - 15, innerR]) — batched by bucket, zero string allocs
    const inStep = 0.0031;
    const inPhase = this.gearPhase % inStep;
    const tickIn = Math.floor(this.simTime * 6.0);
    const glowScale = Math.min(1.25, Math.max(0.55, glowMul)) * dimMul;
    const inMajorSegs: number[] = [];
    const inMinorLoSegs: number[] = [];
    const inMinorHiSegs: number[] = [];
    const inAccentByRgb = new Map<string, number[]>();

    for (let a = startA + inPhase; a <= endA; a += inStep) {
      const idx = Math.round(a / inStep);
      const isMajor = ((idx % 5) + 5) % 5 === 0;
      let pressureBoost = 0;
      let pressureRgb: string | null = null;
      for (let p = 0; p < this.innerWallPressures.length; p += 1) {
        const pr = this.innerWallPressures[p];
        const dist = Math.abs(a - pr.angle);
        if (dist <= 0.055) {
          const boost = Math.cos((dist / 0.055) * Math.PI * 0.5) * pr.strength * 0.75;
          if (boost > pressureBoost) {
            pressureBoost = boost;
            pressureRgb = pr.accentRgb ?? fluorescentRgb(pr.tone);
          }
        }
      }
      for (let r = 0; r < this.innerRipples.length; r += 1) {
        const rp = this.innerRipples[r];
        const dist = Math.abs(a - rp.angle);
        if (dist <= 0.085) {
          const boost = Math.cos((dist / 0.085) * Math.PI * 0.5) * rp.life;
          if (boost > pressureBoost) {
            pressureBoost = boost;
            pressureRgb = rp.accentRgb ?? fluorescentRgb(rp.tone);
          }
        }
      }

      const h1 = fastIntHash01(idx, 101, 1);
      const h2 = fastIntHash01(idx, (tickIn + idx) % 13, 2);
      const spec = Math.min(1, 0.22 + 0.48 * h1 + 0.24 * h2 + workingRatio * 0.14 + beat * 0.08 + pressureBoost * 0.35);
      const barLen = isMajor ? 12.8 : 5.2 + spec * 7.2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const x0 = cx + cos * innerR;
      const y0 = cy + sin * innerR;
      const x1 = cx + cos * (innerR - barLen);
      const y1 = cy + sin * (innerR - barLen);

      if (pressureRgb && pressureBoost > 0.24) {
        let bucket = inAccentByRgb.get(pressureRgb);
        if (!bucket) {
          bucket = [];
          inAccentByRgb.set(pressureRgb, bucket);
        }
        bucket.push(x0, y0, x1, y1);
      } else if (isMajor) {
        inMajorSegs.push(x0, y0, x1, y1);
      } else if (spec >= 0.56) {
        inMinorHiSegs.push(x0, y0, x1, y1);
      } else {
        inMinorLoSegs.push(x0, y0, x1, y1);
      }
    }

    const strokeBatchedSegs = (segs: number[], style: string): void => {
      if (segs.length === 0) return;
      ctx.strokeStyle = style;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        ctx.moveTo(segs[i], segs[i + 1]);
        ctx.lineTo(segs[i + 2], segs[i + 3]);
      }
      ctx.stroke();
    };

    ctx.lineWidth = 1.2;
    strokeBatchedSegs(inMinorLoSegs, `rgba(${minorTickRgb}, ${Math.min(0.98, 0.52 * glowScale).toFixed(3)})`);
    strokeBatchedSegs(inMinorHiSegs, `rgba(${minorTickRgb}, ${Math.min(0.98, 0.76 * glowScale).toFixed(3)})`);
    strokeBatchedSegs(inMajorSegs, `rgba(${majorTickRgb}, ${Math.min(0.98, 0.88 * glowScale).toFixed(3)})`);
    for (const [rgb, segs] of inAccentByRgb.entries()) {
      strokeBatchedSegs(segs, `rgba(${rgb}, ${Math.min(0.98, 0.86 * glowScale).toFixed(3)})`);
    }

    // Inner wall squeeze shockwave rings
    for (let r = 0; r < this.innerRipples.length; r += 1) {
      const rp = this.innerRipples[r];
      const rx = cx + Math.cos(rp.angle) * (innerR - 2);
      const ry = cy + Math.sin(rp.angle) * (innerR - 2);
      const ripR = 6 + (1 - rp.life) * 28;
      const rRgb = rp.accentRgb ?? fluorescentRgb(rp.tone);
      ctx.strokeStyle = `rgba(${rRgb}, ${rp.life * 0.85 * dimMul})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(rx, ry, ripR, Math.PI * 0.52, Math.PI * 1.48);
      ctx.stroke();
    }

    // 3. Outer precision vernier gear-scale ticks ([outerR, outerR + 15]) — batched by bucket, zero string allocs
    const outStep = 0.0028;
    const outPhase = (-this.gearPhase * 0.85) % outStep;
    const tickOut = Math.floor(this.simTime * 6.5);
    const outMajorSegs: number[] = [];
    const outMinorLoSegs: number[] = [];
    const outMinorHiSegs: number[] = [];
    const outAccentByRgb = new Map<string, number[]>();

    for (let a = startA + outPhase; a <= endA; a += outStep) {
      const idx = Math.round(a / outStep);
      const isMajor = ((idx % 5) + 5) % 5 === 0;
      let slotBoost = 0;
      let nearestSlotRgb: string | null = null;
      for (let k = 0; k < this.activeSlots.length; k += 1) {
        const s = this.activeSlots[k];
        const dist = Math.abs(a - s.anchorAngle);
        if (dist <= s.halfAngle * 1.2) {
          const shape = Math.cos((dist / Math.max(0.01, s.halfAngle * 1.2)) * Math.PI * 0.5);
          const boost = shape * (0.45 + s.curLenFrac * 0.75 + s.impulse * 0.55);
          if (boost > slotBoost) {
            slotBoost = boost;
            nearestSlotRgb = s.accentRgb;
          }
        }
      }

      const h1 = fastIntHash01(idx, 211, 3);
      const h2 = fastIntHash01(idx, (tickOut + idx) % 15, 4);
      const spec = Math.min(1, 0.24 + 0.44 * h1 + 0.22 * h2 + slotBoost * 0.42 + surge * 0.14);
      const barLen = isMajor ? 13.0 : 5.4 + spec * 7.2;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const x0 = cx + cos * outerR;
      const y0 = cy + sin * outerR;
      const x1 = cx + cos * (outerR + barLen);
      const y1 = cy + sin * (outerR + barLen);

      if (nearestSlotRgb && slotBoost > 0.28) {
        let bucket = outAccentByRgb.get(nearestSlotRgb);
        if (!bucket) {
          bucket = [];
          outAccentByRgb.set(nearestSlotRgb, bucket);
        }
        bucket.push(x0, y0, x1, y1);
      } else if (isMajor) {
        outMajorSegs.push(x0, y0, x1, y1);
      } else if (spec >= 0.58) {
        outMinorHiSegs.push(x0, y0, x1, y1);
      } else {
        outMinorLoSegs.push(x0, y0, x1, y1);
      }
    }

    ctx.lineWidth = 1.2;
    const flashAdd = this.rimFlash * 0.2;
    strokeBatchedSegs(outMinorLoSegs, `rgba(${minorTickRgb}, ${Math.min(0.98, (0.54 + flashAdd) * glowScale).toFixed(3)})`);
    strokeBatchedSegs(outMinorHiSegs, `rgba(${minorTickRgb}, ${Math.min(0.98, (0.78 + flashAdd) * glowScale).toFixed(3)})`);
    strokeBatchedSegs(outMajorSegs, `rgba(${majorTickRgb}, ${Math.min(0.98, 0.92 * glowScale).toFixed(3)})`);
    for (const [rgb, segs] of outAccentByRgb.entries()) {
      strokeBatchedSegs(segs, `rgba(${rgb}, ${Math.min(0.98, (0.88 + flashAdd) * glowScale).toFixed(3)})`);
    }

    // 4. Crisp machined dual bezel bounding rails
    ctx.lineWidth = 1.05;
    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.75, 0.55 * dimMul)})`
      : `rgba(196, 204, 220, ${0.52 * dimMul})`;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 15, startA, endA);
    ctx.stroke();

    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.92, (0.72 + this.rimFlash * 0.22) * dimMul)})`
      : `rgba(222, 228, 240, ${(0.72 + this.rimFlash * 0.22) * dimMul})`;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, startA, endA);
    ctx.stroke();

    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.96, (0.78 + this.rimFlash * 0.2) * dimMul)})`
      : `rgba(228, 232, 244, ${(0.78 + this.rimFlash * 0.2) * dimMul})`;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, startA, endA);
    ctx.stroke();

    ctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(1, (0.92 + this.rimFlash * 0.2) * dimMul)})`
      : `rgba(244, 246, 252, ${Math.min(1, (0.9 + this.rimFlash * 0.2) * dimMul)})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR + 15, startA, endA);
    ctx.stroke();

    ctx.restore();
  }

  /**
   * 3-layer optical jet system: dark radial backdrop + concentrated incandescent jagged-tear jet plumes + detached high-speed shard cloud.
   */
  private drawDynamicTaskBeams(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    w: number,
    heroBottom: number,
    beat: number,
    palette: PresetPalette,
    intensity: number,
  ): void {
    const isTinted = this.opts.preset !== 'mono';
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const startA = -0.68;
    const endA = 0.68;
    const rimOut = outerR + 15.5;

    const fastFract = (n: number): number => {
      const s = Math.sin(n) * 43758.5453;
      return s - Math.floor(s);
    };

    // Layer A: Radial optical curtain in 2 batched zero-gradient passes (preserves dark contrast valleys)
    const curtainStep = 0.0085;
    for (let bucket = 0; bucket < 2; bucket += 1) {
      ctx.beginPath();
      for (let a = startA; a <= endA; a += curtainStep) {
        const idx = Math.round((a - startA) / curtainStep);
        if ((idx & 1) !== bucket) continue;
        const seed = fastFract(idx * 12.9898 + 4.1414);
        const len = w * (0.22 + 0.34 * seed) * (0.94 + 0.06 * beat);
        const x0 = cx + Math.cos(a) * rimOut;
        const y0 = cy + Math.sin(a) * rimOut;
        if (y0 < -20 || y0 > heroBottom + 20) continue;
        ctx.moveTo(x0, y0);
        ctx.lineTo(cx + Math.cos(a) * (rimOut + len), cy + Math.sin(a) * (rimOut + len));
      }
      ctx.strokeStyle = isTinted
        ? bucket === 0
          ? `rgba(${palette.secondaryRgb}, ${Math.min(0.45, 0.14 * intensity).toFixed(3)})`
          : `rgba(${palette.primaryRgb}, ${Math.min(0.58, 0.22 * intensity).toFixed(3)})`
        : bucket === 0
        ? `rgba(145, 152, 174, ${Math.min(0.32, 0.075 * intensity).toFixed(3)})`
        : `rgba(182, 190, 214, ${Math.min(0.42, 0.13 * intensity).toFixed(3)})`;
      ctx.lineWidth = bucket === 0 ? 0.85 : 1.0;
      ctx.stroke();
    }

    // Layer B: Concentrated incandescent jet plumes per active slot with clear dark contrast canyons
    const slotCount = this.activeSlots.length;
    for (let sIdx = 0; sIdx < slotCount; sIdx += 1) {
      const slot = this.activeSlots[sIdx];
      const { hasFocus, matched } = this.isSlotSpotlighted(slot);
      const focusMul = hasFocus ? (matched ? 1.25 : 0.42) : 1.0;
      const bandHalf = Math.max(0.026, slot.halfAngle * 1.12);
      const isPeakSlot = slot.isWorking || slot.impulse > 0.25 || sIdx % 2 === 0;
      const baseRaw = isPeakSlot ? 0.14 + slot.curLenFrac * 0.22 : 0.065 + slot.curLenFrac * 0.11;
      const plumeBaseLen = Math.min(w * 0.27, w * baseRaw) * (0.94 + 0.06 * beat);
      const slotRgb = slot.isBlocked ? palette.roseRgb : slot.accentRgb;

      const scanStep = 0.0017;
      const tailSegs: Array<[number, number, number, number]> = [];
      const midSegs: Array<[number, number, number, number]> = [];
      const coreSegs: Array<[number, number, number, number]> = [];

      let lineIdx = 0;
      for (let a = slot.anchorAngle - bandHalf; a <= slot.anchorAngle + bandHalf; a += scanStep) {
        if (a < startA || a > endA) continue;
        const u = (a - slot.anchorAngle) / bandHalf;
        const env = Math.max(0, Math.cos(u * Math.PI * 0.5));
        const n1 = fastFract((lineIdx + sIdx * 137) * 19.31 + 1.7);
        const ripple = 0.5 + 0.5 * Math.sin(this.simTime * 2.4 + lineIdx * 0.85 + sIdx);
        const jitter = n1 * 0.68 + ripple * 0.32;
        const tear = (0.38 + 0.62 * env) * (0.55 + 0.45 * jitter);
        const len = plumeBaseLen * tear;

        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const yRim = cy + sin * rimOut;
        if (yRim >= -20 && yRim <= heroBottom + 20) {
          const xRim = cx + cos * rimOut;
          tailSegs.push([xRim + cos * len * 0.42, yRim + sin * len * 0.42, xRim + cos * len, yRim + sin * len]);
          midSegs.push([xRim, yRim, xRim + cos * len * 0.72, yRim + sin * len * 0.72]);
          if (env > 0.34) {
            coreSegs.push([xRim, yRim, xRim + cos * len * 0.5, yRim + sin * len * 0.5]);
          }
        }
        lineIdx += 1;
      }

      // Pass 1: Spectrum secondary + agent signature color trailing tear tips
      ctx.beginPath();
      for (let i = 0; i < tailSegs.length; i += 1) {
        const g = tailSegs[i];
        ctx.moveTo(g[0], g[1]);
        ctx.lineTo(g[2], g[3]);
      }
      ctx.strokeStyle = isTinted
        ? `rgba(${palette.secondaryRgb}, ${Math.min(0.85, 0.56 * focusMul * intensity).toFixed(3)})`
        : `rgba(186, 178, 252, ${Math.min(0.75, 0.48 * focusMul * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.strokeStyle = `rgba(${slotRgb}, ${Math.min(0.85, 0.52 * focusMul * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.05;
      ctx.stroke();

      // Pass 2: Bright spectrum / silver-white body
      ctx.beginPath();
      for (let i = 0; i < midSegs.length; i += 1) {
        const g = midSegs[i];
        ctx.moveTo(g[0], g[1]);
        ctx.lineTo(g[2], g[3]);
      }
      ctx.strokeStyle = isTinted
        ? `rgba(${palette.primaryRgb}, ${Math.min(0.95, 0.82 * focusMul * intensity).toFixed(3)})`
        : `rgba(236, 240, 252, ${Math.min(0.95, 0.78 * focusMul * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.45;
      ctx.stroke();

      // Pass 3: Intense pure incandescent jet core near outer rim
      ctx.beginPath();
      for (let i = 0; i < coreSegs.length; i += 1) {
        const g = coreSegs[i];
        ctx.moveTo(g[0], g[1]);
        ctx.lineTo(g[2], g[3]);
      }
      ctx.strokeStyle = `rgba(${palette.coreWhite}, ${Math.min(0.98, 0.94 * focusMul * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.65;
      ctx.stroke();
    }

    // Layer C: High-density torn-edge shard cloud from precomputed this.jetShards (batched per tier)
    const shardBuckets: Record<0 | 1 | 2, Array<[number, number, number, number, number]>> = {
      0: [],
      1: [],
      2: [],
    };
    const slotShardSegs: Map<string, Array<[number, number, number, number]>> = new Map();

    const boundLimit = slotCount > 0 ? Math.floor(this.jetShards.length * 0.75) : 0;
    for (let i = 0; i < this.jetShards.length; i += 1) {
      const sh = this.jetShards[i];
      let angle: number;
      let rStart: number;
      let dashLen: number;
      let lw: number;
      let slotRgb: string | null = null;

      if (i < boundLimit && slotCount > 0) {
        const sSlotIdx = i % slotCount;
        const slot = this.activeSlots[sSlotIdx];
        const bandHalf = Math.max(0.026, slot.halfAngle * 1.12);
        const isPeakSlot = slot.isWorking || slot.impulse > 0.25 || sSlotIdx % 2 === 0;
        const baseRaw = isPeakSlot ? 0.14 + slot.curLenFrac * 0.22 : 0.065 + slot.curLenFrac * 0.11;
        const plumeLen = Math.min(w * 0.27, w * baseRaw);
        const clock = this.beamLerpMap.get(slot.key)?.shardClock ?? this.simTime;
        const life = (sh.s2 + clock * (0.22 + sh.s3 * 0.32)) % 1;
        angle = slot.anchorAngle + (sh.s1 * 2 - 1) * bandHalf * 1.25;
        if (angle < startA || angle > endA) continue;
        rStart = rimOut + plumeLen * 0.46 + Math.pow(life, 1.35) * (w * 0.44);
        dashLen = 10 + sh.s3 * 36 * (0.72 + (1 - life) * 0.45);
        lw = 1.25 + sh.s3 * 0.8;
        if (sh.tier === 2) {
          slotRgb = slot.isBlocked ? palette.roseRgb : slot.accentRgb;
        }
      } else {
        angle = startA + 0.02 + sh.s1 * (endA - startA - 0.04);
        const life = (sh.s2 + this.simTime * (0.18 + sh.s3 * 0.34)) % 1;
        rStart = rimOut + 18 + Math.pow(life, 1.12) * (w * 0.68);
        dashLen = 8 + sh.s3 * 30 * (0.65 + (1 - life) * 0.4);
        lw = 0.9 + sh.s3 * 0.55;
      }

      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const sx0 = cx + cos * rStart;
      const sy0 = cy + sin * rStart;
      if (sx0 > w + 28 || sy0 < -14 || sy0 > heroBottom + 14) continue;
      const sx1 = cx + cos * (rStart + dashLen);
      const sy1 = cy + sin * (rStart + dashLen);

      if (slotRgb && sh.s4 > 0.16) {
        let arr = slotShardSegs.get(slotRgb);
        if (!arr) {
          arr = [];
          slotShardSegs.set(slotRgb, arr);
        }
        arr.push([sx0, sy0, sx1, sy1]);
      } else {
        shardBuckets[sh.tier].push([sx0, sy0, sx1, sy1, lw]);
      }
    }

    // Batch white (tier 0), primary (tier 1), secondary (tier 2), and agent accent shards
    const tierConf: Array<{ tier: 0 | 1 | 2; style: string; width: number }> = [
      { tier: 0, style: `rgba(${palette.coreWhite}, ${Math.min(0.98, 0.86 * intensity).toFixed(3)})`, width: 1.55 },
      {
        tier: 1,
        style: `rgba(${isTinted ? palette.primaryRgb : '184, 192, 212'}, ${Math.min(0.88, (isTinted ? 0.65 : 0.52) * intensity).toFixed(3)})`,
        width: 1.3,
      },
      {
        tier: 2,
        style: `rgba(${isTinted ? palette.secondaryRgb : '190, 184, 255'}, ${Math.min(0.92, (isTinted ? 0.78 : 0.68) * intensity).toFixed(3)})`,
        width: 1.48,
      },
    ];
    for (const tc of tierConf) {
      const segs = shardBuckets[tc.tier];
      if (segs.length === 0) continue;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 1) {
        ctx.moveTo(segs[i][0], segs[i][1]);
        ctx.lineTo(segs[i][2], segs[i][3]);
      }
      ctx.strokeStyle = tc.style;
      ctx.lineWidth = tc.width;
      ctx.stroke();
    }
    for (const [rgb, segs] of slotShardSegs.entries()) {
      if (segs.length === 0) continue;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 1) {
        ctx.moveTo(segs[i][0], segs[i][1]);
        ctx.lineTo(segs[i][2], segs[i][3]);
      }
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.85, 0.68 * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.45;
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawHaloLinkedCards(ctx: CanvasRenderingContext2D, palette: PresetPalette, glowMul: number): void {
    const slots = this.activeSlots;
    if (slots.length === 0) {
      this.floatingCardHits = [];
      return;
    }

    const hitList: FloatingCardHit[] = [];
    const pxOff = this.lastCameraState.panX * 0.2;
    const pyOff = this.lastCameraState.panY * 0.2;
    const glowVis = Math.max(0.42, Math.min(1.85, glowMul));

    ctx.save();
    for (let i = 0; i < slots.length; i += 1) {
      const c = slots[i];
      const rgb = c.accentRgb;
      const midCardY = c.cardY + pyOff + c.cardH * 0.5;
      const cxCard = c.cardX + pxOff + c.cardW * 0.5;

      if (!c.isExiting) {
        hitList.push({
          key: c.key,
          x: c.cardX + pxOff,
          y: c.cardY + pyOff,
          w: c.cardW,
          h: c.cardH,
          agentName: c.agentName,
          taskId: c.taskId,
        });
      }

      const { hasFocus, matched } = this.isSlotSpotlighted(c);
      const isFocused = matched;
      const focusFade = hasFocus ? (matched ? 1 : 0.6) : 1;
      const effOpacity = Math.max(c.isExiting ? 0 : 0.04, Math.min(1, c.cardOpacity * focusFade));

      // 1. Planar 2-stage S-curved fluorescent tether confined strictly within [cardY+7, cardY+cardH-7]
      const g = this.getTetherGeometry(c, this.simTime, pxOff, pyOff);
      const traceTether = (): void => {
        ctx.beginPath();
        ctx.moveTo(g.ax, g.ay);
        ctx.bezierCurveTo(g.cp1x, g.cp1y, g.cp2x, g.cp2y, g.gx, g.entryY);
        if (g.cardX > g.gx) {
          ctx.bezierCurveTo(g.cpAx, g.cpAy, g.cpBx, g.cpBy, g.cardX, g.midY);
        }
      };

      ctx.save();
      ctx.globalAlpha = effOpacity * (c.isExiting ? 0.55 : 1);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Multi-pass additive fluorescent neon glow along the S-curve
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      traceTether();
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.65, (isFocused ? 0.28 : 0.18 + c.dockFlash * 0.14) * glowVis)})`;
      ctx.lineWidth = isFocused ? 9.5 : 7.0;
      ctx.stroke();

      traceTether();
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.9, (isFocused ? 0.55 : 0.42 + c.dockFlash * 0.22) * glowVis)})`;
      ctx.lineWidth = isFocused ? 4.2 : 3.0;
      ctx.stroke();

      // Animated energy spark bead traveling along the sampled S-curve
      if (!c.isExiting) {
        const pts = this.samplePlanarTether(c, this.simTime, pxOff, pyOff);
        if (pts.length > 1) {
          const beadCount = c.dockProgress < 0.96 ? 2 : 1;
          const speed = c.dockProgress < 0.96 ? 1.85 : c.isWorking ? 0.95 : 0.48;
          for (let b = 0; b < beadCount; b += 1) {
            const rawProg = (this.simTime * speed + b * 0.5 + i * 0.23) % 1;
            const prog = c.dockProgress < 0.96 ? 1 - rawProg : rawProg;
            const fIdx = prog * (pts.length - 1);
            const lo = Math.floor(fIdx);
            const hi = Math.min(pts.length - 1, lo + 1);
            const frac = fIdx - lo;
            const bx = pts[lo].x + (pts[hi].x - pts[lo].x) * frac;
            const by = pts[lo].y + (pts[hi].y - pts[lo].y) * frac;

            ctx.fillStyle = `rgba(${rgb}, 0.42)`;
            ctx.beginPath();
            ctx.arc(bx, by, 5.2, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = `rgb(${palette.coreWhite})`;
            ctx.beginPath();
            ctx.arc(bx, by, 2.1, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Luminous halo ring on ring anchor dot
      ctx.fillStyle = `rgba(${rgb}, 0.34)`;
      ctx.beginPath();
      ctx.arc(c.ax, c.ay, isFocused ? 8.2 : 6.0 + c.dockFlash * 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Vivid fluorescent primary fiber + bright filament core
      traceTether();
      ctx.strokeStyle = `rgba(${rgb}, ${isFocused ? 0.98 : 0.88 + c.dockFlash * 0.12})`;
      ctx.lineWidth = isFocused ? 1.85 : 1.45;
      ctx.stroke();

      traceTether();
      ctx.strokeStyle = `rgba(255, 255, 255, ${isFocused ? 0.65 : 0.32})`;
      ctx.lineWidth = 0.72;
      ctx.stroke();

      // Ring anchor point + expanding suction dock ripple
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.beginPath();
      ctx.arc(c.ax, c.ay, isFocused ? 3.8 : 2.8 + c.dockFlash * 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(${palette.coreWhite})`;
      ctx.beginPath();
      ctx.arc(c.ax, c.ay, 1.3, 0, Math.PI * 2);
      ctx.fill();

      if (c.dockFlash > 0.02) {
        const ripR = 4 + (1 - c.dockFlash) * 20;
        ctx.strokeStyle = `rgba(${palette.coreWhite}, ${c.dockFlash * 0.78})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(c.ax, c.ay, ripR, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 2. Dynamic larger floating rounded obsidian card with per-Agent neon edge glow
      ctx.translate(cxCard, midCardY);
      ctx.scale(c.cardScale, c.cardScale);
      const lx = -c.cardW * 0.5;
      const ly = -c.cardH * 0.5;
      const cardR = 8;

      this.traceRoundedRect(ctx, lx, ly, c.cardW, c.cardH, cardR);
      ctx.fillStyle = isFocused ? 'rgba(15, 17, 26, 0.97)' : 'rgba(6, 7, 13, 0.94)';
      ctx.fill();

      ctx.save();
      this.traceRoundedRect(ctx, lx, ly, c.cardW, c.cardH, cardR);
      ctx.clip();

      const cardWash = ctx.createLinearGradient(lx, ly, lx + c.cardW, ly);
      cardWash.addColorStop(0, `rgba(${rgb}, ${isFocused ? 0.16 : 0.08})`);
      cardWash.addColorStop(0.55, `rgba(${rgb}, 0.02)`);
      cardWash.addColorStop(1, 'rgba(6, 7, 13, 0)');
      ctx.fillStyle = cardWash;
      ctx.fillRect(lx, ly, c.cardW, c.cardH);

      ctx.fillStyle = `rgb(${rgb})`;
      ctx.fillRect(lx, ly, 4, c.cardH);
      ctx.restore();

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      this.traceRoundedRect(ctx, lx, ly, c.cardW, c.cardH, cardR);
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.75, (isFocused ? 0.45 : 0.22) * glowVis)})`;
      ctx.lineWidth = isFocused ? 4.4 : 3.4;
      ctx.stroke();
      ctx.restore();

      this.traceRoundedRect(ctx, lx, ly, c.cardW, c.cardH, cardR);
      ctx.strokeStyle = isFocused
        ? `rgb(${palette.coreWhite})`
        : c.dockFlash > 0.2
        ? `rgba(${palette.coreWhite}, ${0.55 + c.dockFlash * 0.45})`
        : `rgba(${rgb}, 0.84)`;
      ctx.lineWidth = isFocused ? 1.55 : 1.15;
      ctx.stroke();

      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.fillText(fitText(ctx, `${c.header} · ${c.statusText}`, c.cardW - 48), lx + 10, ly + 7);

      const eqX = lx + c.cardW - 30;
      const eqY = ly + 16;
      for (let b = 0; b < 5; b += 1) {
        const amp = c.isWorking
          ? 0.3 + 0.7 * Math.abs(Math.sin(this.simTime * (3.6 + c.impulse * 3) + b * 1.1 + i))
          : 0.25 + 0.2 * ((b + i) % 2);
        const bh = Math.round(2 + amp * 8);
        ctx.fillStyle = `rgba(${rgb}, ${c.isWorking ? 0.92 : 0.45})`;
        ctx.fillRect(eqX + b * 4.2, eqY - bh, 2.3, bh);
      }

      const largeCard = c.cardH >= 64;
      ctx.font = `600 ${largeCard ? '11.5px' : '10.5px'} "JetBrains Mono", "Inter", sans-serif`;
      ctx.fillStyle = '#f4f4f6';
      ctx.fillText(fitText(ctx, c.title, c.cardW - 18), lx + 10, ly + (largeCard ? 22 : 20));

      ctx.font = '400 9px "JetBrains Mono", "Inter", sans-serif';
      ctx.fillStyle = 'rgba(164, 164, 180, 0.92)';
      ctx.fillText(fitText(ctx, `▸ ${c.tipText}`, c.cardW - 18), lx + 10, ly + (largeCard ? 41 : 37));

      if (largeCard) {
        const barX = lx + 10;
        const barY = ly + c.cardH - 9;
        const barW = c.cardW - 20;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(barX, barY, barW, 2.5);
        const fillFrac = c.isWorking
          ? 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(this.simTime * 1.4 + i * 1.1))
          : Math.min(0.92, 0.25 + c.curLenFrac * 1.4);
        ctx.fillStyle = `rgba(${rgb}, ${c.isWorking ? 0.88 : 0.58})`;
        ctx.fillRect(barX, barY, barW * fillFrac, 2.5);
      }
      ctx.restore();
    }

    ctx.globalAlpha = 1;
    if (this.totalActiveCandidateCount > slots.length) {
      ctx.font = '500 8.5px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(158, 158, 174, 0.85)';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`+${this.totalActiveCandidateCount - slots.length} MORE ACTIVE`, this.width - 18, (this.opts.cinemaMode ? 0 : 52) + 42);
    }

    ctx.restore();
    this.floatingCardHits = hitList;
  }

  private drawHoveredNodeTooltip(
    ctx: CanvasRenderingContext2D,
    w: number,
    heroTop: number,
    heroBottom: number,
    palette: PresetPalette,
  ): void {
    if (!this.hoveredNodeKey) return;
    const hit = this.hoveredNodeHit;
    if (!hit) return;

    const rgb = hit.accentRgb ?? toneRgb(hit.tone, palette);
    const tipW = hit.isCluster ? 240 : 292;
    const tipH = 44;
    const tx = Math.max(12, Math.min(w * 0.52 - tipW, hit.x + 14));
    const ty = Math.max(heroTop + 10, Math.min(heroBottom - tipH - 10, hit.y - tipH - 8));

    ctx.save();
    this.traceRoundedRect(ctx, tx, ty, tipW, tipH, 6);
    ctx.fillStyle = 'rgba(6, 6, 10, 0.96)';
    ctx.fill();
    ctx.strokeStyle = `rgb(${rgb})`;
    ctx.lineWidth = 1.15;
    ctx.stroke();

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = '600 10px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = '#f4f4f6';
    ctx.fillText(fitText(ctx, `${hit.label} · ${hit.title}`, tipW - 18), tx + 9, ty + 7);

    ctx.font = '500 9px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = `rgb(${rgb})`;
    ctx.fillText(fitText(ctx, hit.statusLabel, tipW - 18), tx + 9, ty + 24);
    ctx.restore();
  }

  private renderAndCompositeBloom(
    mainCtx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    outerR: number,
    w: number,
    h: number,
    heroTop: number,
    heroBottom: number,
    beat: number,
    palette: PresetPalette,
    glowMul: number,
    dimMul: number,
  ): void {
    if (!this.bloomCanvas || !this.bloomCtx) return;
    const bctx = this.bloomCtx;
    const bw = this.bloomW;
    const bh = this.bloomH;
    const sx = bw / Math.max(1, w);
    const sy = bh / Math.max(1, h);

    const isTinted = this.opts.preset !== 'mono';
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, bw, bh);

    bctx.save();
    bctx.scale(sx, sy);
    bctx.beginPath();
    bctx.rect(0, heroTop, w, heroBottom - heroTop);
    bctx.clip();
    this.applyCameraTransform(bctx, 1.0);
    bctx.globalCompositeOperation = 'lighter';

    const rimOut = outerR + 15.5;

    // Wide soft outer halo + crisp inner glow on low-res buffer (bilinear upscale replaces CPU Gaussian filter)
    bctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(0.45, 0.24 + beat * 0.08 + this.rimFlash * 0.18)})`
      : `rgba(220, 230, 255, ${Math.min(0.42, 0.2 + beat * 0.08 + this.rimFlash * 0.18)})`;
    bctx.lineWidth = 22 + this.rimFlash * 8;
    bctx.beginPath();
    bctx.arc(cx, cy, rimOut, -0.62, 0.62);
    bctx.stroke();

    bctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(1, 0.58 + beat * 0.18 + this.rimFlash * 0.42)})`
      : `rgba(244, 246, 255, ${Math.min(1, 0.52 + beat * 0.16 + this.rimFlash * 0.42)})`;
    bctx.lineWidth = 5.5 + this.rimFlash * 2.2;
    bctx.beginPath();
    bctx.arc(cx, cy, rimOut, -0.62, 0.62);
    bctx.stroke();

    // Volumetric wide radial jet bloom cones aligned with rimOut and active slots
    for (const s of this.activeSlots) {
      const baseRaw = s.isWorking || s.impulse > 0.2 ? 0.17 + s.curLenFrac * 0.24 : 0.1 + s.curLenFrac * 0.16;
      const lenPx = Math.min(w * 0.34, w * baseRaw * 1.22);
      const x0 = cx + Math.cos(s.anchorAngle) * rimOut;
      const y0 = cy + Math.sin(s.anchorAngle) * rimOut;
      const x1 = cx + Math.cos(s.anchorAngle) * (rimOut + lenPx);
      const y1 = cy + Math.sin(s.anchorAngle) * (rimOut + lenPx);

      const { hasFocus, matched } = this.isSlotSpotlighted(s);
      const focusMul = hasFocus ? (matched ? 1.32 : 0.34) : 1.0;
      const g = bctx.createLinearGradient(x0, y0, x1, y1);
      g.addColorStop(0, `rgba(${palette.coreWhite}, ${Math.min(0.95, 0.82 * s.curAlpha * focusMul)})`);
      g.addColorStop(
        0.38,
        `rgba(${isTinted ? palette.primaryRgb : s.accentRgb}, ${Math.min(0.82, 0.48 * s.curAlpha * focusMul)})`,
      );
      g.addColorStop(
        0.68,
        `rgba(${isTinted ? palette.secondaryRgb : '190, 184, 255'}, ${Math.min(0.65, 0.38 * s.curAlpha * focusMul)})`,
      );
      g.addColorStop(1, 'rgba(0,0,0,0)');

      bctx.strokeStyle = g;
      bctx.lineWidth = Math.max(14, s.halfAngle * rimOut * 1.28);
      bctx.beginPath();
      bctx.moveTo(x0, y0);
      bctx.lineTo(x1, y1);
      bctx.stroke();
    }

    bctx.restore();

    // Composite low-res bloom onto hero region only (bilinear upscale gives smooth volumetric halo with 0 filter stall)
    const srcY = Math.max(0, Math.floor(heroTop * sy));
    const srcH = Math.max(1, Math.min(bh - srcY, Math.ceil((heroBottom - heroTop) * sy)));
    mainCtx.save();
    mainCtx.globalCompositeOperation = 'lighter';
    mainCtx.globalAlpha = Math.min(0.95, 0.64 * glowMul * dimMul);
    mainCtx.drawImage(this.bloomCanvas, 0, srcY, bw, srcH, 0, heroTop, w, heroBottom - heroTop);
    mainCtx.globalAlpha = 1;
    mainCtx.restore();
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    if (this.staticRenderRafId !== null) {
      cancelAnimationFrame(this.staticRenderRafId);
      this.staticRenderRafId = null;
    }
    this.bandCardHeaderCache.clear();
    this.innerOrbSpriteCache.clear();
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.handleWindowResize);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.canvas.removeEventListener('mousemove', this.handleMouseMove);
    this.canvas.removeEventListener('mouseleave', this.handleMouseLeave);
    this.canvas.removeEventListener('click', this.handleClick);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
    delete (this.canvas as unknown as { __haloDebug?: () => unknown }).__haloDebug;
  }
}
