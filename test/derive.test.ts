import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveFeatureMatrix,
  deriveFreshness,
  derivePaneHealth,
  derivePipeline,
  snapshotAt,
} from '../src/core/derive.js';
import type { Event, ProjectState } from '../src/types.js';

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
});
