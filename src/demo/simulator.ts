import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildDemoIssues,
  buildDemoKbDocs,
  buildDemoNodePlan,
  buildDemoPageProgress,
  buildDemoPlanChecks,
  buildDemoReports,
  buildDemoTeam,
  buildDemoTokenUsage,
} from '../core/demoSeed.js';
import { deriveFeatureMatrix, deriveFreshness, derivePaneHealth, derivePipeline } from '../core/derive.js';
import { HubRepository } from '../db/repository.js';
import { startTmpaServer, type TmpaServerHandle } from '../server/http.js';
import type { Language } from '../types.js';

export interface DemoSession {
  dir: string;
  handle: TmpaServerHandle;
  stop: () => Promise<void>;
}

export async function startDemoSimulator(options: {
  port?: number;
  lang?: Language;
  tickMs?: number;
} = {}): Promise<DemoSession> {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-demo-'));
  const repo = HubRepository.init(dir, {
    name: 'TypePoint Mission Demo',
    lang: options.lang ?? 'en',
    verifyMode: 'human',
    runtime: 'mcp',
    goal: 'Ship TypePoint Multi-Agents v0.1 with Sci-Fi HUD & Cross-Agent Review',
  });

  repo.setPlan({
    goal: 'Ship TypePoint Multi-Agents v0.1 with Sci-Fi HUD & Cross-Agent Review',
    milestones: [
      { id: 'm1', title: 'M1 · Core SQLite & MCP', due: '2026-12-03' },
      { id: 'm2', title: 'M2 · Runtime & Adapters', due: '2026-12-10' },
      { id: 'm3', title: 'M3 · Halo HUD & Launch', due: '2026-12-18' },
    ],
    items: [
      { id: 'f1', title: 'SQLite WAL repository & state machine', priority: 'P0', milestone: 'm1', status: 'done' },
      { id: 'f2', title: 'Zero-dependency MCP stdio server', priority: 'P0', milestone: 'm1', status: 'done' },
      { id: 'f3', title: 'herdr + tmux runtime adapters', priority: 'P0', milestone: 'm2', status: 'in_progress' },
      { id: 'f4', title: 'Desktop orchestrator plugins (Antigravity/Claude/Codex)', priority: 'P1', milestone: 'm2', status: 'in_progress' },
      { id: 'f5', title: 'HaloCoreCanvas 60fps light-ring engine', priority: 'P0', milestone: 'm3', status: 'in_progress' },
      { id: 'f6', title: 'Human Focus Queue & TypePoint webhook', priority: 'P0', milestone: 'm3', status: 'in_progress' },
      { id: 'f7', title: 'Time-Travel Replay & TV fullscreen mode', priority: 'P1', milestone: 'm3', status: 'open' },
      { id: 'f8', title: 'ImportBundle v1 for legacy repositories', priority: 'P2', milestone: 'm3', status: 'open' },
    ],
  });

  const team = buildDemoTeam();
  repo.upsertTeam(team);

  const nowSec = Math.round(Date.now() / 1000);
  repo.setActiveController('lead');
  repo.setNodePlan(buildDemoNodePlan());
  for (const ck of Object.values(buildDemoPlanChecks(nowSec))) {
    repo.setPlanCheck(ck.rowId, ck.checked, ck.by);
  }
  repo.upsertIssues(buildDemoIssues());
  repo.upsertKbDocs(buildDemoKbDocs(nowSec));
  repo.upsertReports(buildDemoReports(nowSec));
  repo.setTokenUsage(buildDemoTokenUsage(nowSec));
  repo.upsertPageProgress(buildDemoPageProgress());

  const baseTs = Math.round((Date.now() / 1000) * 10) / 10 - 1200;

  // Task 1: fully completed
  repo.addTask('SQLite WAL repository & state machine', { ts: baseTs, planItemId: 'f1', milestoneId: 'm1', priority: 'P0' });
  repo.recordEvent({ ts: baseTs + 10, who: 'lead', kind: 'dispatch', to: 'be', task: 1, text: 'Build SQLite repository' });
  repo.recordEvent({ ts: baseTs + 20, who: 'be', kind: 'start', task: 1, text: 'Started schema and WAL transactions' });
  repo.recordEvent({ ts: baseTs + 80, who: 'be', kind: 'deliver', task: 1, text: 'All 11 DB tests green', file: 'src/db/repository.ts' });
  repo.recordEvent({ ts: baseTs + 90, who: 'rv', kind: 'review', task: 1, text: 'begin review' });
  repo.recordEvent({ ts: baseTs + 120, who: 'rv', kind: 'review', task: 1, text: 'pass: WAL concurrency verified' });
  const acc1 = repo.recordEvent({ ts: baseTs + 130, who: 'lead', kind: 'accept', task: 1, text: 'Accepted M1 core' });
  if (acc1.verifyItem) repo.submitVerify({ id: acc1.verifyItem.id, decision: 'pass', note: 'Verified clean' });

  // Task 2: currently waiting in human verify queue
  repo.addTask('Zero-dependency MCP stdio server', { ts: baseTs + 200, planItemId: 'f2', milestoneId: 'm1', priority: 'P0', acceptanceCriteria: 'Passes JSON-RPC initialize and tools/call' });
  repo.recordEvent({ ts: baseTs + 210, who: 'lead', kind: 'dispatch', to: 'be', task: 2, text: 'Implement MCP JSON-RPC 2.0 server' });
  repo.recordEvent({ ts: baseTs + 225, who: 'be', kind: 'start', task: 2, text: 'Writing MCP transport' });
  repo.recordEvent({ ts: baseTs + 300, who: 'be', kind: 'deliver', task: 2, text: '11 MCP tools ready', file: 'src/mcp/server.ts' });
  repo.recordEvent({ ts: baseTs + 310, who: 'rv', kind: 'review', task: 2, text: 'begin review' });
  repo.recordEvent({ ts: baseTs + 340, who: 'rv', kind: 'review', task: 2, text: 'pass: framing tests green' });
  repo.recordEvent({ ts: baseTs + 350, who: 'lead', kind: 'accept', task: 2, text: 'Ready for human sign-off' });

  // Task 3: currently in_review
  repo.addTask('HaloCoreCanvas 60fps light-ring engine', { ts: baseTs + 400, planItemId: 'f5', milestoneId: 'm3', priority: 'P0' });
  repo.recordEvent({ ts: baseTs + 410, who: 'lead', kind: 'dispatch', to: 'fe', task: 3, text: 'Build original Canvas 2D Halo engine' });
  repo.recordEvent({ ts: baseTs + 425, who: 'fe', kind: 'start', task: 3, text: 'Rendering sector arcs and pulse beams' });
  repo.recordEvent({ ts: baseTs + 520, who: 'fe', kind: 'deliver', task: 3, text: '60fps ring + hidden-tab pause ready', file: 'web-src/canvas/HaloCoreCanvas.ts' });
  repo.recordEvent({ ts: baseTs + 530, who: 'rv', kind: 'review', task: 3, text: 'begin review' });

  // Task 4: working
  repo.addTask('herdr + tmux runtime adapters', { ts: baseTs + 560, planItemId: 'f3', milestoneId: 'm2', priority: 'P0' });
  repo.recordEvent({ ts: baseTs + 570, who: 'lead', kind: 'dispatch', to: 'ux', task: 4, text: 'Draft EN/ZH docs & onboarding UX' });
  repo.recordEvent({ ts: baseTs + 585, who: 'ux', kind: 'start', task: 4, text: 'Writing architecture diagrams' });

  // Task 5: queued
  repo.addTask('ImportBundle v1 for legacy repositories', { ts: baseTs + 600, planItemId: 'f8', milestoneId: 'm3', priority: 'P2' });

  // High-urgency human decision card
  repo.askHuman({
    title: 'Enable TypePoint Hardware Webhook?',
    summary: 'Route high-urgency verify & blocked alerts to local TypePoint App (127.0.0.1) for ring haptic buzz.',
    sourceAgent: 'lead',
    options: ['Enable', 'Skip'],
    urgency: 'high',
  });

  repo.appendChat({ who: 'lead', to: 'user', text: 'Demo mission control live. Watch the Halo ring animate dispatches, reviews, and verify queue!' });

  const now = Math.round((Date.now() / 1000) * 10) / 10;
  repo.upsertPaneSnapshots([
    { name: 'lead', paneId: null, runtime: 'mcp', kind: 'claude', status: 'idle', interrupted: null, since: now - 30, lastHeartbeatAt: now },
    { name: 'deputy', paneId: null, runtime: 'mcp', kind: 'codex', status: 'working', interrupted: null, since: now - 25, lastHeartbeatAt: now },
    { name: 'be', paneId: 'p12', runtime: 'herdr', kind: 'codex', status: 'idle', interrupted: null, since: now - 90, lastHeartbeatAt: now },
    { name: 'fe', paneId: '%11', runtime: 'tmux', kind: 'codex', status: 'idle', interrupted: null, since: now - 45, lastHeartbeatAt: now },
    { name: 'rt', paneId: '%14', runtime: 'tmux', kind: 'codex', status: 'working', interrupted: null, since: now - 18, lastHeartbeatAt: now },
    { name: 'rv', paneId: '%13', runtime: 'tmux', kind: 'deepseek', status: 'working', interrupted: null, since: now - 20, lastHeartbeatAt: now },
    { name: 'ux', paneId: null, runtime: 'mcp', kind: 'gemini', status: 'working', interrupted: null, since: now - 15, lastHeartbeatAt: now },
  ]);

  repo.close();

  const handle = await startTmpaServer(dir, {
    port: options.port ?? 0,
    demoMode: true,
    watchdogIntervalMs: 0,
  });

  let tickCount = 0;
  const simTimer = setInterval(() => {
    tickCount += 1;
    try {
      const state = handle.repo.getTasks();
      const t3 = state.tasks.find((t) => t.id === 3);
      const t4 = state.tasks.find((t) => t.id === 4);
      const t5 = state.tasks.find((t) => t.id === 5);

      if (tickCount === 1 && t3?.step === 'in_review') {
        handle.repo.recordEvent({ who: 'rv', kind: 'review', task: 3, text: 'pass: canvas 60fps & zero-leak verified' });
      } else if (tickCount === 2 && t3?.step === 'reviewed') {
        handle.repo.recordEvent({ who: 'lead', kind: 'accept', task: 3, text: 'Halo canvas ready for human inspection' });
      } else if (tickCount === 3 && t4?.step === 'working') {
        handle.repo.recordEvent({ who: 'ux', kind: 'progress', task: 4, text: 'Completed bilingual architecture diagrams' });
      } else if (tickCount === 4 && t5?.step === 'queued') {
        handle.repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: 5, text: 'Build dry-run import preview' });
      } else if (tickCount === 5 && t5?.step === 'dispatched') {
        handle.repo.recordEvent({ who: 'fe', kind: 'start', task: 5, text: 'Implementing ImportBundle validator' });
      } else if (tickCount === 6 && t4?.step === 'working') {
        handle.repo.recordEvent({ who: 'ux', kind: 'deliver', task: 4, text: 'Docs & walkthrough ready', file: 'README.md' });
      } else if (tickCount % 5 === 0) {
        handle.repo.recordEvent({ who: 'fe', kind: 'progress', task: t5?.step === 'working' ? 5 : null, text: `Heartbeat check #${tickCount}` });
      }
      const snapshot = handle.repo.getProjectState();
      const events = handle.repo.readEvents(0, 500);
      const nowSec = Date.now() / 1000;
      handle.broadcast('state', {
        ...snapshot,
        events: events.items,
        nextEvent: events.next,
        pipeline: derivePipeline(snapshot.tasks.tasks, snapshot.verifyQueue),
        paneHealth: derivePaneHealth(snapshot.team, snapshot.tasks.tasks, events.items, snapshot.panes, nowSec),
        matrix: deriveFeatureMatrix(snapshot.plan, snapshot.tasks.tasks),
        freshness: deriveFreshness([{ key: 'sqlite', label: 'SQLite', updatedAt: nowSec }], nowSec),
        demo: true,
      });
    } catch {
      // Ignore transient simulation step errors if user interacted concurrently.
    }
  }, options.tickMs ?? 3000);
  simTimer.unref();

  return {
    dir,
    handle,
    async stop() {
      clearInterval(simTimer);
      await handle.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
