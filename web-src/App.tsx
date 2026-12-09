import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { snapshotAt } from '../src/core/derive.js';
import { buildProtoDeepHash, buildTabHash, parseHashRoute } from '../src/core/hashRoute.js';
import {
  computeMilestoneProgress,
  countLiveWorkingSessions,
  isAgentErrored,
  type LiveGitWorktree,
} from '../src/core/homeMetrics.js';
import type {
  ChatAttachment,
  FieldTestCard,
  InboxSource,
  IssueRecord,
  Language,
  PaneHealthRow,
  PrototypeBlockFeedback,
  PrototypeReview,
  PrototypeReviewStatus,
  Task,
  VerifyItem,
} from '../src/types.js';
import { HaloCoreCanvas } from './canvas/HaloCoreCanvas.js';
import { CommandChat } from './components/CommandChat.js';
import { DiagramsView } from './components/DiagramsView.js';
import { DossierDrawer, type DossierEntity } from './components/DossierDrawer.js';
import { GitGraphView } from './components/GitGraphView.js';
import { IssuesView } from './components/IssuesView.js';
import { KnowledgeView } from './components/KnowledgeView.js';
import { MissionView, type HubSubView } from './components/MissionView.js';
import { NodePlanView } from './components/NodePlanView.js';
import { PagesView } from './components/PagesView.js';
import { PlanMatrixView } from './components/PlanMatrixView.js';
import { ReplayBar } from './components/ReplayBar.js';
import { ReportsView } from './components/ReportsView.js';
import { TopBar, type ActiveTab, type TopBarFxConfig } from './components/TopBar.js';
import { TmpaApiClient } from './lib/api.js';
import type { DashboardPayload } from './lib/demoClient.js';
import { localizeDemoPayload } from './lib/demoI18n.js';
import { uiT } from './lib/i18n.js';
import { soundFx } from './lib/soundFx.js';
import { extractTaskOwnerTag, resolveTaskOwner } from './lib/taskLinkage.js';

const LANG_STORAGE_KEY = 'tmpa-lang';
const FX_STORAGE_KEY = 'tmpa-fx';
const ANIM_STORAGE_KEY = 'tmpa-animations';

function readStoredAnimationsEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(ANIM_STORAGE_KEY);
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
    if (raw === '1' || raw === 'true' || raw === 'on') return true;
  } catch {
    // Ignore storage errors in private browsing modes.
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  }
  return true;
}

const DEFAULT_FX: TopBarFxConfig = {
  preset: 'mono',
  glow: 'high',
  speed: 1,
  scanlines: true,
  cameraDrift: true,
};

function readStoredFx(): TopBarFxConfig {
  try {
    const raw = window.localStorage.getItem(FX_STORAGE_KEY);
    if (!raw) return DEFAULT_FX;
    const parsed = JSON.parse(raw) as Partial<TopBarFxConfig>;
    const preset =
      parsed.preset === 'mono' ||
      parsed.preset === 'cyan' ||
      parsed.preset === 'amber' ||
      parsed.preset === 'violet' ||
      parsed.preset === 'crimson'
        ? parsed.preset
        : DEFAULT_FX.preset;
    const glow =
      parsed.glow === 'low' || parsed.glow === 'high' || parsed.glow === 'overdrive'
        ? parsed.glow
        : DEFAULT_FX.glow;
    const speed =
      typeof parsed.speed === 'number' && Number.isFinite(parsed.speed) && parsed.speed >= 0.25 && parsed.speed <= 2.4
        ? parsed.speed
        : DEFAULT_FX.speed;
    return {
      preset,
      glow,
      speed,
      scanlines: typeof parsed.scanlines === 'boolean' ? parsed.scanlines : DEFAULT_FX.scanlines,
      cameraDrift: typeof parsed.cameraDrift === 'boolean' ? parsed.cameraDrift : DEFAULT_FX.cameraDrift,
    };
  } catch {
    return DEFAULT_FX;
  }
}

function readStoredLang(): Language | null {
  try {
    const val = window.localStorage.getItem(LANG_STORAGE_KEY);
    return val === 'zh' || val === 'en' ? val : null;
  } catch {
    return null;
  }
}

