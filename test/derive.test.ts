import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveFeatureMatrix,
  deriveFreshness,
  deriveLiveTokenUsage,
  derivePaneHealth,
  derivePipeline,
  snapshotAt,
} from '../src/core/derive.js';
import type { Event, ProjectState, Task, TokenUsageReport } from '../src/types.js';

const baseState: ProjectState = {
  project: {
    id: 'default',
    name: 'Test',
    lang: 'en',
    verifyMode: 'human',
    runtime: 'mcp',
    importSources: [],
    notifications: {},
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
  },
  plan: {
    goal: 'Goal',
    milestones: [
      { id: 'm1', title: 'M1', due: '2026-12-01' },
      { id: 'm2', title: 'M2', due: '2026-12-15' },
    ],
    items: [
      { id: 'i1', externalId: null, kind: 'feature', title: 'Item 1', priority: 'P0', milestone: 'm1', source: null, acceptanceCriteria: null, status: 'done', taskId: 1 },
      { id: 'i2', externalId: null, kind: 'feature', title: 'Item 2', priority: 'P1', milestone: 'm1', source: null, acceptanceCriteria: null, status: 'in_progress', taskId: 2 },
      { id: 'i3', externalId: null, kind: 'issue', title: 'Item 3', priority: 'P0', milestone: 'm2', source: null, acceptanceCriteria: null, status: 'open', taskId: null },
    ],
  },
  team: {
    orchestrator: {
      name: 'lead',
      role: 'Orchestrator',
      kind: 'claude',
      runtime: 'mcp',
      model: null,
      permission: 'default',
      review: false,
      pane: null,
      session: null,
      createdBy: 'user',
    },
    agents: [
      {
        name: 'fe',
        role: 'developer',
        kind: 'codex',
        runtime: 'tmux',
        model: null,
        permission: 'default',
        review: false,
        pane: '%1',
        session: null,
        createdBy: 'tmpa',
      },
    ],
  },
  tasks: {
    next: 3,
    tasks: [
      {
        id: 1,
        title: 'Task 1',
        agent: 'fe',
        step: 'done',
        since: 130,
        planItemId: 'i1',
        milestoneId: 'm1',
        priority: 'P0',
        acceptanceCriteria: null,
        externalId: null,
        history: [
          { ts: 100, step: 'queued', by: null },
          { ts: 110, step: 'dispatched', by: 'lead' },
          { ts: 120, step: 'working', by: 'fe' },
          { ts: 130, step: 'done', by: 'lead' },
        ],
      },
      {
        id: 2,
        title: 'Task 2',
        agent: 'fe',
        step: 'working',
        since: 220,
        planItemId: 'i2',
        milestoneId: 'm1',
        priority: 'P1',
        acceptanceCriteria: null,
        externalId: null,
        history: [
          { ts: 200, step: 'queued', by: null },
          { ts: 210, step: 'dispatched', by: 'lead' },
          { ts: 220, step: 'working', by: 'fe' },
        ],
      },
    ],
  },
  verifyQueue: [
    {
      id: 1,
      taskId: null,
      kind: 'decision',
      title: 'Approve?',
      summary: 'Need answer',
      sourceAgent: 'lead',
      options: ['Yes', 'No'],
      urgency: 'high',
      status: 'pending',
      note: null,
      attachments: [],
      createdAt: 250,
      resolvedAt: null,
      resolvedBy: null,
    },
  ],
  panes: [],
  chat: [],
};

const events: Event[] = [
  { n: 1, ts: 110, who: 'lead', kind: 'dispatch', text: 'do 1', task: 1, to: 'fe', file: null },
  { n: 2, ts: 120, who: 'fe', kind: 'start', text: 'start 1', task: 1, to: null, file: null },
  { n: 3, ts: 130, who: 'lead', kind: 'done', text: 'done 1', task: 1, to: null, file: null },
  { n: 4, ts: 210, who: 'lead', kind: 'dispatch', text: 'do 2', task: 2, to: 'fe', file: null },
  { n: 5, ts: 220, who: 'fe', kind: 'start', text: 'start 2', task: 2, to: null, file: null },
];

