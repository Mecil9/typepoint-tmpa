import type { Event, EventKind, IssueRecord, Language, PaneHealthRow, PlanItem, Task } from '../../src/types.js';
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
  badge: string;
  title: string;
  meta: string;
  step: string;
  tone: 'mint' | 'rose' | 'lavender' | 'white' | 'silver';
  seed: number;
  isActive: boolean;
  isWorking: boolean;
  isBlocked: boolean;
  header: string;
  statusText: string;
  tipText: string;
  priorityWeight: number;
  elapsedSec: number;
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
  };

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
    const context = canvas.getContext('2d', { alpha: true });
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
    for (let i = 0; i < 360; i += 1) {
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
    for (let i = 0; i < 420; i += 1) {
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

    this.updateSize();
    this.currentCy = this.height * 0.345;
    this.bindEvents();
    (this.canvas as unknown as { __haloDebug?: () => unknown }).__haloDebug = () => this.getLayoutSnapshot();
    this.renderFrame(performance.now(), 0);
    if (!this.reducedMotion) {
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
    }>;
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
      })),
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
    if (document.hidden) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      return;
    }
    this.lastFrameMs = performance.now();
    if (!this.reducedMotion && !this.destroyed && this.rafId === null) {
      this.startLoop();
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
    this.lastEmitterPulse = 1.0;
    this.triggerOrchestratorCommand(DEPUTY_RGB);
    // Find nearest pool orb and pull it into absorption
    let bestKey: string | null = null;
    let bestX = -Infinity;
    for (const h of this.innerNodeHits) {
      if (h.state === 'pool' && h.x > bestX) {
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
  };

  private readonly handleClick = (ev: MouseEvent): void => {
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
      this.triggerOrbSqueeze(nHit.key);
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

  private triggerOrbSqueeze(key: string): void {
    const body = this.innerNodeBodies.get(key);
    if (!body || (body.squeezeState !== 'pool' && body.squeezeState !== 'spawning')) return;
    const { cx, cy } = this.lastLayoutGeom;
    body.squeezeState = 'squeezing';
    body.squeezeT = 0;
    body.absorbStartX = body.x;
    body.absorbStartY = body.y;
    const targetSlot = body.targetAgent
      ? this.ringCardSlots.find((s) => s.item.agentName === body.targetAgent && Math.abs(s.angle) <= 0.55)
      : undefined;
    body.squeezeAngle = targetSlot
      ? targetSlot.angle
      : Math.max(-0.52, Math.min(0.52, Math.atan2(body.y - cy, body.x - cx)));
  }

  private updateSize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(320, Math.round(rect.width || window.innerWidth));
    this.height = Math.max(240, Math.round(rect.height || window.innerHeight));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    if (this.bloomCanvas) {
      this.bloomW = Math.max(240, Math.round(this.width * 0.42));
      this.bloomH = Math.max(160, Math.round(this.height * 0.42));
      this.bloomCanvas.width = this.bloomW;
      this.bloomCanvas.height = this.bloomH;
    }

    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
    }
  }

  public setData(next: HaloData): void {
    const sig = (next.tasks ?? []).map((t) => `${t.id}:${t.step}:${t.agent ?? ''}`).join('|');
    if (this.prevTaskSignature && sig !== this.prevTaskSignature) {
      // Any task transition energizes the ring automatically so the team looks alive!
      this.ringKineticBoost = Math.min(2.4, this.ringKineticBoost + 1.05);
      this.rimFlash = Math.min(1.1, this.rimFlash + 0.55);
      const prevParts = new Map(this.prevTaskSignature.split('|').map((s) => {
        const [id, step] = s.split(':');
        return [id, step];
      }));
      for (const t of next.tasks ?? []) {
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
    this.data = next;
    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
    }
  }

  public setVisualOptions(next: Partial<HaloVisualOptions>): void {
    this.opts = { ...this.opts, ...next };
    if (this.reducedMotion) {
      this.renderFrame(performance.now(), 0);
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
  }

  private startLoop(): void {
    const step = (now: number): void => {
      if (this.destroyed) return;
      const rawDt = Math.max(0, Math.min(0.05, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      this.renderFrame(now, rawDt);
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  private updateKinematics(dt: number): { beat: number; surge: number; workingRatio: number; effDt: number } {
    const baseSpeed = Math.max(0.25, Math.min(2.4, this.opts.speed ?? 1));
    const dimSpeed = this.opts.dimmed ? 0.3 : 1.0;
    const effDt = dt * baseSpeed * dimSpeed;

    // Real-time Team Busy Ratio controls ambient ring motion + bar activity
    const workingCount = this.data.agents.filter((a) => a.status === 'working').length;
    const workingRatio = this.data.agents.length === 0 ? 0 : workingCount / this.data.agents.length;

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

  private resolveHierarchy(): {
    orchestrator: PaneHealthRow | null;
    deputy: PaneHealthRow | null;
    workers: PaneHealthRow[];
  } {
    const orchName = this.data.orchestratorName || 'lead';
    const agents = this.data.agents ?? [];
    let orchestrator: PaneHealthRow | null = null;
    let deputy: PaneHealthRow | null = null;
    const workers: PaneHealthRow[] = [];
    for (const ag of agents) {
      if (!orchestrator && isOrchestratorAgent(ag, orchName)) {
        orchestrator = ag;
      } else if (!deputy && isDeputyAgent(ag, orchName)) {
        deputy = ag;
      } else {
        workers.push(ag);
      }
    }
    return {
      orchestrator,
      deputy,
      workers: workers.length > 0 ? workers : agents,
    };
  }

  private buildRingItems(): RingSlotItem[] {
    const lang = this.data.lang ?? 'en';
    const tasks = this.data.tasks ?? [];
    const { orchestrator, deputy, workers } = this.resolveHierarchy();
    const recentEvents = this.data.recentEvents ?? [];
    const nowSec = Date.now() / 1000;
    const items: RingSlotItem[] = [];
    this.agentColorMap.clear();
    this.taskColorMap.clear();
    this.agentColorMap.set(orchestrator?.name ?? (this.data.orchestratorName || 'lead'), ORCHESTRATOR_RGB);
    if (deputy) {
      this.agentColorMap.set(deputy.name, DEPUTY_RGB);
    }

    // Extract latest Agent -> Agent handoffs from active edges + recent events
    const latestOutgoing = new Map<string, { to: string; kind: EventKind; taskId?: number | string | null }>();
    const latestIncoming = new Map<string, { from: string; kind: EventKind; taskId?: number | string | null }>();
    for (const edge of this.data.activeEdges ?? []) {
      if (edge.from && edge.to && edge.from !== edge.to) {
        latestOutgoing.set(edge.from, { to: edge.to, kind: edge.kind, taskId: edge.taskId });
        latestIncoming.set(edge.to, { from: edge.from, kind: edge.kind, taskId: edge.taskId });
      }
    }
    for (const ev of recentEvents) {
      if (ev.who && ev.to && ev.who !== ev.to) {
        latestOutgoing.set(ev.who, { to: ev.to, kind: ev.kind, taskId: ev.task });
        latestIncoming.set(ev.to, { from: ev.who, kind: ev.kind, taskId: ev.task });
      }
    }

    if (workers.length > 0) {
      for (let agIdx = 0; agIdx < workers.length; agIdx += 1) {
        const ag = workers[agIdx];
        const accentRgb = resolveAgentAccentRgb(agIdx, ag.name);
        this.agentColorMap.set(ag.name, accentRgb);
        const task = ag.currentTaskId != null ? tasks.find((t) => t.id === ag.currentTaskId) : undefined;
        if (task?.id != null) {
          this.taskColorMap.set(task.id, accentRgb);
        }
        const abs = this.absorbedTaskByAgent.get(ag.name);
        const absMatchesTask = Boolean(abs && (!task || abs.label === `#${task.id}`));
        const useAbs = Boolean(abs && absMatchesTask && (ag.status !== 'working' || this.simTime - abs.at < 14));
        const outEdge = latestOutgoing.get(ag.name);
        const inEdge = latestIncoming.get(ag.name);

        const isBlocked = ag.status === 'blocked' || ag.quietLevel === 'bad' || task?.step === 'blocked';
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

        const matchingEvts = recentEvents.filter((e) => e.who === ag.name || (task && e.task === task.id));
        const matchEvt = matchingEvts.at(-1);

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
        const step =
          task?.step ??
          (ag.status === 'working' || useAbs ? 'working' : ag.status === 'blocked' ? 'blocked' : 'queued');

        items.push({
          key: `ag-${ag.name}`,
          taskId: task?.id ?? ag.currentTaskId ?? undefined,
          agentName: ag.name,
          idLabel: `${(ag.kind ?? 'agent').toUpperCase()} · ${ag.runtime.toUpperCase()}${ag.paneId ? ` · ${ag.paneId}` : ''}`,
          badge,
          title: `@${ag.name} · ${ag.role}`,
          meta: handoffMeta,
          step,
          tone,
          seed: hashSeed(ag.name) * 10 + 1.7,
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
          priorityWeight: task?.priority === 'P0' || (task?.history.length ?? 0) >= 4 ? 0 : task?.priority === 'P2' ? 2 : ag.status === 'working' || useAbs ? 1 : 2,
          elapsedSec: task ? Math.max(5, nowSec - task.since) : Math.max(15, ((ag.quietMinutes ?? 0) + 1) * 45),
          evtCount: matchingEvts.length,
          accentRgb,
        });
      }
      return items;
    }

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
      const matchingEvts = recentEvents.filter((e) => e.task === t.id);
      const matchEvt = matchingEvts.at(-1);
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
        isActive: t.step !== 'done' && t.step !== 'queued',
        isWorking: t.step === 'working',
        isBlocked: t.step === 'blocked',
        header: `#${t.id} · ${t.priority}`,
        statusText: uiStep(lang, t.step),
        tipText: matchEvt?.text ?? t.acceptanceCriteria ?? (t.milestoneId ?? 'PLAN'),
        priorityWeight: t.priority === 'P0' ? 0 : t.priority === 'P2' ? 2 : 1,
        elapsedSec: Math.max(5, nowSec - t.since),
        evtCount: matchingEvts.length,
        accentRgb,
      });
    }
    return items;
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
    const items = this.buildRingItems();
    const { midR, slotSpan } = this.getBandCardMetrics(innerR, outerR);

    const startA = -0.78;
    const endA = 0.78;
    const baseIdx = Math.floor(this.ringScrollOffset);
    const scrollFrac = this.ringScrollOffset - baseIdx;
    const totalSlots = Math.ceil((endA - startA) / slotSpan) + 3;

    const ringSlots: RingCardSlot[] = [];
    if (items.length > 0) {
      for (let s = -3; s <= totalSlots; s += 1) {
        const a = startA + (s + scrollFrac) * slotSpan;
        if (a < startA - 0.14 || a > endA + 0.14) continue;
        const slotId = s - baseIdx;
        const itemIdx = ((slotId % items.length) + items.length) % items.length;
        const cycle = Math.floor(slotId / items.length);
        const item = items[itemIdx];
        const stableKey = `${item.key}@${cycle}`;
        ringSlots.push({
          slotId,
          item,
          angle: a,
          ax: cx + Math.cos(a) * (outerR + 9.5),
          ay: cy + Math.sin(a) * (outerR + 9.5),
          sx: cx + Math.cos(a) * midR,
          sy: cy + Math.sin(a) * midR,
          cycle,
          stableKey,
        });
      }
    }
    this.ringCardSlots = ringSlots;

    const activeRingSlots = ringSlots.filter(
      (rs) =>
        (rs.item.isActive || items.length <= 4) &&
        rs.ay >= heroTop - 42 &&
        rs.ay <= heroBottom + 42,
    );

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

    this.totalActiveCandidateCount = items.filter((it) => it.isActive).length;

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

      const targetLen =
        item.step === 'done'
          ? 0.04
          : Math.min(
              0.46,
              Math.max(0.14, 0.15 + 0.11 * Math.log10(1 + item.elapsedSec / 12) + Math.min(0.08, item.evtCount * 0.014)),
            ) +
            impulse * 0.13;
      const targetAlpha = item.isWorking ? 0.94 : 0.66;
      const shardSpeed = item.isWorking ? 1.35 + impulse * 0.85 : item.isBlocked ? 0.95 : 0.42;

      const prevBeam = this.beamLerpMap.get(bodyKey) ?? {
        len: targetLen * 0.82,
        alpha: targetAlpha,
        shardClock: hashSeed(bodyKey) * 10,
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

      const seed = hashSeed(bodyKey);
      let body = this.bubbleBodies.get(bodyKey);
      if (!body) {
        const popFromRing = this.initialSpawnDone;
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
        body.meta = {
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
        };
      }
      activeBodies.push(body);
    }

    // Release ("吸出") cards that left the ring window
    for (const [k, b] of this.bubbleBodies.entries()) {
      if (!activeKeys.has(k)) {
        b.exiting = true;
      }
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
    const safeDt = dt === 0 ? 0.016 : Math.min(0.05, dt);
    const subSteps = 2;
    const hDt = safeDt / subSteps;
    const isScrolling = Math.abs(this.manualScrollVel) > 0.15 || this.draggingRing;

    for (let step = 0; step < subSteps; step += 1) {
      for (const b of activeBodies) {
        const dxTarget = b.targetX - b.x;
        const dyTarget = b.targetY - b.y;
        const kX = b.hasDocked ? 24 : 28;
        const kY = isScrolling ? 62 : 36;

        let fx = dxTarget * kX;
        let fy = dyTarget * kY;

        // Underwater gentle buoyant float
        fx += Math.sin(this.simTime * 1.15 + b.phase) * 14;
        fy += Math.cos(this.simTime * 0.92 + b.phase * 1.3) * 8;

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

      // Pairwise soft underwater bubble repulsion
      for (let i = 0; i < activeBodies.length; i += 1) {
        const a = activeBodies[i];
        const acx = a.x + a.w * 0.5;
        const acy = a.y + a.h * 0.5;
        for (let j = i + 1; j < activeBodies.length; j += 1) {
          const b = activeBodies[j];
          const bcx = b.x + b.w * 0.5;
          const bcy = b.y + b.h * 0.5;
          const minDX = (a.w + b.w) * 0.5 + 22;
          const minDY = (a.h + b.h) * 0.5 + 16;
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

      const damp = Math.exp(-hDt * 7.4);
      for (const b of activeBodies) {
        b.vx *= damp;
        b.vy *= damp;
        b.x += b.vx * hDt;
        b.y += b.vy * hDt;
      }
    }

    // Strict monotonic order-preserving planar solver:
    // 1) Sort top-to-bottom strictly by ring anchor ay so tether order NEVER inverts.
    // 2) Clamp settled cards strictly right of the card-free tether gutter [ax, gutterX].
    // 3) Pack every card into an exclusive disjoint horizontal band (minGapY = 14) so S-curves NEVER cross cards or lines.
    activeBodies.sort((a, b) => a.ay - b.ay);

    // 2) Clamp active cards strictly right of the card-free tether gutter [ax, gutterX] so S-curves stay 100% planar.
    // 3) Pack every card into an exclusive disjoint horizontal band (minGapY = 14) so S-curves NEVER cross cards or lines.
    activeBodies.sort((a, b) => a.ay - b.ay);

    for (const b of activeBodies) {
      const floorX = b.ejectT < 1 ? b.gutterX + 6 : b.minX;
      b.x = Math.max(floorX, Math.min(b.maxX, b.x));
      // Keep top-edge cards clear of the top-right BGM/SFX/Views/Console corner bar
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

      // Gently re-center total pack offset around anchor targets while preserving strict disjoint bands
      let totalShift = 0;
      for (const b of activeBodies) {
        totalShift += b.y - b.targetY;
      }
      const meanShift = totalShift / activeBodies.length;
      if (Math.abs(meanShift) > 1) {
        for (const b of activeBodies) {
          b.y -= meanShift * 0.55;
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

  private isSlotSpotlighted(slot: ActiveBeamSlot): { hasFocus: boolean; matched: boolean } {
    let focusedAgent: string | null = null;
    let focusedTaskId: number | undefined;

    if (this.hoveredFloatingKey) {
      const fHit = this.floatingCardHits.find((h) => h.key === this.hoveredFloatingKey);
      if (fHit) {
        focusedAgent = fHit.agentName;
        focusedTaskId = fHit.taskId;
      }
    } else if (this.hoveredBandKey) {
      const bHit = this.bandCardHits.find((h) => h.key === this.hoveredBandKey);
      if (bHit) {
        focusedAgent = bHit.agentName ?? null;
        focusedTaskId = bHit.taskId;
      }
    } else if (this.hoveredNodeKey) {
      const nHit = this.innerNodeHits.find((h) => h.key === this.hoveredNodeKey);
      if (nHit) focusedTaskId = nHit.taskId;
    } else if (this.data.selectedAgent) {
      focusedAgent = this.data.selectedAgent;
    }

    const hasFocus = focusedAgent !== null || focusedTaskId !== undefined;
    if (!hasFocus) return { hasFocus: false, matched: false };

    const matched =
      (focusedTaskId !== undefined && slot.taskId === focusedTaskId) ||
      (focusedAgent !== null && slot.agentName === focusedAgent);
    return { hasFocus, matched };
  }

  private renderFrame(_nowMs: number, dt: number): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const palette = PRESET_PALETTES[this.opts.preset] ?? PRESET_PALETTES.mono;
    const glowMul = this.opts.glow === 'overdrive' ? 1.85 : this.opts.glow === 'low' ? 0.35 : 1.0;
    const dimMul = this.opts.dimmed ? 0.15 : 1.0;

    const { beat, surge, workingRatio, effDt } = this.updateKinematics(dt);

    ctx.clearRect(0, 0, w, h);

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
    this.drawDeputyPatrolBackdrop(ctx, cx, cy, innerR, heroTop, heroBottom, palette, glowMul, dimMul);
    const { orchR, depX, depY, depW, depH, emitX, emitY } = this.lastLayoutControllerGeom;

    const { workers } = this.resolveHierarchy();
    const tasks = this.data.tasks ?? [];
    const workerByLower = new Map<string, string>();
    for (const wItem of workers) {
      workerByLower.set(wItem.name.toLowerCase(), wItem.name);
    }
    const taskByPlanId = new Map<string, Task>();
    for (const t of tasks) {
      if (t.planItemId) taskByPlanId.set(t.planItemId, t);
    }
    const resolveNodeOwner = (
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
      const tagRe = /\[([a-zA-Z0-9_-]+)\]|@([a-zA-Z0-9_-]+)/g;
      let match: RegExpExecArray | null;
      while ((match = tagRe.exec(title)) !== null) {
        const candidate = (match[1] ?? match[2] ?? '').toLowerCase();
        const hit = workerByLower.get(candidate);
        if (hit) return hit;
      }
      return null;
    };

    const linkedPlanIds = new Set(tasks.map((t) => t.planItemId).filter(Boolean));
    const extraPlanItems = (this.data.planItems ?? []).filter((p) => !linkedPlanIds.has(p.id));
    const openIssues = (this.data.issues ?? []).filter((iss) => !iss.closed);
    const lang = this.data.lang ?? 'en';
    const neutralRgb = '156, 166, 184';

    type RawNode = {
      key: string;
      label: string;
      subTag: string;
      title: string;
      statusLabel: string;
      tone: InnerNodeHit['tone'];
      accentRgb?: string;
      targetAgent: string | null;
      priorityRank: number; // 0 = P0, 1 = P1, 2 = P2
      waiting: boolean;
      taskId?: number;
      milestoneId?: string | null;
      active: boolean;
    };

    const nodes: RawNode[] = [];
    for (const t of tasks) {
      const tone: InnerNodeHit['tone'] =
        t.step === 'working' || t.step === 'dispatched'
          ? 'mint'
          : t.step === 'verify' || t.step === 'blocked'
          ? 'rose'
          : t.step === 'in_review' || t.step === 'reviewed' || t.step === 'delivered' || t.step === 'accepted'
          ? 'lavender'
          : t.step === 'done'
          ? 'white'
          : 'silver';
      const targetAgent = resolveNodeOwner(t.agent, t.title, t.planItemId);
      const priRank = t.priority === 'P0' ? 0 : t.priority === 'P1' ? 1 : 2;
      const accentRgb =
        (targetAgent && this.agentColorMap.get(targetAgent)) ||
        this.taskColorMap.get(t.id) ||
        (tone === 'silver' ? neutralRgb : fluorescentRgb(tone));
      nodes.push({
        key: `t-${t.id}`,
        label: `#${t.id}`,
        subTag: t.step === 'queued' ? (lang === 'zh' ? '待办' : 'QUEUE') : t.priority,
        title: t.title,
        statusLabel: `${uiStep(lang, t.step)} · ${targetAgent ? `@${targetAgent}` : t.priority}`,
        tone,
        accentRgb,
        targetAgent,
        priorityRank: priRank,
        waiting: t.step === 'queued' || t.step === 'blocked' || t.step === 'verify' || t.step === 'working',
        taskId: t.id,
        milestoneId: t.milestoneId,
        active: t.step === 'working' || t.step === 'verify' || t.step === 'in_review',
      });
    }
    for (const p of extraPlanItems) {
      const tone: InnerNodeHit['tone'] =
        p.status === 'done' ? 'white' : p.status === 'in_progress' ? 'mint' : 'lavender';
      const targetAgent = resolveNodeOwner(null, p.title, p.id);
      const priRank = p.priority === 'P0' ? 0 : p.priority === 'P1' ? 1 : 2;
      const accentRgb =
        (targetAgent && this.agentColorMap.get(targetAgent)) ||
        (tone === 'lavender' ? neutralRgb : fluorescentRgb(tone));
      nodes.push({
        key: `p-${p.id}`,
        label: p.id.toUpperCase(),
        subTag: p.priority,
        title: p.title,
        statusLabel: `${p.status} · ${targetAgent ? `@${targetAgent}` : p.priority}`,
        tone,
        accentRgb,
        targetAgent,
        priorityRank: priRank,
        waiting: p.status !== 'done',
        milestoneId: p.milestone,
        active: p.status === 'in_progress',
      });
    }
    for (const iss of openIssues.slice(0, 6)) {
      const isUrgent = iss.severity === 'blocker' || iss.severity === 'high';
      const idStr = String(iss.id);
      const targetAgent = resolveNodeOwner(iss.owner, iss.title);
      const tone: InnerNodeHit['tone'] = isUrgent ? 'rose' : 'silver';
      const accentRgb =
        (targetAgent && this.agentColorMap.get(targetAgent)) ||
        (isUrgent ? palette.roseRgb : neutralRgb);
      nodes.push({
        key: `iss-${iss.id}`,
        label: idStr.startsWith('ISS') ? idStr : `I-${idStr}`,
        subTag: isUrgent ? 'HIGH' : 'ISS',
        title: iss.title,
        statusLabel: `${iss.severity.toUpperCase()} · ${targetAgent ? `@${targetAgent}` : 'OPEN'}`,
        tone,
        accentRgb,
        targetAgent,
        priorityRank: isUrgent ? 0 : 1,
        waiting: true,
        active: false,
      });
    }

    const total = nodes.length;
    const nextHits: InnerNodeHit[] = [];
    const pressures: Array<{ angle: number; strength: number; tone: InnerNodeHit['tone']; accentRgb?: string }> = [];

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

      const baseScale = total <= 14 ? 1.0 : total <= 26 ? 0.8 : 0.62;
      const anySqueezing = Array.from(this.innerNodeBodies.values()).some((b) => b.squeezeState === 'squeezing');
      if (!anySqueezing && !this.opts.dimmed && this.simTime - this.lastAutoSqueezeTime >= 3.4) {
        let bestKey: string | null = null;
        let bestScore = -Infinity;
        for (const nd of nodes) {
          if (!nd.waiting || !nd.targetAgent) continue;
          const b = this.innerNodeBodies.get(nd.key);
          if (!b || b.squeezeState !== 'pool') continue;
          const visibleSlot = this.ringCardSlots.find(
            (s) => s.item.agentName === nd.targetAgent && Math.abs(s.angle) <= 0.48,
          );
          if (!visibleSlot) continue;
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

      const poolEntries: Array<{ nd: RawNode; body: InnerNodeBody; orbR: number }> = [];

      for (let i = 0; i < total; i += 1) {
        const nd = nodes[i];
        const priR = nd.priorityRank === 0 ? 22 : nd.priorityRank === 1 ? 18 : 15;
        const orbR = Math.max(10, Math.round(priR * baseScale));
        const seedA = hashSeed(`oa-${nd.key}`);
        const seedR = hashSeed(`or-${nd.key}`);
        const visibleTargetSlot = nd.targetAgent
          ? this.ringCardSlots.find((s) => s.item.agentName === nd.targetAgent && Math.abs(s.angle) <= 0.56)
          : undefined;
        const baseSlotAngle = -maxSpanA + ((i + 0.5) / total) * (maxSpanA * 2) + (seedA - 0.5) * 0.08;
        const restAngle = visibleTargetSlot
          ? Math.max(-maxSpanA, Math.min(maxSpanA, visibleTargetSlot.angle + (seedA - 0.5) * 0.16))
          : baseSlotAngle;
        const restWallOffset = 14 + orbR + (nd.priorityRank * 22 + seedR * 36) * baseScale;
        const targetR = Math.max(Math.abs(cx) + orchR + orbR + 24, innerR - restWallOffset);

        let body = this.innerNodeBodies.get(nd.key);
        if (!body) {
          const spawnY = Math.max(minY + orbR, Math.min(maxY - orbR, cy + Math.sin(restAngle) * targetR));
          const initialPoolX = Math.max(emitX + orbR + 18, cx + Math.cos(restAngle) * targetR);
          body = {
            x: this.initialSpawnDone ? emitX + 4 : initialPoolX,
            y: this.initialSpawnDone ? emitY + (seedA - 0.5) * 16 : spawnY,
            vx: 190 + seedA * 80,
            vy: Math.sin(restAngle) * 140,
            r: orbR,
            phase: seedA * Math.PI * 2,
            squeezeState: this.initialSpawnDone ? 'spawning' : 'pool',
            spawnT: this.initialSpawnDone ? 0 : 1,
            squeezeT: 0,
            squeezeAngle: restAngle,
            targetAgent: nd.targetAgent,
            absorbStartX: initialPoolX,
            absorbStartY: spawnY,
            cooldownT: 0,
          };
          this.innerNodeBodies.set(nd.key, body);
          if (this.initialSpawnDone) {
            this.lastEmitterPulse = Math.max(this.lastEmitterPulse, 0.85);
          }
        }
        body.r = orbR;
        body.targetAgent = nd.targetAgent;

        if (body.squeezeState === 'spawning') {
          body.spawnT = Math.min(1, body.spawnT + safeDt / 0.42);
          body.x += body.vx * safeDt;
          body.y += body.vy * safeDt;
          body.y = Math.max(minY + orbR, Math.min(maxY - orbR, body.y));
          if (body.spawnT >= 1) {
            body.squeezeState = 'pool';
          }
          nextHits.push({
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
          });
          continue;
        }

        if (body.squeezeState === 'squeezing') {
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
          }

          nextHits.push({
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
          });
          pressures.push({ angle: targetAng, strength: 1.0, tone: nd.tone, accentRgb: nd.accentRgb });
          continue;
        }

        // Pool orb: continuous outward radial pressure pushing against the inner rim wall toward matching worker sector
        const curDx = body.x - cx;
        const curDy = body.y - cy;
        const curR = Math.max(10, Math.hypot(curDx, curDy));
        const curAng = Math.atan2(curDy, curDx);
        const ux = curDx / curR;
        const uy = curDy / curR;

        const maxWallR = innerR - orbR - 22;
        const pressureStrength = nd.waiting ? 34 : 20;
        const targetPullR = Math.min(maxWallR, targetR + 22);
        const radialErr = targetPullR - curR;
        let fx = ux * (radialErr * 8.5 + pressureStrength);
        let fy = uy * (radialErr * 8.5 + pressureStrength);

        const scrollWaveA = Math.sin(this.ringScrollOffset * 0.45 + body.phase) * 0.05;
        const targetAng = Math.max(-maxSpanA, Math.min(maxSpanA, restAngle + scrollWaveA));
        const angErr = targetAng - curAng;
        const tx = -uy;
        const ty = ux;
        const tangForce = angErr * curR * 6.5;
        fx += tx * tangForce + Math.sin(this.simTime * 1.4 + body.phase) * 26;
        fy += ty * tangForce + Math.cos(this.simTime * 1.15 + body.phase * 1.3) * 22;

        // Cursor water-stirring inside the inner cavity (mapped into unified 1.0x camera space)
        if (this.pointerActive && this.hoveredNodeKey !== nd.key) {
          const innerPtr = this.screenToWorld(this.pointerPxX, this.pointerPxY, 1.0);
          if (innerPtr.x < cx + innerR) {
            const mdx = body.x - innerPtr.x;
            const mdy = body.y - innerPtr.y;
            const md = Math.hypot(mdx, mdy);
            if (md > 1 && md < 105) {
              const pForce = (1 - md / 105) * 460;
              fx += (mdx / md) * pForce;
              fy += (mdy / md) * pForce;
            }
          }
        }

        body.vx = (body.vx + fx * safeDt) * Math.exp(-safeDt * 5.8);
        body.vy = (body.vy + fy * safeDt) * Math.exp(-safeDt * 5.8);
        body.x += body.vx * safeDt;
        body.y += body.vy * safeDt;
        poolEntries.push({ nd, body, orbR });
      }

      // 6-pass elastic collision clamping against Orchestrator semicircle, Deputy pod, sibling orbs & inner wall
      const clampOrb = (body: InnerNodeBody, orbR: number) => {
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

      for (let iter = 0; iter < 6; iter += 1) {
        for (let i = 0; i < poolEntries.length; i += 1) {
          const a = poolEntries[i];
          for (let j = i + 1; j < poolEntries.length; j += 1) {
            const b = poolEntries[j];
            const minSep = a.orbR + b.orbR + 6;
            const dx = a.body.x - b.body.x;
            const dy = a.body.y - b.body.y;
            const d = Math.hypot(dx, dy);
            if (d < minSep) {
              const ux = d > 0.01 ? dx / d : 0;
              const uy = d > 0.01 ? dy / d : i % 2 === 0 ? 1 : -1;
              const overlap = minSep - d;
              a.body.x += ux * overlap * 0.5;
              a.body.y += uy * overlap * 0.5;
              b.body.x -= ux * overlap * 0.5;
              b.body.y -= uy * overlap * 0.5;
            }
          }
          clampOrb(a.body, a.orbR);
        }
      }

      for (const { nd, body, orbR } of poolEntries) {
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
        nextHits.push({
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
        });
      }

      // Render soft-fluorescent glowing glass task bubbles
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

        const glowPulse =
          (isHovered ? 1.42 : h.squeezing ? 1.5 : 0.85 + 0.18 * Math.sin(this.simTime * 2.1 + (body?.phase ?? i))) *
          Math.max(0.45, Math.min(1.85, glowMul));

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(h.x, h.y);
        if (drawAng !== 0) ctx.rotate(drawAng);
        ctx.scale(sx, sy);

        // 1. Wide multi-stop bioluminescent fluorescent bloom aura
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const auraR = h.r * (isHovered ? 2.65 : h.squeezing ? 2.8 : 2.25);
        const auraGrad = ctx.createRadialGradient(0, 0, h.r * 0.3, 0, 0, auraR);
        auraGrad.addColorStop(0, `rgba(${fRgb}, ${Math.min(0.85, 0.36 * glowPulse)})`);
        auraGrad.addColorStop(0.45, `rgba(${fRgb}, ${Math.min(0.45, 0.15 * glowPulse)})`);
        auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = auraGrad;
        ctx.beginPath();
        ctx.arc(0, 0, auraR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Outer ambient pulse ring on active / hovered /urgent orbs
        if (isHovered || h.squeezing || h.tone === 'mint' || h.tone === 'rose') {
          const haloR = h.r + (isHovered ? 6.5 : 3.2 + beat * 1.8);
          ctx.strokeStyle = `rgba(${fRgb}, ${Math.min(0.95, (isHovered ? 0.95 : 0.45) * Math.max(0.5, glowMul) * dimMul)})`;
          ctx.lineWidth = isHovered ? 1.45 : 0.95;
          ctx.beginPath();
          ctx.arc(0, 0, haloR, 0, Math.PI * 2);
          ctx.stroke();
        }

        // 2. Luminous translucent fluorescent glass sphere body
        const orbGrad = ctx.createRadialGradient(-h.r * 0.28, -h.r * 0.28, h.r * 0.08, 0, 0, h.r);
        orbGrad.addColorStop(0, `rgba(${palette.coreWhite}, ${isHovered ? 0.5 : 0.34})`);
        orbGrad.addColorStop(0.48, `rgba(${fRgb}, ${isHovered ? 0.44 : 0.34})`);
        orbGrad.addColorStop(0.88, 'rgba(10, 14, 22, 0.86)');
        orbGrad.addColorStop(1, `rgba(${fRgb}, 0.82)`);

        ctx.fillStyle = orbGrad;
        ctx.beginPath();
        ctx.arc(0, 0, h.r, 0, Math.PI * 2);
        ctx.fill();

        // Crisp glowing glass rim
        ctx.strokeStyle = isHovered ? `rgb(${palette.coreWhite})` : `rgba(${fRgb}, 0.95)`;
        ctx.lineWidth = isHovered ? 1.6 : 1.25;
        ctx.stroke();

        // Specular crescent highlight on top-left
        ctx.strokeStyle = `rgba(${palette.coreWhite}, ${isHovered ? 0.92 : 0.65})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(3, h.r - 2.6), -Math.PI * 0.85, -Math.PI * 0.38);
        ctx.stroke();

        // Crisp ID & micro priority/status label inside the glowing sphere
        if (h.r >= 13 || isHovered) {
          ctx.rotate(-drawAng);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const showSub = h.r >= 17;
          ctx.font = `700 ${h.r >= 20 ? '9.5px' : '8.5px'} "JetBrains Mono", monospace`;
          ctx.fillStyle = '#ffffff';
          ctx.fillText(h.label, 0, showSub ? -3.5 : 0);
          if (showSub) {
            ctx.font = '600 6.8px "JetBrains Mono", monospace';
            ctx.fillStyle = `rgba(${fRgb}, 0.96)`;
            ctx.fillText(h.subTag, 0, 6.2);
          }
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
      ctx.fillText(`TODO BUBBLES · ${total} · ${uiT(lang, 'scrollRingHint')}`, 14, heroBottom - 8);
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

    // 3. Restrained, ultra-thin radar energy waves masked cleanly outside Orchestrator semicircle
    ctx.save();
    ctx.beginPath();
    ctx.rect(-140, heroTop, Math.max(340, cx + innerR + 140), cavH);
    ctx.arc(0, cy, orchR + 8, -Math.PI * 0.5, Math.PI * 0.5, false);
    ctx.lineTo(-140, cy + orchR + 8);
    ctx.lineTo(-140, cy - orchR - 8);
    ctx.closePath();
    ctx.clip('evenodd');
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
    const { orchestrator, deputy, workers } = this.resolveHierarchy();
    const { orchR, depX, depY, depW, depH, emitX, emitY } = this.lastLayoutControllerGeom;

    // Periodic ambient Orchestrator -> Deputy command pulse every ~3.8s
    if (!this.opts.dimmed && this.simTime - this.lastCommandPulseTime >= 3.8) {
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
      });

      const rgb = item.accentRgb;

      // 1. Rounded curved annular sector fill + clipped interior content
      ctx.save();
      ctx.globalAlpha = dimMul > 0.3 ? 1 : 0.35;
      this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
      ctx.fillStyle = isHovered ? 'rgba(18, 20, 30, 0.98)' : 'rgba(8, 9, 15, 0.94)';
      ctx.fill();

      ctx.save();
      this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
      ctx.clip();

      // Subtle restrained interior wash
      const washGrad = ctx.createLinearGradient(
        cx + Math.cos(aStartIn) * rIn,
        cy + Math.sin(aStartIn) * rIn,
        cx + Math.cos(aEndOut) * rOut,
        cy + Math.sin(aEndOut) * rOut,
      );
      washGrad.addColorStop(0, `rgba(${rgb}, ${isHovered ? 0.12 : 0.05})`);
      washGrad.addColorStop(1, 'rgba(6, 7, 12, 0)');
      ctx.fillStyle = washGrad;
      ctx.fillRect(cx - rOut - 20, cy - rOut - 20, (rOut + 20) * 2, (rOut + 20) * 2);

      // Slim precision colored seam accent along upper radial edge
      ctx.strokeStyle = `rgb(${rgb})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(aStartIn) * rIn, cy + Math.sin(aStartIn) * rIn);
      ctx.lineTo(cx + Math.cos(aStartOut) * rOut, cy + Math.sin(aStartOut) * rOut);
      ctx.stroke();

      // Local content box fitted inside inner-arc chord so no text touches slanted/curved edges
      ctx.translate(slot.sx, slot.sy);
      ctx.rotate(a);

      const x0 = -radialW * 0.5 + 11;
      const contentW = radialW - 22;
      const innerChordH = rIn * (aEndIn - aStartIn);
      const yTop = -innerChordH * 0.5 + 7;
      const contentH = innerChordH - 13;

      // 4 crisp 3px L-bracket instrument corner fiducials
      ctx.strokeStyle = `rgba(${rgb}, 0.55)`;
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(x0 - 3, yTop + 2);
      ctx.lineTo(x0 - 3, yTop - 1);
      ctx.lineTo(x0, yTop - 1);
      ctx.moveTo(x0 + contentW, yTop - 1);
      ctx.lineTo(x0 + contentW + 3, yTop - 1);
      ctx.lineTo(x0 + contentW + 3, yTop + 2);
      ctx.moveTo(x0 - 3, yTop + contentH - 2);
      ctx.lineTo(x0 - 3, yTop + contentH + 1);
      ctx.lineTo(x0, yTop + contentH + 1);
      ctx.moveTo(x0 + contentW, yTop + contentH + 1);
      ctx.lineTo(x0 + contentW + 3, yTop + contentH + 1);
      ctx.lineTo(x0 + contentW + 3, yTop + contentH - 2);
      ctx.stroke();

      ctx.font = '600 8px "JetBrains Mono", monospace';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(156, 156, 172, 0.92)';
      ctx.fillText(item.idLabel, x0, yTop);

      ctx.textAlign = 'right';
      ctx.fillStyle = `rgb(${rgb})`;
      ctx.fillText(item.badge, x0 + contentW, yTop);

      ctx.textAlign = 'left';
      ctx.font = '600 10.5px "JetBrains Mono", "Inter", sans-serif';
      ctx.fillStyle = '#f4f4f6';
      ctx.fillText(fitText(ctx, item.title, contentW), x0, yTop + 14);

      ctx.font = '500 8.5px "JetBrains Mono", "Inter", sans-serif';
      ctx.fillStyle = `rgba(${rgb}, 0.88)`;
      ctx.fillText(fitText(ctx, item.meta, contentW), x0, yTop + 29);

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
          const v = 0.18 + 0.82 * hashSeed(`wb-${item.key}-${c}-${(tick + c) % 11}`);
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
            const v = hashSeed(`hm-${item.key}-${r}-${c}-${(tick + c + r) % 9}`);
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
          const val = 0.18 + 0.68 * hashSeed(`osc-${item.key}-${p}-${(tick + p) % 13}`);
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
            const sLen = 4 + hashSeed(`df-${item.key}-${r}-${seg}`) * (leftW * 0.24);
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
          const baseH = hashSeed(`rb-${item.key}-${b}`);
          const pulse = hashSeed(`rj-${item.key}-${b}-${(tick + b * 2) % 11}`);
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
        for (let c = 0; c < cols; c += 1) {
          for (let r = 0; r < rows; r += 1) {
            const isScan = c === scanCol;
            ctx.fillStyle = isScan
              ? `rgba(${rgb}, 0.88)`
              : (c + r) % 3 === 0
              ? 'rgba(244, 244, 248, 0.42)'
              : 'rgba(156, 156, 172, 0.16)';
            ctx.fillRect(chartX + 3 + c * cellW, chartY + 3 + r * cellH, 2.2, 2.2);
          }
        }
      }

      ctx.restore();

      // 2. Refined precision instrument sector outline + restrained glow
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.65, (isHovered ? 0.36 : item.isActive ? 0.16 : 0.08) * Math.max(0.5, glowMul))})`;
      ctx.lineWidth = isHovered ? 2.6 : 1.5;
      ctx.stroke();
      ctx.restore();

      this.traceRoundedSectorPath(ctx, cx, cy, rIn, rOut, aStartIn, aEndIn, aStartOut, aEndOut, 5);
      ctx.strokeStyle = isHovered ? `rgb(${palette.coreWhite})` : `rgba(${rgb}, ${item.isActive ? 0.74 : 0.44})`;
      ctx.lineWidth = isHovered ? 1.4 : 0.95;
      ctx.stroke();

      ctx.restore();
    }
    ctx.restore(); // release sector clip so handoff arcs render cleanly in [innerR, rIn] track

    // Draw glowing Agent-to-Agent handoff flow arcs strictly inside the [innerR, rIn] inner track
    const visibleByAgent = new Map<string, RingCardSlot>();
    for (const slot of this.ringCardSlots) {
      if (slot.angle < startA || slot.angle > endA || !slot.item.agentName) continue;
      if (!visibleByAgent.has(slot.item.agentName)) {
        visibleByAgent.set(slot.item.agentName, slot);
      }
    }

    const drawnHandoffs = new Set<string>();
    const flowEdges: Array<{ from: string; to: string; kind: EventKind }> = [];
    for (let eIdx = (this.data.recentEvents?.length ?? 0) - 1; eIdx >= 0; eIdx -= 1) {
      const ev = this.data.recentEvents![eIdx];
      if (!ev.who || !ev.to || ev.who === ev.to) continue;
      const pairKey = `${ev.who}->${ev.to}`;
      if (drawnHandoffs.has(pairKey)) continue;
      if (visibleByAgent.has(ev.who) && visibleByAgent.has(ev.to)) {
        drawnHandoffs.add(pairKey);
        flowEdges.push({ from: ev.who, to: ev.to, kind: ev.kind });
        if (flowEdges.length >= 3) break;
      }
    }
    if (flowEdges.length === 0) {
      for (const ed of this.data.activeEdges ?? []) {
        if (!ed.from || !ed.to || ed.from === ed.to) continue;
        const pairKey = `${ed.from}->${ed.to}`;
        if (drawnHandoffs.has(pairKey)) continue;
        if (visibleByAgent.has(ed.from) && visibleByAgent.has(ed.to)) {
          drawnHandoffs.add(pairKey);
          flowEdges.push({ from: ed.from, to: ed.to, kind: ed.kind });
          if (flowEdges.length >= 3) break;
        }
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

    // 2. Inner precision vernier gear-scale ticks ([innerR - 15, innerR])
    const inStep = 0.0031;
    const inPhase = this.gearPhase % inStep;
    const tickIn = Math.floor(this.simTime * 6.0);
    ctx.lineWidth = 1.2;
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

      const h1 = hashSeed(`rim-i-${idx}`);
      const h2 = hashSeed(`rim-it-${idx}-${(tickIn + idx) % 13}`);
      const spec = Math.min(1, 0.22 + 0.48 * h1 + 0.24 * h2 + workingRatio * 0.14 + beat * 0.08 + pressureBoost * 0.35);
      const barLen = isMajor ? 12.8 : 5.2 + spec * 7.2;
      const useAccent = pressureRgb && pressureBoost > 0.24;
      const rgb = useAccent ? pressureRgb! : isMajor ? majorTickRgb : minorTickRgb;
      const alpha = (isMajor ? 0.88 : 0.42 + spec * 0.38) * Math.min(1.25, Math.max(0.55, glowMul)) * dimMul;

      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.98, alpha)})`;
      ctx.beginPath();
      ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
      ctx.lineTo(cx + cos * (innerR - barLen), cy + sin * (innerR - barLen));
      ctx.stroke();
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

    // 3. Outer precision vernier gear-scale ticks ([outerR, outerR + 15])
    const outStep = 0.0028;
    const outPhase = (-this.gearPhase * 0.85) % outStep;
    const tickOut = Math.floor(this.simTime * 6.5);
    ctx.lineWidth = 1.2;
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

      const h1 = hashSeed(`rim-o-${idx}`);
      const h2 = hashSeed(`rim-ot-${idx}-${(tickOut + idx) % 15}`);
      const spec = Math.min(1, 0.24 + 0.44 * h1 + 0.22 * h2 + slotBoost * 0.42 + surge * 0.14);
      const barLen = isMajor ? 13.0 : 5.4 + spec * 7.2;
      const useAccent = nearestSlotRgb && slotBoost > 0.28;
      const rgb = useAccent ? nearestSlotRgb! : isMajor ? majorTickRgb : minorTickRgb;
      const alpha = (isMajor ? 0.92 : 0.44 + spec * 0.4 + this.rimFlash * 0.2) * Math.min(1.25, Math.max(0.55, glowMul)) * dimMul;

      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.strokeStyle = `rgba(${rgb}, ${Math.min(0.98, alpha)})`;
      ctx.beginPath();
      ctx.moveTo(cx + cos * outerR, cy + sin * outerR);
      ctx.lineTo(cx + cos * (outerR + barLen), cy + sin * (outerR + barLen));
      ctx.stroke();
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
    const curtainStep = 0.0044;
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
    const hit = this.innerNodeHits.find((n) => n.key === this.hoveredNodeKey);
    if (!hit) return;

    const rgb = hit.accentRgb ?? toneRgb(hit.tone, palette);
    const tipW = 240;
    const tipH = 42;
    const tx = Math.max(12, Math.min(w * 0.45 - tipW, hit.x + 12));
    const ty = Math.max(heroTop + 10, Math.min(heroBottom - tipH - 10, hit.y - tipH - 8));

    ctx.save();
    this.traceRoundedRect(ctx, tx, ty, tipW, tipH, 6);
    ctx.fillStyle = 'rgba(6, 6, 10, 0.96)';
    ctx.fill();
    ctx.strokeStyle = `rgb(${rgb})`;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = '600 9.5px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = '#f4f4f6';
    ctx.fillText(fitText(ctx, `${hit.label} · ${hit.title}`, tipW - 16), tx + 8, ty + 7);

    ctx.font = '500 8.5px "JetBrains Mono", "Inter", sans-serif';
    ctx.fillStyle = `rgb(${rgb})`;
    ctx.fillText(fitText(ctx, hit.statusLabel, tipW - 16), tx + 8, ty + 23);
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

    bctx.strokeStyle = isTinted
      ? `rgba(${palette.primaryRgb}, ${Math.min(1, 0.58 + beat * 0.18 + this.rimFlash * 0.42)})`
      : `rgba(244, 246, 255, ${Math.min(1, 0.52 + beat * 0.16 + this.rimFlash * 0.42)})`;
    bctx.lineWidth = 3.6 + this.rimFlash * 1.6;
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

    mainCtx.save();
    mainCtx.globalCompositeOperation = 'lighter';

    mainCtx.filter = 'blur(5px)';
    mainCtx.globalAlpha = Math.min(0.95, 0.42 * glowMul * dimMul);
    mainCtx.drawImage(this.bloomCanvas, 0, 0, w, h);

    mainCtx.filter = 'blur(16px)';
    mainCtx.globalAlpha = Math.min(0.85, 0.3 * glowMul * dimMul);
    mainCtx.drawImage(this.bloomCanvas, 0, 0, w, h);

    mainCtx.filter = 'blur(32px)';
    mainCtx.globalAlpha = Math.min(0.65, 0.16 * glowMul * dimMul);
    mainCtx.drawImage(this.bloomCanvas, 0, 0, w, h);

    mainCtx.filter = 'none';
    mainCtx.globalAlpha = 1;
    mainCtx.restore();
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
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