export function App() {
  const clientRef = useRef(new TmpaApiClient());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const haloRef = useRef<HaloCoreCanvas | null>(null);
  const lastEventNRef = useRef<number>(0);
  const initialStoredLang = useMemo(() => readStoredLang(), []);
  const hasStoredLangRef = useRef(initialStoredLang !== null);

  const initialRoute = useMemo(
    () => (typeof window !== 'undefined' ? parseHashRoute(window.location.hash) : null),
    [],
  );

  const [data, setData] = useState<DashboardPayload | null>(null);
  const [staticFallback, setStaticFallback] = useState(false);
  const [tab, setTab] = useState<ActiveTab>(initialRoute?.tab ?? 'hub');
  const [subView, setSubView] = useState<HubSubView>('halo');
  const [lang, setLang] = useState<Language>(initialStoredLang ?? 'en');
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [focusedTaskId, setFocusedTaskId] = useState<number | null>(null);
  const [gitWorktrees, setGitWorktrees] = useState<LiveGitWorktree[]>([]);
  const [dossier, setDossier] = useState<DossierEntity | null>(null);
  const [focusPrototypeReviewId, setFocusPrototypeReviewId] = useState<string | null>(initialRoute?.reviewId ?? null);
  const [focusPrototypeFile, setFocusPrototypeFile] = useState<string | null>(initialRoute?.protoFile ?? null);
  const [chatPrefill, setChatPrefill] = useState<{
    text: string;
    seq: number;
    source?: InboxSource;
    contextRef?: string | null;
  } | null>(null);
  const [consoleSeq, setConsoleSeq] = useState(0);
  const [replayTs, setReplayTs] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [railsCollapsed, setRailsCollapsed] = useState(false);
  const [sfxEnabled, setSfxEnabled] = useState(() => soundFx.isEnabled());
  const [bgmEnabled, setBgmEnabled] = useState(() => soundFx.isBgmEnabled());
  const [animationsEnabled, setAnimationsEnabled] = useState<boolean>(() => readStoredAnimationsEnabled());
  const [gitBranch, setGitBranch] = useState<string>('main');
  const [toast, setToast] = useState<string | null>(null);
  const [fx, setFx] = useState<TopBarFxConfig>(() => readStoredFx());

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      if (!parsed) return;
      setTab(parsed.tab);
      if (parsed.tab === 'hub') {
        setSubView('halo');
      }
      if (parsed.protoFile) {
        setFocusPrototypeFile(parsed.protoFile);
      }
      if (parsed.reviewId) {
        setFocusPrototypeReviewId(parsed.reviewId);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.preset = fx.preset;
    try {
      window.localStorage.setItem(FX_STORAGE_KEY, JSON.stringify(fx));
    } catch {
      // Ignore storage errors in private browsing modes.
    }
  }, [fx]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ANIM_STORAGE_KEY, animationsEnabled ? '1' : '0');
    } catch {
      // Ignore storage errors in private browsing modes.
    }
  }, [animationsEnabled]);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage errors in private browsing modes.
    }
  }, [lang]);

  useEffect(() => {
    let stopSse: (() => void) | null = null;
    void clientRef.current.initSession().then(({ payload, isStaticFallback }) => {
      setData(payload);
      if (!hasStoredLangRef.current) {
        setLang(payload.project.lang);
      }
      setStaticFallback(isStaticFallback);
      if (!isStaticFallback) {
        void clientRef.current
          .fetchGitGraph()
          .then((g) => {
            if (g?.main) {
              const trimmed = /^[0-9a-f]{12,40}$/i.test(g.main.trim())
                ? g.main.trim().slice(0, 7)
                : g.main.trim().slice(0, 14);
              setGitBranch(trimmed);
            }
            if (g?.worktrees?.length) {
              const commitBySha = new Map<string, { subject: string; author: string; ts: number }>();
              for (const c of g.commits ?? []) {
                commitBySha.set(c[0], { ts: c[2], author: c[3], subject: c[4] });
                commitBySha.set(c[0].slice(0, 7), { ts: c[2], author: c[3], subject: c[4] });
              }
              setGitWorktrees(
                g.worktrees.map((w) => {
                  const hit = commitBySha.get(w.sha) ?? commitBySha.get(w.sha.slice(0, 7));
                  return {
                    path: w.path,
                    branch: w.branch,
                    sha: w.sha,
                    subject: hit?.subject ?? null,
                    author: hit?.author ?? null,
                    ts: hit?.ts ?? null,
                  };
                }),
              );
            }
          })
          .catch(() => {
            // ignore git optional fallback
          });
        stopSse = clientRef.current.connectSse(
          (nextPayload) =>
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    ...nextPayload,
                    pipeline: nextPayload.pipeline ?? prev.pipeline,
                    paneHealth: nextPayload.paneHealth ?? prev.paneHealth,
                    matrix: nextPayload.matrix ?? prev.matrix,
                    freshness: nextPayload.freshness ?? prev.freshness,
                  }
                : nextPayload,
            ),
          () => {
            // Event bursts trigger live comets via latest events array.
          },
        );
      }
    });
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      stopSse?.();
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  // Keyboard shortcut: H to toggle HUD (unless typing in input/textarea)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      if (e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setHudVisible((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Global Web Audio hover & tactile click sound effects (zero runtime dependencies)
  useEffect(() => {
    const INTERACTIVE_SELECTOR =
      'button, .route-row, .dispatch-item, .tcell.is-clickable, .issue-card-main, .agent-card, .align-row-main, .heat-cell';
    let lastHoveredEl: Element | null = null;

    const unlock = () => soundFx.unlock();
    const onPointerOver = (e: PointerEvent) => {
      const target = e.target as Element | null;
      const hit = target?.closest?.(INTERACTIVE_SELECTOR) ?? null;
      if (hit && hit !== lastHoveredEl) {
        lastHoveredEl = hit;
        soundFx.playHover();
      } else if (!hit) {
        lastHoveredEl = null;
      }
    };
    const onClick = (e: MouseEvent) => {
      soundFx.unlock();
      const target = e.target as Element | null;
      if (target?.closest?.(INTERACTIVE_SELECTOR)) {
        soundFx.playClick();
      }
    };

    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    window.addEventListener('pointerover', onPointerOver, { passive: true });
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      window.removeEventListener('pointerover', onPointerOver);
      window.removeEventListener('click', onClick, true);
    };
  }, []);

  // Keyboard shortcut: Esc from Roster Wall returns to Hub main arc screen
  useEffect(() => {
    if (tab !== 'hub' || subView !== 'roster' || dossier) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      setSubView('halo');
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [tab, subView, dossier]);

  // Mount full-bleed viewport HaloCoreCanvas
  useEffect(() => {
    if (!canvasRef.current) return;
    const handleCanvasSelectAgent = (agentName: string | null) => {
      setSelectedAgent(agentName);
      const cur = displayDataRef.current;
      if (!agentName || !cur) return;
      const agent = cur.paneHealth.find((p) => p.name === agentName);
      if (!agent) return;
      if (agent.currentTaskId != null) {
        const task = cur.tasks.tasks.find((t) => t.id === agent.currentTaskId);
        if (task) {
          setDossier({
            kind: 'task',
            task,
            events: cur.events.filter((e) => e.task === task.id),
          });
          return;
        }
      }
      setDossier({
        kind: 'agent',
        agent,
        tasks: cur.tasks.tasks.filter((t) => t.agent === agent.name && t.step !== 'done'),
        events: cur.events.filter((e) => e.who === agent.name || e.to === agent.name),
      });
    };
    const handleCanvasSelectTask = (taskId: number) => {
      setFocusedTaskId(taskId);
      const cur = displayDataRef.current;
      if (!cur) return;
      const task = cur.tasks.tasks.find((t) => t.id === taskId);
      if (task) {
        setDossier({
          kind: 'task',
          task,
          events: cur.events.filter((e) => e.task === task.id),
        });
      }
    };
    const halo = new HaloCoreCanvas(canvasRef.current, handleCanvasSelectAgent, handleCanvasSelectTask);
    haloRef.current = halo;
    return () => {
      halo.destroy();
      haloRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!playing || !data || data.events.length === 0) return;
    const minTs = data.events[0].ts;
    const maxTs = data.events.at(-1)!.ts;
    const timer = setInterval(() => {
      setReplayTs((prev) => {
        const cur = prev ?? minTs;
        const next = cur + Math.max(2, Math.round((maxTs - minTs) / 40));
        if (next >= maxTs) {
          setPlaying(false);
          return null;
        }
        return next;
      });
    }, 250);
    return () => clearInterval(timer);
  }, [playing, data]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const displayData = useMemo(() => (data ? localizeDemoPayload(data, lang) : null), [data, lang]);
  const displayDataRef = useRef<DashboardPayload | null>(null);
  displayDataRef.current = displayData;

  const replaySnapshot = useMemo(() => {
    if (!displayData || replayTs === null) return null;
    return snapshotAt(displayData, displayData.events, replayTs);
  }, [displayData, replayTs]);

  // Sync telemetry & visual FX options into the full-bleed Canvas
  useEffect(() => {
    const halo = haloRef.current;
    if (!halo || !displayData) return;

    const visibleTasks = replaySnapshot ? replaySnapshot.tasks : displayData.tasks.tasks;
    const doneCount = visibleTasks.filter((t) => t.step === 'done').length;
    const progressRatio = visibleTasks.length ? doneCount / visibleTasks.length : 0;
    const orchestratorName = displayData.team.orchestrator?.name ?? 'lead';

    const agentsForHalo = replaySnapshot
      ? displayData.paneHealth.map((p) => ({
          ...p,
          status: replaySnapshot.paneStatuses[p.name] ?? p.status,
        }))
      : displayData.paneHealth;

    const recentEdges = replaySnapshot
      ? replaySnapshot.activeEdges
      : displayData.events
          .slice(-16)
          .filter((e) => e.kind === 'dispatch' || e.kind === 'deliver' || e.kind === 'review' || e.kind === 'blocked')
          .map((e) => ({
            from: e.who,
            to: e.to ?? orchestratorName,
            kind: e.kind,
            taskId: e.task,
            ts: e.ts,
          }));

    halo.setVisualOptions({
      preset: fx.preset,
      glow: fx.glow,
      speed: fx.speed,
      cameraDrift: fx.cameraDrift && animationsEnabled,
      dimmed: tab !== 'hub' || subView !== 'halo',
      cinemaMode: !hudVisible || railsCollapsed,
      animationsEnabled,
    });

    halo.setData({
      orchestratorName,
      agents: agentsForHalo,
      activeEdges: recentEdges,
      progressRatio,
      selectedAgent,
      lang,
      tasks: visibleTasks,
      planItems: displayData.plan.items,
      issues: displayData.issues,
      recentEvents: displayData.events.slice(-24),
    });
  }, [displayData, replaySnapshot, selectedAgent, fx, tab, subView, lang, hudVisible, railsCollapsed, animationsEnabled]);

  // Trigger live energy comets & ripples on new events
  useEffect(() => {
    const halo = haloRef.current;
    if (!halo || !data || replaySnapshot || data.events.length === 0) return;
    const latest = data.events.at(-1)!;
    if (latest.n <= lastEventNRef.current) return;
    lastEventNRef.current = latest.n;
    const orchestratorName = data.team.orchestrator?.name ?? 'lead';
    halo.pulseBeam(latest.who, latest.to ?? orchestratorName, latest.kind, latest.task);
  }, [data, replaySnapshot]);

  const handleAskLead = (prefillText: string, source?: InboxSource, contextRef?: string | null) => {
    setDossier(null);
    setChatPrefill({ text: prefillText, seq: Date.now(), source, contextRef });
  };

  const handleVerifySubmit = async (id: number, decision: 'pass' | 'reject' | 'skip', note?: string) => {
    soundFx.playConfirm(decision === 'reject' ? 'reject' : 'pass');
    if (staticFallback) {
      setData((prev) => {
        if (!prev) return prev;
        const nextQueue = prev.verifyQueue.map((item) =>
          item.id === id
            ? {
                ...item,
                status: (decision === 'pass' ? 'passed' : decision === 'reject' ? 'rejected' : 'skipped') as typeof item.status,
                note: note ?? null,
              }
            : item,
        );
        return {
          ...prev,
          verifyQueue: nextQueue,
          pipeline: { ...prev.pipeline, you: nextQueue.filter((v) => v.status === 'pending').length },
        };
      });
      showToast(uiT(lang, 'toastVerified'));
      return;
    }
    await clientRef.current.submitVerify(id, decision, note);
    showToast(uiT(lang, 'toastVerified'));
  };

  const handleToggleFieldTestStep = async (cardId: string, stepIndex: number, checked: boolean) => {
    soundFx.playClick();
    // Optimistic update so checkbox feels instantaneous while persisting to SQLite
    setData((prev) => {
      if (!prev?.fieldTestCards) return prev;
      return {
        ...prev,
        fieldTestCards: prev.fieldTestCards.map((c) =>
          c.id === cardId
            ? {
                ...c,
                steps: c.steps.map((s, idx) => (idx === stepIndex ? { ...s, checked } : s)),
              }
            : c,
        ),
      };
    });
    if (!staticFallback) {
      const res = await clientRef.current.toggleFieldTestStep(cardId, stepIndex, checked);
      setData((prev) => {
        if (!prev?.fieldTestCards) return prev;
        return {
          ...prev,
          fieldTestCards: prev.fieldTestCards.map((c) => (c.id === cardId ? res.card : c)),
        };
      });
    }
  };

  const handleSubmitFieldTestResult = async (
    cardId: string,
    decision: 'passed' | 'failed' | 'pending',
    note = '',
  ) => {
    soundFx.playConfirm(decision === 'failed' ? 'reject' : 'pass');
    if (staticFallback) {
      setData((prev) => {
        if (!prev?.fieldTestCards) return prev;
        return {
          ...prev,
          fieldTestCards: prev.fieldTestCards.map((c) =>
            c.id === cardId ? { ...c, status: decision, resultNote: note || null } : c,
          ),
        };
      });
      showToast(uiT(lang, 'toastVerified'));
      return;
    }
    const res = await clientRef.current.submitFieldTestResult(cardId, decision, note);
    setData((prev) => {
      if (!prev?.fieldTestCards) return prev;
      return {
        ...prev,
        fieldTestCards: prev.fieldTestCards.map((c) => (c.id === cardId ? res.card : c)),
      };
    });
    showToast(uiT(lang, 'toastVerified'));
  };

  const openFieldTestDossier = (card: FieldTestCard) => {
    setDossier({ kind: 'fieldTest', card });
  };

  const openVerifyDossier = (item: VerifyItem) => {
    if (!displayData) return;
    const pending = displayData.verifyQueue.filter((v) => v.status === 'pending');
    const idx = Math.max(0, pending.findIndex((v) => v.id === item.id));
    const task = item.taskId != null ? displayData.tasks.tasks.find((t) => t.id === item.taskId) : undefined;
    const relatedEvents = displayData.events.filter(
      (e) =>
        (item.taskId != null && e.task === item.taskId) ||
        (item.sourceAgent != null && (e.who === item.sourceAgent || e.to === item.sourceAgent)),
    );
    setDossier({
      kind: 'verify',
      item,
      task,
      events: relatedEvents,
      queueIndex: idx + 1,
      queueTotal: Math.max(1, pending.length),
    });
  };

  const openTaskDossier = (task: Task) => {
    setDossier({ kind: 'task', task, events: [] });
  };

  const openAgentDossier = (agent: PaneHealthRow) => {
    setDossier({ kind: 'agent', agent, tasks: [], events: [] });
  };

  const openTaskById = (taskId: number) => {
    const found = displayData?.tasks.tasks.find((t) => t.id === taskId);
    if (found) setDossier({ kind: 'task', task: found, events: [] });
  };

  const openKbDocById = (kbDocId: string) => {
    const found = displayData?.kbDocs?.find((d) => d.id === kbDocId);
    if (found) {
      setDossier({ kind: 'kb', doc: found });
    } else {
      setTab('kb');
      setDossier(null);
    }
  };

  const liveDossier: DossierEntity | null = useMemo(() => {
    if (!dossier) return null;
    if (!displayData) return dossier;
    const tasksList = replaySnapshot ? replaySnapshot.tasks : displayData.tasks.tasks;
    const eventsList = displayData.events;
    const panesList = displayData.paneHealth;

    if (dossier.kind === 'agent') {
      const liveAgent = panesList.find((p) => p.name === dossier.agent.name) ?? dossier.agent;
      const active = tasksList.filter(
        (t) =>
          t.step !== 'done' &&
          t.step !== 'queued' &&
          (t.agent === liveAgent.name || (t.step === 'in_review' && t.history.at(-1)?.by === liveAgent.name)),
      );
      const queued = tasksList.filter(
        (t) => t.step === 'queued' && (t.agent ?? extractTaskOwnerTag(t.title, panesList)) === liveAgent.name,
      );
      const done = tasksList.filter(
        (t) => t.step === 'done' && (t.agent ?? extractTaskOwnerTag(t.title, panesList)) === liveAgent.name,
      );
      return {
        kind: 'agent',
        agent: liveAgent,
        tasks: active,
        queuedTasks: queued,
        doneTasks: done,
        events: eventsList.filter((e) => e.who === liveAgent.name || e.to === liveAgent.name),
      };
    }

    if (dossier.kind === 'task') {
      const liveTask = tasksList.find((t) => t.id === dossier.task.id) ?? dossier.task;
      const planItem =
        displayData.plan.items.find(
          (p) =>
            p.id === liveTask.planItemId ||
            p.taskId === liveTask.id ||
            liveTask.externalId === `plan:${p.id}:dev` ||
            liveTask.externalId === `plan:${p.id}:design`,
        ) ?? null;
      const depTasks = (liveTask.dependsOn ?? [])
        .map((id) => tasksList.find((t) => t.id === id))
        .filter((t): t is Task => Boolean(t));
      const ownerName = resolveTaskOwner(liveTask, panesList).name;
      const ownerPane = ownerName ? panesList.find((p) => p.name === ownerName) ?? null : null;
      return {
        kind: 'task',
        task: liveTask,
        events: eventsList.filter((e) => e.task === liveTask.id),
        planItem,
        depTasks,
        ownerPane,
      };
    }

    if (dossier.kind === 'fieldTest') {
      const liveCard = displayData.fieldTestCards?.find((c) => c.id === dossier.card.id) ?? dossier.card;
      return { kind: 'fieldTest', card: liveCard };
    }

    if (dossier.kind === 'verify') {
      const pending = displayData.verifyQueue.filter((v) => v.status === 'pending');
      const liveItem = displayData.verifyQueue.find((v) => v.id === dossier.item.id) ?? dossier.item;
      const idx = Math.max(0, pending.findIndex((v) => v.id === liveItem.id));
      const task = liveItem.taskId != null ? tasksList.find((t) => t.id === liveItem.taskId) : dossier.task;
      const relatedEvents = eventsList.filter(
        (e) =>
          (liveItem.taskId != null && e.task === liveItem.taskId) ||
          (liveItem.sourceAgent != null && (e.who === liveItem.sourceAgent || e.to === liveItem.sourceAgent)),
      );
      return {
        kind: 'verify',
        item: liveItem,
        task,
        events: relatedEvents,
        queueIndex: idx + 1,
        queueTotal: Math.max(1, pending.length),
      };
    }

    if (dossier.kind === 'issue') {
      const liveIssue = displayData.issues?.find((i) => i.id === dossier.issue.id) ?? dossier.issue;
      return { kind: 'issue', issue: liveIssue };
    }

    if (dossier.kind === 'kb') {
      const liveDoc = displayData.kbDocs?.find((d) => d.id === dossier.doc.id) ?? dossier.doc;
      return { kind: 'kb', doc: liveDoc };
    }

    return dossier;
  }, [dossier, displayData, replaySnapshot]);

  const handleTogglePlanCheck = async (rowId: string, checked: boolean) => {
    if (staticFallback) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              planChecks: {
                ...(prev.planChecks ?? {}),
                [rowId]: { rowId, checked, by: 'user', at: Math.round(Date.now() / 1000) },
              },
            }
          : prev,
      );
      showToast(uiT(lang, 'toastCheckSaved'));
      return;
    }
    await clientRef.current.checkPlanRow(rowId, checked, 'user');
    showToast(uiT(lang, 'toastCheckSaved'));
  };

  const handleUpdatePlanGoal = async (goal: string) => {
    if (staticFallback) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              plan: { ...prev.plan, goal },
            }
          : prev,
      );
      showToast(lang === 'zh' ? '项目目标已保存' : 'Project goal saved');
      return;
    }
    await clientRef.current.setPlanGoal(goal);
    setData((prev) => (prev ? { ...prev, plan: { ...prev.plan, goal } } : prev));
    showToast(lang === 'zh' ? '项目目标已保存' : 'Project goal saved');
  };

  const handleSwitchController = async (next: 'lead' | 'deputy') => {
    if (staticFallback) {
      setData((prev) => (prev ? { ...prev, activeController: next } : prev));
      showToast(uiT(lang, 'toastControllerSwitched'));
      return;
    }
    await clientRef.current.setActiveController(next);
    showToast(uiT(lang, 'toastControllerSwitched'));
  };

  const handleSendChat = async (
    text: string,
    attachments: ChatAttachment[],
    to?: string,
    meta?: { source?: InboxSource; contextRef?: string | null; autoReply?: boolean },
  ) => {
    if (staticFallback) {
      setData((prev) =>
        prev
          ? {
              ...prev,
              chat: [
                ...prev.chat,
                { id: prev.chat.length + 1, ts: Date.now() / 1000, who: 'user', to: to ?? 'lead', text, attachments },
              ],
            }
          : prev,
      );
      return;
    }
    await clientRef.current.sendChat(text, attachments, to, meta);
  };

  const handleUpload = staticFallback
    ? undefined
    : async (mime: string, base64Data: string): Promise<ChatAttachment> => {
        const res = await clientRef.current.uploadAttachment(mime, base64Data);
        return { id: res.id, mime: res.mime, size: res.size };
      };

  const handleInspectCommit = async (sha: string, repoId?: string) => {
    if (staticFallback) {
      setDossier({
        kind: 'commit',
        detail: {
          sha,
          author: 'lead',
          date: new Date().toISOString(),
          subject: 'Static demo commit inspection',
          stat: 'M\tweb-src/App.tsx\nM\tsrc/server/http.ts',
          files: ['M\tweb-src/App.tsx', 'M\tsrc/server/http.ts'],
        },
      });
      return;
    }
    const detail = await clientRef.current.fetchGitCommit(sha, repoId);
    if (detail) {
      setDossier({ kind: 'commit', detail });
    }
  };

  const handleCopyMd = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    showToast(uiT(lang, 'toastCopied'));
  };

  const toggleLang = () => {
    setLang((prev) => {
      const next: Language = prev === 'en' ? 'zh' : 'en';
      hasStoredLangRef.current = true;
      try {
        window.localStorage.setItem(LANG_STORAGE_KEY, next);
      } catch {
        // Ignore storage errors in private browsing modes.
      }
      return next;
    });
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen();
    }
  };

  const activePipeline = replaySnapshot ? replaySnapshot.pipeline : displayData?.pipeline;
  const hotIssuesCount =
    displayData?.issues?.filter((i) => !i.closed && (i.severity === 'blocker' || i.severity === 'high')).length ?? 0;
  // D9: Count concurrency strictly from live sessions actually in 'working' status (same source as Deputy Watcher).
  const activeAgentsCount = countLiveWorkingSessions(displayData?.paneHealth ?? []);
  // D24: Only genuine blocked / crashed sessions turn concurrency red; quiet-working sessions stay green.
  const abnormalAgentsCount =
    displayData?.paneHealth.filter(isAgentErrored).length ?? 0;
  const warnAgentsCount = 0;
  const openIssuesTotal = displayData?.issues?.filter((i) => !i.closed).length ?? 0;
  const rawVerifyQueueCount = displayData?.verifyQueue.filter((v) => v.status === 'pending').length ?? 0;
  const pendingFieldCardsCount =
    displayData?.fieldTestCards?.filter((c) => c.status === 'pending' && !c.hidden).length ?? 0;
  const pendingPrototypeReviewsCount =
    displayData?.prototypeReviews?.filter((r) => r.status === 'pending').length ?? 0;
  const verifyPendingCount =
    pendingPrototypeReviewsCount +
    pendingFieldCardsCount +
    (activePipeline ? Math.max(rawVerifyQueueCount, activePipeline.you, activePipeline.verify) : rawVerifyQueueCount);

  const handleCloseIssue = async (payload: {
    id: string;
    note?: string;
    notifyTarget?: string | null;
  }): Promise<{ issue: IssueRecord; inboxId: number | null } | null> => {
    if (staticFallback) return null;
    const res = await clientRef.current.closeIssue(payload);
    if (res?.issue) {
      setData((prev) => {
        if (!prev) return prev;
        const nextIssues = (prev.issues ?? []).map((it) => (it.id === res.issue.id ? res.issue : it));
        return { ...prev, issues: nextIssues };
      });
      soundFx.playClick();
      return { issue: res.issue, inboxId: res.inboxItem?.id ?? null };
    }
    return null;
  };

  const openPrototypeReview = (review: PrototypeReview) => {
    setFocusPrototypeReviewId(review.id);
    const fname = review.filePath.split('/').pop() || review.filePath;
    setFocusPrototypeFile(fname);
    setTab('pages');
    try {
      window.history.replaceState(null, '', buildProtoDeepHash(fname));
    } catch {
      // Ignore history API restrictions
    }
    soundFx.playClick();
  };

  const handleSubmitPrototypeReview = async (payload: {
    id: string;
    status: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    registerIfMissing?: {
      title: string;
      author?: string;
      filePath: string;
      summary?: string;
      deliveredAt?: number;
    };
  }): Promise<PrototypeReview | null> => {
    if (staticFallback) return null;
    const res = await clientRef.current.submitPrototypeReview(payload);
    if (res?.review) {
      setData((prev) => {
        if (!prev) return prev;
        const list = prev.prototypeReviews ?? [];
        const exists = list.some((r) => r.id === res.review.id);
        const nextList = exists
          ? list.map((r) => (r.id === res.review.id ? res.review : r))
          : [res.review, ...list];
        return { ...prev, prototypeReviews: nextList };
      });
      soundFx.playClick();
      return res.review;
    }
    return null;
  };
  const visibleTasksForKpi = replaySnapshot ? replaySnapshot.tasks : displayData?.tasks.tasks ?? [];
  const planItemsForKpi = displayData?.plan.items ?? [];
  const milestonesForKpi = displayData?.plan.milestones ?? [];
  // D8: Resolve current milestone via config/import -> first in_progress -> fallback,
  // and display that current milestone's progress in TopBar ("<title> · <pct>% · <done>/<total>").
  const overallProgressKpi = computeMilestoneProgress(milestonesForKpi, planItemsForKpi, visibleTasksForKpi, {
    currentMilestone: displayData?.plan.currentMilestone ?? null,
    nodePlan: displayData?.nodePlan ?? null,
  });
  const primaryMilestoneKpi = overallProgressKpi.primaryMilestone;
  const doneTasksForKpi = primaryMilestoneKpi ? primaryMilestoneKpi.done : overallProgressKpi.done;
  const totalItemsForKpi = primaryMilestoneKpi ? primaryMilestoneKpi.total : overallProgressKpi.total;
  const deliveryPctKpi = primaryMilestoneKpi ? primaryMilestoneKpi.pct : overallProgressKpi.pct;
  const blockerCountKpi = displayData?.issues?.filter((i) => !i.closed && i.severity === 'blocker').length ?? 0;
  const currentMilestoneKpi = primaryMilestoneKpi?.shortTitle ?? '';
  const currentMilestoneFullKpi = primaryMilestoneKpi?.title ?? '';
  // D12: Keep totalTokens null when no real usage has been reported instead of fabricating numbers.
  const tokTotal = displayData?.tokenUsage?.total;
  const rawTokensSum = tokTotal
    ? tokTotal.input + tokTotal.cacheRead + tokTotal.cacheWrite + tokTotal.output
    : 0;
  const totalTokensKpi: number | null = rawTokensSum > 0 ? rawTokensSum : null;
  const maxConcurrentWorkersKpi = displayData?.project.maxConcurrentWorkers ?? 3;
  const teamAgentsList = displayData
    ? [
        ...(displayData.team.orchestrator ? [displayData.team.orchestrator] : []),
        ...displayData.team.agents,
      ]
    : [];

  return (
    <div class={`halo-stage-root ${hudVisible ? '' : 'hud-hidden'} ${fullscreen ? 'tv-mode' : ''} ${animationsEnabled ? '' : 'animations-off'}`}>
      <canvas ref={canvasRef} class="halo-canvas-viewport" />
      <div class={`halo-scanlines ${fx.scanlines && animationsEnabled ? '' : 'is-off'}`} />
      <div class="halo-vignette" />

      {!displayData || !activePipeline ? (
        <div
          style={{
            position: 'relative',
            zIndex: 20,
            height: '100vh',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--accent-bright)',
            fontFamily: 'var(--font-mono)',
          }}
        >
          {uiT(lang, 'connectingText')}
        </div>
      ) : (
        <>
          {!hudVisible && (
            <button type="button" class="hud-restore-pill" onClick={() => setHudVisible(true)}>
              ◈ {uiT(lang, 'hudShow')}
            </button>
          )}

          <div class="hud-shell">
            <TopBar
              projectName={displayData.project.name}
              runtimeKind={displayData.project.runtime}
              branchName={gitBranch}
              pipeline={activePipeline}
              totalTasks={totalItemsForKpi}
              doneTasks={doneTasksForKpi}
              currentMilestone={currentMilestoneKpi}
              currentMilestoneFull={currentMilestoneFullKpi}
              overallDone={overallProgressKpi.done}
              overallTotal={overallProgressKpi.total}
              overallPct={overallProgressKpi.pct}
              agentCount={displayData.paneHealth.length}
              activeAgents={activeAgentsCount}
              abnormalAgents={abnormalAgentsCount}
              warnAgents={warnAgentsCount}
              maxConcurrentWorkers={maxConcurrentWorkersKpi}
              openIssues={openIssuesTotal}
              blockerCount={blockerCountKpi}
              verifyCount={verifyPendingCount}
              pendingPrototypeCount={pendingPrototypeReviewsCount}
              deliveryPct={deliveryPctKpi}
              hotIssuesCount={hotIssuesCount}
              totalTokens={totalTokensKpi}
              freshness={displayData.freshness}
              bandText={displayData.nodePlan?.band}
              minimalHeader={tab === 'hub' && subView === 'halo'}
              rosterActive={tab === 'hub' && subView === 'roster'}
              onOpenConsole={() => setConsoleSeq((s) => s + 1)}
              onOpenRoster={() => {
                if (tab === 'hub' && subView === 'roster') {
                  setSubView('halo');
                } else {
                  setTab('hub');
                  setSubView('roster');
                }
              }}
              onOpenVerify={() => {
                const pendingProto = displayData.prototypeReviews?.find((r) => r.status === 'pending');
                if (pendingProto) {
                  openPrototypeReview(pendingProto);
                  return;
                }
                const pendingCard = displayData.fieldTestCards?.find((c) => c.status === 'pending' && !c.hidden);
                if (pendingCard) {
                  openFieldTestDossier(pendingCard);
                  return;
                }
                const pending = displayData.verifyQueue.filter((v) => v.status === 'pending');
                if (pending[0]) {
                  openVerifyDossier(pending[0]);
                } else {
                  setTab('hub');
                }
              }}
              sfxEnabled={sfxEnabled}
              onToggleSfx={() => {
                const next = soundFx.toggle();
                setSfxEnabled(next);
                if (next) soundFx.playClick();
              }}
              bgmEnabled={bgmEnabled}
              onToggleBgm={() => {
                const next = soundFx.toggleBgm();
                setBgmEnabled(next);
                soundFx.playClick();
              }}
              animationsEnabled={animationsEnabled}
              onToggleAnimations={() => {
                setAnimationsEnabled((prev) => !prev);
                soundFx.playClick();
              }}
              tab={tab}
              onTab={(nextTab) => {
                setTab(nextTab);
                if (nextTab === 'hub') {
                  setSubView('halo');
                }
                try {
                  if (nextTab !== 'pages' || !window.location.hash.startsWith('#/pages/proto/')) {
                    window.history.replaceState(null, '', buildTabHash(nextTab));
                  }
                } catch {
                  // Ignore history API restrictions
                }
              }}
              lang={lang}
              onToggleLang={toggleLang}
              demo={displayData.demo}
              fullscreen={fullscreen}
              onToggleFullscreen={toggleFullscreen}
              hudVisible={hudVisible}
              onToggleHud={() => setHudVisible((v) => !v)}
              fx={fx}
              onChangeFx={(patch) => setFx((prev) => ({ ...prev, ...patch }))}
            />

            <main class={`hud-main ${tab === 'hub' && subView === 'halo' ? 'is-hub-mono' : ''}`}>
              {tab === 'hub' && (
                <MissionView
                  subView={subView}
                  onChangeSubView={setSubView}
                  railsCollapsed={railsCollapsed}
                  onToggleRails={() => setRailsCollapsed((v) => !v)}
                  pipeline={activePipeline}
                  nodePlan={displayData.nodePlan}
                  planItems={displayData.plan.items}
                  currentMilestoneId={displayData.plan.currentMilestone ?? null}
                  tasks={displayData.tasks.tasks}
                  milestones={displayData.plan.milestones}
                  paneHealth={displayData.paneHealth}
                  verifyQueue={displayData.verifyQueue}
                  fieldTestCards={displayData.fieldTestCards ?? []}
                  prototypeReviews={displayData.prototypeReviews ?? []}
                  events={displayData.events}
                  totalEvents={displayData.totalEvents}
                  latestEventN={displayData.latestEventN}
                  issues={displayData.issues}
                  tokenUsage={displayData.tokenUsage}
                  freshness={displayData.freshness}
                  teamAgents={teamAgentsList}
                  maxConcurrentWorkers={maxConcurrentWorkersKpi}
                  replay={replaySnapshot}
                  playing={playing}
                  replayTs={replayTs}
                  onTogglePlay={() => {
                    if (replayTs === null && displayData.events.length > 0) setReplayTs(displayData.events[0].ts);
                    setPlaying((p) => !p);
                  }}
                  onResetLive={() => {
                    setPlaying(false);
                    setReplayTs(null);
                  }}
                  onOpenConsole={() => setConsoleSeq((s) => s + 1)}
                  onStartGrill={() =>
                    handleAskLead(
                      lang === 'zh'
                        ? '新需求：请帮我从 0 梳理项目需求并进入 grill-me 访谈'
                        : 'New requirement: start grill-me discovery for our initial scope',
                      'chat',
                    )
                  }
                  onJumpTab={setTab}
                  lang={lang}
                  selectedAgent={selectedAgent}
                  onSelectAgent={setSelectedAgent}
                  focusedTaskId={focusedTaskId}
                  onFocusTaskId={setFocusedTaskId}
                  gitWorktrees={gitWorktrees}
                  onOpenTaskDossier={(task) => {
                    setFocusedTaskId(task.id);
                    openTaskDossier(task);
                  }}
                  onOpenAgentDossier={openAgentDossier}
                  onOpenVerifyDossier={openVerifyDossier}
                  onOpenFieldTestDossier={openFieldTestDossier}
                  onOpenPrototypeReview={openPrototypeReview}
                  onVerifySubmit={handleVerifySubmit}
                />
              )}

              {tab === 'plan' && (
                <NodePlanView
                  plan={displayData.plan}
                  tasks={replaySnapshot ? replaySnapshot.tasks : displayData.tasks.tasks}
                  paneHealth={displayData.paneHealth}
                  nodePlan={displayData.nodePlan}
                  planChecks={displayData.planChecks ?? {}}
                  lang={lang}
                  onToggleCheck={handleTogglePlanCheck}
                  onUpdateGoal={handleUpdatePlanGoal}
                  onOpenTaskDossier={openTaskDossier}
                  onOpenAgentDossier={openAgentDossier}
                />
              )}

              {tab === 'features' && (
                <PlanMatrixView
                  plan={displayData.plan}
                  matrix={displayData.matrix}
                  workflowGates={displayData.workflowGates}
                  tasks={replaySnapshot ? replaySnapshot.tasks : displayData.tasks.tasks}
                  paneHealth={displayData.paneHealth}
                  lang={lang}
                  onOpenTaskDossier={openTaskDossier}
                  onOpenAgentDossier={openAgentDossier}
                />
              )}

              {tab === 'issues' && (
                <IssuesView
                  issues={displayData.issues ?? []}
                  teamMembers={displayData.paneHealth.map((p) => p.name)}
                  lang={lang}
                  onInspectIssue={(issue) => setDossier({ kind: 'issue', issue })}
                  onAskLead={(p) => handleAskLead(p, 'issue')}
                  onCloseIssue={handleCloseIssue}
                  onOpenKbDoc={openKbDocById}
                  onOpenTask={openTaskById}
                />
              )}

              {tab === 'kb' && (
                <KnowledgeView
                  docs={displayData.kbDocs ?? []}
                  lang={lang}
                  onInspectDoc={(doc) => setDossier({ kind: 'kb', doc })}
                  onAskLead={(p) => handleAskLead(p, 'kb')}
                />
              )}

              {tab === 'reports' && (
                <ReportsView
                  reports={displayData.reports ?? []}
                  reportsMeta={displayData.reportsMeta}
                  tokenUsage={displayData.tokenUsage}
                  lang={lang}
                  fetchReports={staticFallback ? undefined : (opts) => clientRef.current.fetchReports(opts)}
                  fetchReportDetail={staticFallback ? undefined : (id) => clientRef.current.fetchReportDetail(id)}
                  onCopyMd={handleCopyMd}
                  onAskLead={handleAskLead}
                />
              )}

              {tab === 'pages' && (
                <PagesView
                  pages={displayData.pageProgress ?? []}
                  paneHealth={displayData.paneHealth}
                  prototypeReviews={displayData.prototypeReviews ?? []}
                  initialReviewId={focusPrototypeReviewId}
                  onConsumeInitialReviewId={() => setFocusPrototypeReviewId(null)}
                  initialProtoFile={focusPrototypeFile}
                  onConsumeInitialProtoFile={() => setFocusPrototypeFile(null)}
                  lang={lang}
                  fetchPrototypes={
                    staticFallback
                      ? undefined
                      : () => clientRef.current.fetchDiagrams('prototype')
                  }
                  onSubmitPrototypeReview={staticFallback ? undefined : handleSubmitPrototypeReview}
                />
              )}

              {tab === 'diagrams' && (
                <DiagramsView
                  lang={lang}
                  fetchDiagrams={
                    staticFallback
                      ? async () => ({ items: [], sources: [], configured: false })
                      : () => clientRef.current.fetchDiagrams('diagram')
                  }
                  onRedraw={async (name) => {
                    if (!staticFallback) await clientRef.current.rerenderDiagram(name);
                  }}
                />
              )}

              {tab === 'git' && (
                <GitGraphView
                  lang={lang}
                  fetchGitGraph={staticFallback ? async () => null : (repoId) => clientRef.current.fetchGitGraph(repoId)}
                  onInspectCommit={handleInspectCommit}
                />
              )}
            </main>

            {(tab !== 'hub' || subView !== 'halo' || replayTs !== null) && (
              <ReplayBar
                events={displayData.events}
                replayTs={replayTs}
                onChangeReplayTs={(ts) => {
                  setPlaying(false);
                  setReplayTs(ts);
                }}
                playing={playing}
                onTogglePlay={() => {
                  if (replayTs === null && displayData.events.length > 0) setReplayTs(displayData.events[0].ts);
                  setPlaying((p) => !p);
                }}
                lang={lang}
              />
            )}

            <CommandChat
              messages={displayData.chat}
              inbox={displayData.orchestratorInbox ?? []}
              activeController={displayData.activeController ?? 'lead'}
              orchestratorHasPane={Boolean(displayData.team.orchestrator?.pane)}
              verifyQueue={displayData.verifyQueue}
              hideActionPill={tab === 'hub' && subView === 'halo'}
              hideFab={tab === 'hub' && subView === 'halo'}
              externalOpenSeq={consoleSeq}
              prefill={chatPrefill}
              lang={lang}
              onSwitchController={handleSwitchController}
              onSend={handleSendChat}
              onUpload={handleUpload}
              onCopyPrompt={handleCopyMd}
              onJumpToVerify={() => {
                setTab('hub');
                setSubView('halo');
              }}
            />

            <DossierDrawer
              entity={liveDossier}
              lang={lang}
              onClose={() => setDossier(null)}
              onAskLead={handleAskLead}
              onVerifySubmit={handleVerifySubmit}
              onToggleFieldTestStep={handleToggleFieldTestStep}
              onSubmitFieldTestResult={handleSubmitFieldTestResult}
              onSelectTask={openTaskDossier}
              onSelectAgent={openAgentDossier}
              onSelectTaskId={openTaskById}
              onSelectKbDoc={openKbDocById}
            />

            {toast && <div class="toast">{toast}</div>}
          </div>
        </>
      )}
    </div>
  );
}