describe('derive pure functions', () => {
  it('computes pipeline counts, quiet levels, freshness, matrix, and replay snapshot', () => {
    const pipeline = derivePipeline(baseState.tasks.tasks, baseState.verifyQueue);
    assert.equal(pipeline.done, 1);
    assert.equal(pipeline.working, 1);
    assert.equal(pipeline.you, 1);

    // At ts = 220 + 95*60 = 5920, fe has been silent for 95 minutes -> quietLevel 'bad'
    const health = derivePaneHealth(baseState.team, baseState.tasks.tasks, events, [], 5920);
    const fe = health.find((h) => h.name === 'fe')!;
    assert.equal(fe.quietMinutes, 95);
    assert.equal(fe.quietLevel, 'bad');

    // Freshness bucket uses oldest source
    const fresh = deriveFreshness(
      [
        { key: 'db', label: 'SQLite', updatedAt: 1000 },
        { key: 'tmux', label: 'tmux', updatedAt: 800 },
      ],
      1000,
      120,
    );
    assert.equal(fresh.stale, true);
    assert.deepEqual(fresh.brokenSources, ['tmux']);

    const matrix = deriveFeatureMatrix(baseState.plan, baseState.tasks.tasks);
    const m1p0 = matrix.cells.find((c) => c.milestoneId === 'm1' && c.priority === 'P0')!;
    assert.equal(m1p0.done, 1);

    // Replay at ts=125: Task 1 is working, Task 2 does not exist yet
    const snap = snapshotAt(baseState, events, 125);
    assert.equal(snap.tasks.length, 1);
    assert.equal(snap.tasks[0].step, 'working');
    assert.equal(snap.paneStatuses.fe, 'working');
  });

  it('derives working status from active MCP/review tasks and synthesizes live token usage', () => {
    const teamWithMcpAndReviewer = {
      orchestrator: {
        name: 'lead',
        role: 'Orchestrator',
        kind: 'gemini' as const,
        runtime: 'mcp' as const,
        model: null,
        permission: 'default' as const,
        review: false,
        pane: null,
        session: null,
        createdBy: 'user' as const,
      },
      agents: [
        {
          name: 'msg-svc',
          role: 'Messaging',
          kind: 'gemini' as const,
          runtime: 'mcp' as const,
          model: null,
          permission: 'default' as const,
          review: false,
          pane: null,
          session: null,
          createdBy: 'tmpa' as const,
        },
        {
          name: 'fw-bsp',
          role: 'Firmware',
          kind: 'codex' as const,
          runtime: 'headless' as const,
          model: null,
          permission: 'auto' as const,
          review: false,
          pane: 'hl-1',
          session: null,
          createdBy: 'tmpa' as const,
          estimatedTokens: 159035,
        },
        {
          name: 'rv',
          role: 'Reviewer',
          kind: 'pi' as const,
          runtime: 'headless' as const,
          model: null,
          permission: 'auto' as const,
          review: true,
          pane: 'hl-5',
          session: null,
          createdBy: 'tmpa' as const,
          estimatedTokens: 149,
        },
      ],
    };

    const tasks: Task[] = [
      {
        id: 5,
        title: '[fw-bsp] M1 Demo',
        agent: 'fw-bsp',
        step: 'in_review' as const,
        since: 300,
        planItemId: null,
        milestoneId: 'm1',
        priority: 'P0' as const,
        acceptanceCriteria: null,
        externalId: null,
        history: [
          { ts: 100, step: 'queued', by: null },
          { ts: 120, step: 'dispatched', by: 'lead' },
          { ts: 130, step: 'working', by: 'fw-bsp' },
          { ts: 250, step: 'delivered', by: 'fw-bsp' },
          { ts: 300, step: 'in_review', by: 'rv' },
        ],
      },
      {
        id: 9,
        title: '[msg-svc] Alert Service',
        agent: 'msg-svc',
        step: 'working' as const,
        since: 310,
        planItemId: null,
        milestoneId: 'm1',
        priority: 'P0' as const,
        acceptanceCriteria: null,
        externalId: null,
        history: [
          { ts: 200, step: 'queued', by: null },
          { ts: 220, step: 'dispatched', by: 'lead' },
          { ts: 310, step: 'working', by: 'msg-svc' },
        ],
      },
    ];

    const snaps = [
      { name: 'lead', paneId: null, runtime: 'mcp' as const, kind: 'gemini' as const, status: 'idle' as const, interrupted: null, since: 300, lastHeartbeatAt: 320 },
      { name: 'msg-svc', paneId: null, runtime: 'mcp' as const, kind: 'gemini' as const, status: 'idle' as const, interrupted: null, since: 300, lastHeartbeatAt: 320 },
      { name: 'fw-bsp', paneId: 'hl-1', runtime: 'headless' as const, kind: 'codex' as const, status: 'idle' as const, interrupted: null, since: 300, lastHeartbeatAt: 320 },
      { name: 'rv', paneId: 'hl-5', runtime: 'headless' as const, kind: 'pi' as const, status: 'idle' as const, interrupted: null, since: 300, lastHeartbeatAt: 320 },
    ];

    const health = derivePaneHealth(teamWithMcpAndReviewer, tasks, [], snaps, 330);
    // MCP worker executing Task #9 is reported as working even when its snapshot is idle
    assert.equal(health.find((h) => h.name === 'msg-svc')?.status, 'working');
    assert.equal(health.find((h) => h.name === 'msg-svc')?.currentTaskId, 9);
    // Reviewer actively reviewing #5 is working with Task #5; developer who already delivered #5 is idle
    assert.equal(health.find((h) => h.name === 'rv')?.status, 'working');
    assert.equal(health.find((h) => h.name === 'rv')?.currentTaskId, 5);
    assert.equal(health.find((h) => h.name === 'fw-bsp')?.status, 'idle');
    assert.equal(health.find((h) => h.name === 'fw-bsp')?.currentTaskId, null);

    // deriveLiveTokenUsage synthesizes from team.agents[].estimatedTokens when stored === null
    const liveTok = deriveLiveTokenUsage(null, teamWithMcpAndReviewer, [], []);
    assert.ok(liveTok);
    assert.equal(liveTok.total.input + liveTok.total.output, 159035 + 149);
    assert.equal(liveTok.byAgent[0].name, 'fw-bsp');
    assert.equal(liveTok.byTool.find((b) => b.name === 'codex')?.inferred, 159035);

    // Returns stored report verbatim when stored already has non-zero totals
    const storedReport: TokenUsageReport = {
      generatedAt: 500,
      total: { name: 'total', sessions: 3, input: 1000, cacheRead: 200, cacheWrite: 0, output: 300 },
      byTool: [],
      byAgent: [],
    };
    assert.equal(deriveLiveTokenUsage(storedReport, teamWithMcpAndReviewer, [], []), storedReport);
  });

  it('derives feature matrix open/inProgress/done truthfully from linked design & dev tasks instead of stale item.status', () => {
    const plan = {
      goal: 'Matrix truth',
      milestones: [{ id: 'm1', title: 'M1', due: null }],
      items: [
        { id: 'f1', externalId: null, kind: 'feature' as const, title: 'Feature Queued', priority: 'P0' as const, milestone: 'm1', source: null, acceptanceCriteria: null, status: 'in_progress' as const, taskId: 2 },
      ],
    };
    const queuedTasks: Task[] = [
      { id: 1, title: '[fe] [Design] Feature Queued', agent: null, step: 'queued', since: 100, planItemId: null, milestoneId: 'm1', priority: 'P0', acceptanceCriteria: null, externalId: 'plan:f1:design', history: [{ ts: 100, step: 'queued', by: null }] },
      { id: 2, title: '[fe] [Dev] Feature Queued', agent: null, step: 'queued', since: 100, planItemId: 'f1', milestoneId: 'm1', priority: 'P0', acceptanceCriteria: null, externalId: 'plan:f1:dev', dependsOn: [1], history: [{ ts: 100, step: 'queued', by: null }] },
    ];
    let cell = deriveFeatureMatrix(plan, queuedTasks).cells.find((c) => c.milestoneId === 'm1' && c.priority === 'P0')!;
    assert.equal(cell.open, 1);
    assert.equal(cell.inProgress, 0);
    assert.equal(cell.done, 0);

    // Once design starts working, feature moves into inProgress
    const designWorking: Task[] = [
      { ...queuedTasks[0], agent: 'fe', step: 'working' },
      queuedTasks[1],
    ];
    cell = deriveFeatureMatrix(plan, designWorking).cells.find((c) => c.milestoneId === 'm1' && c.priority === 'P0')!;
    assert.equal(cell.open, 0);
    assert.equal(cell.inProgress, 1);

    // Once dev task completes, feature moves into done
    const devDone: Task[] = [
      { ...queuedTasks[0], agent: 'fe', step: 'done' },
      { ...queuedTasks[1], agent: 'fe', step: 'done' },
    ];
    cell = deriveFeatureMatrix(plan, devDone).cells.find((c) => c.milestoneId === 'm1' && c.priority === 'P0')!;
    assert.equal(cell.inProgress, 0);
    assert.equal(cell.done, 1);
  });
});
