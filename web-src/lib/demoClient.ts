import {
  buildDemoIssues,
  buildDemoKbDocs,
  buildDemoNodePlan,
  buildDemoPageProgress,
  buildDemoPlanChecks,
  buildDemoReports,
  buildDemoTeam,
  buildDemoTokenUsage,
} from '../../src/core/demoSeed.js';
import { deriveFeatureMatrix, deriveFreshness, derivePaneHealth, derivePipeline } from '../../src/core/derive.js';
import type { Event, ProjectState, WorkflowGatesReport } from '../../src/types.js';

export interface DashboardPayload extends ProjectState {
  events: Event[];
  nextEvent: number;
  totalEvents?: number;
  latestEventN?: number;
  reportsMeta?: { total: number; countsByKind: Record<string, number> };
  pipeline: ReturnType<typeof derivePipeline>;
  paneHealth: ReturnType<typeof derivePaneHealth>;
  matrix: ReturnType<typeof deriveFeatureMatrix>;
  workflowGates?: WorkflowGatesReport;
  freshness: ReturnType<typeof deriveFreshness>;
  demo: boolean;
}

export function createStaticDemoPayload(): DashboardPayload {
  const now = Math.round((Date.now() / 1000) * 10) / 10;
  const base = now - 900;

  const state: ProjectState = {
    project: {
      id: 'default',
      name: 'TypePoint Multi-Agents Demo',
      lang: 'en',
      verifyMode: 'human',
      runtime: 'mcp',
      importSources: [],
      notifications: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    plan: {
      goal: 'Orchestrate Claude, Codex, DeepSeek & Gemini via MCP + tmux/herdr',
      milestones: [
        { id: 'm1', title: 'M1 · Core SQLite & MCP', due: '2026-12-03' },
        { id: 'm2', title: 'M2 · Runtime & Plugins', due: '2026-12-10' },
        { id: 'm3', title: 'M3 · Halo HUD & Launch', due: '2026-12-18' },
      ],
      items: [
        { id: 'f1', externalId: null, kind: 'feature', title: 'SQLite WAL state machine', priority: 'P0', milestone: 'm1', source: 'src/db/repository.ts', acceptanceCriteria: null, status: 'done', taskId: 1 },
        { id: 'f2', externalId: null, kind: 'feature', title: 'Zero-dep MCP JSON-RPC Server', priority: 'P0', milestone: 'm1', source: 'src/mcp/server.ts', acceptanceCriteria: null, status: 'in_progress', taskId: 2 },
        { id: 'f3', externalId: null, kind: 'feature', title: 'tmux & herdr runtime adapters', priority: 'P0', milestone: 'm2', source: 'src/runtime/', acceptanceCriteria: null, status: 'in_progress', taskId: 3 },
        { id: 'f4', externalId: null, kind: 'feature', title: 'HaloCoreCanvas 60fps light ring', priority: 'P0', milestone: 'm3', source: 'web-src/canvas/HaloCoreCanvas.ts', acceptanceCriteria: null, status: 'done', taskId: 4 },
      ],
    },
    team: buildDemoTeam(),
    activeController: 'lead',
    nodePlan: buildDemoNodePlan(),
    planChecks: buildDemoPlanChecks(now),
    issues: buildDemoIssues(),
    kbDocs: buildDemoKbDocs(now),
    reports: buildDemoReports(now),
    tokenUsage: buildDemoTokenUsage(now),
    pageProgress: buildDemoPageProgress(),
    tasks: {
      next: 5,
      tasks: [
        {
          id: 1, title: 'SQLite WAL state machine', agent: 'be', step: 'done', since: base + 120, planItemId: 'f1', milestoneId: 'm1', priority: 'P0', acceptanceCriteria: null, externalId: null,
          history: [{ ts: base, step: 'queued', by: null }, { ts: base + 20, step: 'dispatched', by: 'lead' }, { ts: base + 30, step: 'working', by: 'be' }, { ts: base + 120, step: 'done', by: 'lead' }],
        },
        {
          id: 2, title: 'Zero-dep MCP JSON-RPC Server', agent: 'be', step: 'verify', since: base + 360, planItemId: 'f2', milestoneId: 'm1', priority: 'P0', acceptanceCriteria: '11 tools verified over stdio', externalId: null,
          history: [{ ts: base + 200, step: 'queued', by: null }, { ts: base + 220, step: 'dispatched', by: 'lead' }, { ts: base + 240, step: 'working', by: 'be' }, { ts: base + 320, step: 'in_review', by: 'rv' }, { ts: base + 360, step: 'verify', by: 'lead' }],
        },
        {
          id: 3, title: 'tmux & herdr runtime adapters', agent: 'fe', step: 'in_review', since: base + 520, planItemId: 'f3', milestoneId: 'm2', priority: 'P0', acceptanceCriteria: null, externalId: null,
          history: [{ ts: base + 400, step: 'queued', by: null }, { ts: base + 420, step: 'dispatched', by: 'lead' }, { ts: base + 450, step: 'working', by: 'fe' }, { ts: base + 520, step: 'in_review', by: 'rv' }],
        },
        {
          id: 4, title: 'HaloCoreCanvas 60fps light ring', agent: 'ux', step: 'working', since: base + 600, planItemId: 'f4', milestoneId: 'm3', priority: 'P1', acceptanceCriteria: null, externalId: null,
          history: [{ ts: base + 580, step: 'queued', by: null }, { ts: base + 590, step: 'dispatched', by: 'lead' }, { ts: base + 600, step: 'working', by: 'ux' }],
        },
      ],
    },
    verifyQueue: [
      {
        id: 1,
        taskId: 2,
        kind: 'verify',
        title: 'Task #2: Zero-dep MCP JSON-RPC Server',
        summary: 'All 11 MCP tools passed stdio framing & SQLite concurrency tests.',
        sourceAgent: 'be',
        options: ['Pass', 'Reject'],
        urgency: 'high',
        status: 'pending',
        note: null,
        attachments: [],
        createdAt: base + 360,
        resolvedAt: null,
        resolvedBy: null,
      },
    ],
    panes: [
      { name: 'lead', paneId: null, runtime: 'mcp', kind: 'claude', status: 'idle', interrupted: null, since: now - 30, lastHeartbeatAt: now },
      { name: 'deputy', paneId: null, runtime: 'mcp', kind: 'codex', status: 'working', interrupted: null, since: now - 25, lastHeartbeatAt: now },
      { name: 'be', paneId: 'p12', runtime: 'herdr', kind: 'codex', status: 'idle', interrupted: null, since: now - 25, lastHeartbeatAt: now },
      { name: 'fe', paneId: '%11', runtime: 'tmux', kind: 'codex', status: 'idle', interrupted: null, since: now - 50, lastHeartbeatAt: now },
      { name: 'rt', paneId: '%14', runtime: 'tmux', kind: 'codex', status: 'working', interrupted: null, since: now - 18, lastHeartbeatAt: now },
      { name: 'rv', paneId: '%13', runtime: 'tmux', kind: 'deepseek', status: 'working', interrupted: null, since: now - 15, lastHeartbeatAt: now },
      { name: 'ux', paneId: null, runtime: 'mcp', kind: 'gemini', status: 'working', interrupted: null, since: now - 10, lastHeartbeatAt: now },
    ],
    chat: [
      { id: 1, ts: base + 400, who: 'lead', to: 'user', text: 'Static interactive demo mode active. Click Pass/Reject on the Human Focus Queue to test transitions!', attachments: [] },
    ],
  };

  const events: Event[] = [
    { n: 1, ts: base + 20, who: 'lead', kind: 'dispatch', text: 'Build SQLite repository', task: 1, to: 'be', file: null },
    { n: 2, ts: base + 120, who: 'lead', kind: 'done', text: 'Completed SQLite repository', task: 1, to: null, file: null },
    { n: 3, ts: base + 220, who: 'lead', kind: 'dispatch', text: 'Build MCP server', task: 2, to: 'be', file: null },
    { n: 4, ts: base + 320, who: 'rv', kind: 'review', text: 'pass: MCP stdio tests green', task: 2, to: null, file: null },
    { n: 5, ts: base + 360, who: 'lead', kind: 'accept', text: 'Awaiting human verify', task: 2, to: null, file: null },
    { n: 6, ts: base + 420, who: 'lead', kind: 'dispatch', text: 'Implement runtime adapters', task: 3, to: 'fe', file: null },
    { n: 7, ts: base + 520, who: 'rv', kind: 'review', text: 'begin review', task: 3, to: null, file: null },
    { n: 8, ts: base + 590, who: 'lead', kind: 'dispatch', text: 'Write bilingual docs', task: 4, to: 'ux', file: null },
  ];

  return {
    ...state,
    events,
    nextEvent: 8,
    pipeline: derivePipeline(state.tasks.tasks, state.verifyQueue),
    paneHealth: derivePaneHealth(state.team, state.tasks.tasks, events, state.panes, now),
    matrix: deriveFeatureMatrix(state.plan, state.tasks.tasks),
    freshness: deriveFreshness([{ key: 'demo', label: 'Demo Engine', updatedAt: now }], now),
    demo: true,
  };
}
