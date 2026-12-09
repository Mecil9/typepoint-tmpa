import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { deriveLiveTokenUsage } from '../src/core/derive.js';
import { partitionInnerBubbles, UNCLAIMED_BUBBLE_RGB } from '../src/core/haloPerf.js';
import {
  buildSortedSeatRows,
  computeMilestoneProgress,
  countLiveWorkingSessions,
  deriveFocusTaskDisplay,
  formatEventTimeShort,
  formatSeatModelShort,
  formatShortSessionId,
  inferTaskClaimsFromEvents,
  parseEventDispatchClaim,
  partitionTasksByAssignee,
  resolveConcurrencyTone,
  resolveTaskStepTone,
} from '../src/core/homeMetrics.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';
import type { Agent, Event, Milestone, PaneHealthRow, PlanItem, Task, TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-home-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('D7-D12 & D17 homepage telemetry fixes', () => {
  it('D7: truncates long session IDs to first 8 chars while preserving full raw ID for hover', () => {
    const sid = formatShortSessionId('orca_session_id:2ecfe301-9a0c-41d9-ac40-aa421f1ba303');
    assert.deepEqual(sid, {
      short: '2ecfe301',
      full: 'orca_session_id:2ecfe301-9a0c-41d9-ac40-aa421f1ba303',
    });

    assert.deepEqual(formatShortSessionId('%42'), { short: '%42', full: '%42' });
    assert.equal(formatShortSessionId('   '), null);
    assert.equal(formatShortSessionId(null), null);
  });

  it('D8: computes milestone and overall progress across all plan items plus unlinked tasks with readable titles', () => {
    const milestones: Milestone[] = [
      { id: 'm1', title: 'Milestone 1: Foundations', due: null },
      { id: 'm2', title: 'Milestone 2: Compatibility', due: null },
      { id: 'm3', title: 'Milestone 3: Core Delivery', due: null },
    ];
    const planItems: PlanItem[] = [
      { id: 'f1', externalId: null, kind: 'feature', title: 'Done 1', priority: 'P1', milestone: 'm1', source: null, acceptanceCriteria: null, status: 'done', taskId: null },
      { id: 'f2', externalId: null, kind: 'feature', title: 'Done 2', priority: 'P1', milestone: 'm3', source: null, acceptanceCriteria: null, status: 'done', taskId: null },
      { id: 'f3', externalId: null, kind: 'feature', title: 'Done 3', priority: 'P1', milestone: 'm3', source: null, acceptanceCriteria: null, status: 'done', taskId: null },
      { id: 'f4', externalId: null, kind: 'feature', title: 'Open 4', priority: 'P1', milestone: 'm3', source: null, acceptanceCriteria: null, status: 'open', taskId: 10 },
      { id: 'f5', externalId: null, kind: 'feature', title: 'Open 5', priority: 'P1', milestone: 'm2', source: null, acceptanceCriteria: null, status: 'open', taskId: 11 },
      { id: 'f6', externalId: null, kind: 'feature', title: 'Unassigned done', priority: 'P2', milestone: null, source: null, acceptanceCriteria: null, status: 'done', taskId: null },
    ];
    const tasks: Task[] = [
      { id: 10, title: 'Work on f4', agent: null, step: 'working', since: 100, planItemId: 'f4', milestoneId: 'm3', priority: 'P1', acceptanceCriteria: null, externalId: null, history: [] },
      { id: 11, title: 'Work on f5', agent: null, step: 'queued', since: 100, planItemId: 'f5', milestoneId: 'm2', priority: 'P1', acceptanceCriteria: null, externalId: null, history: [] },
      { id: 12, title: 'Ad-hoc unlinked task', agent: null, step: 'queued', since: 100, planItemId: null, milestoneId: 'm3', priority: 'P2', acceptanceCriteria: null, externalId: null, history: [] },
    ];

    const progress = computeMilestoneProgress(milestones, planItems, tasks);
    // Total = 6 planItems + 1 unlinked task = 7; Done = 4 (f1, f2, f3, f6)
    assert.equal(progress.total, 7);
    assert.equal(progress.done, 4);
    assert.equal(progress.pct, 57);
    assert.equal(progress.completedMilestones, 1);
    assert.equal(progress.activeMilestones, 2);
    // Primary milestone is active in-progress m3 (not completed m1 and not 0% m2)
    assert.equal(progress.primaryMilestone?.id, 'm3');
    assert.equal(progress.primaryMilestone?.title, 'Milestone 3: Core Delivery');
    // m3 has 3 planItems (2 done) + 1 unlinked task (0 done) = 2/4 = 50% (NOT 0/2!)
    assert.equal(progress.primaryMilestone?.done, 2);
    assert.equal(progress.primaryMilestone?.total, 4);
    assert.equal(progress.primaryMilestone?.pct, 50);

    // Rule 1a: explicit currentMilestone overrides in_progress detection
    const explicitConfig = computeMilestoneProgress(milestones, planItems, tasks, {
      currentMilestone: 'm2',
    });
    assert.equal(explicitConfig.primaryMilestone?.id, 'm2');

    // Rule 1b: nodePlan.currentNodeId selects current node and supplies shortTitle
    const viaNodePlan = computeMilestoneProgress(milestones, planItems, tasks, {
      nodePlan: {
        updatedAt: '2026-12-09',
        currentNodeId: 'm3',
        now: '',
        next: '',
        band: '',
        targetNames: [],
        nodes: [
          { id: 'm1', name: 'Node 1', subtitle: 'Foundations', status: 'done', lines: [], sectors: [] },
          { id: 'm2', name: 'Node 2', subtitle: 'Compatibility', status: 'todo', lines: [], sectors: [] },
          { id: 'm3', name: 'Node 3', subtitle: 'Core Delivery', status: 'doing', lines: [], sectors: [] },
        ],
      },
    });
    assert.equal(viaNodePlan.primaryMilestone?.id, 'm3');
    assert.equal(viaNodePlan.primaryMilestone?.shortTitle, 'Node 3');
    assert.equal(viaNodePlan.primaryMilestone?.title, 'Milestone 3: Core Delivery');

    // Persisted via importBundle.currentMilestone and .tmpa/config.json currentMilestone
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'ms-cfg', runtime: 'mcp', autoDispatch: false });
    try {
      repo.importBundle({
        version: 1,
        source: 'external-plan',
        currentMilestone: 'n5',
        milestones: [
          { id: 'wc', title: 'Compatibility Mode' },
          { id: 'n5', title: 'Node 5: Advanced Features' },
        ],
      });
      assert.equal(repo.getPlan().currentMilestone, 'n5');
      repo.updateProjectConfig({ currentMilestone: 'wc' });
      assert.equal(repo.getPlan().currentMilestone, 'wc');
    } finally {
      repo.close();
    }
  });

  it('D9: counts concurrency strictly by live working sessions', () => {
    const panes: PaneHealthRow[] = [
      { name: 'controller', role: 'Lead', kind: 'claude', runtime: 'orca', model: null, paneId: 'p1', status: 'working', currentTaskId: null, currentTaskTitle: null, lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
      { name: 'dev-a', role: 'Dev', kind: 'codex', runtime: 'orca', model: null, paneId: 'p2', status: 'idle', currentTaskId: 1, currentTaskTitle: 'T1', lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
      { name: 'dev-b', role: 'Dev', kind: 'claude', runtime: 'orca', model: null, paneId: 'p3', status: 'working', currentTaskId: 2, currentTaskTitle: 'T2', lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
    ];
    assert.equal(countLiveWorkingSessions(panes), 2);
  });

  it('D10: readLatestEvents and /api/state return events past #1000 with accurate totalEvents and latestEventN', async () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'events-1250', runtime: 'mcp', autoDispatch: false });
    try {
      repo.transaction(() => {
        const stmt = repo.db.prepare(
          `INSERT INTO events (ts, who, kind, text, task, to_actor, file) VALUES (?, ?, ?, ?, NULL, NULL, NULL)`,
        );
        for (let i = 1; i <= 1250; i += 1) {
          stmt.run(1700000000 + i, 'bot', 'note', `Event message #${i}`);
        }
      });

      const latest = repo.readLatestEvents(500);
      assert.equal(latest.total, 1250);
      assert.equal(latest.latestN, 1250);
      assert.equal(latest.items.length, 500);
      assert.equal(latest.items[0].n, 751);
      assert.equal(latest.items.at(-1)?.n, 1250);
    } finally {
      repo.close();
    }

    const handle = await startTmpaServer(dir, {
      port: 0,
      deputyIntervalMs: 0,
      watchdogIntervalMs: 0,
      dbSyncIntervalMs: 0,
    });
    try {
      const res = await fetch(`${handle.url}/api/state`);
      assert.equal(res.status, 200);
      const payload = (await res.json()) as {
        events: Event[];
        nextEvent: number;
        totalEvents: number;
        latestEventN: number;
      };
      assert.equal(payload.totalEvents, 1250);
      assert.equal(payload.latestEventN, 1250);
      assert.equal(payload.nextEvent, 1250);
      assert.equal(payload.events.at(-1)?.n, 1250);
      assert.equal(payload.events.at(-1)?.text, 'Event message #1250');
    } finally {
      await handle.close();
    }
  });

  it('D11: deriveFocusTaskDisplay leaves unset fields null instead of fabricating defaults', () => {
    const milestones: Milestone[] = [{ id: 'm5', title: 'Node 5: Advanced Features', due: null }];
    const emptyTask: Task = {
      id: 155,
      title: 'Unassigned feature task',
      agent: null,
      step: 'working',
      since: 100,
      planItemId: null,
      milestoneId: 'm5',
      priority: 'P2',
      acceptanceCriteria: null,
      externalId: null,
      worktreePath: null,
      worktreeBranch: null,
      history: [],
    };
    const emptyDisplay = deriveFocusTaskDisplay(emptyTask, milestones, [], [], []);
    assert.equal(emptyDisplay.worktree, null);
    assert.equal(emptyDisplay.owner, null);
    assert.equal(emptyDisplay.latestFile, null);
    assert.equal(emptyDisplay.latestLog, null);
    assert.equal(emptyDisplay.milestoneTitle, 'Node 5: Advanced Features');

    const populatedTask: Task = {
      ...emptyTask,
      agent: 'dev-1',
      worktreeBranch: 'feat/task-155',
    };
    const events: Event[] = [
      { n: 1, ts: 120, who: 'dev-1', kind: 'progress', text: 'Implemented parser', task: 155, to: null, file: 'src/parser.ts' },
    ];
    const populatedDisplay = deriveFocusTaskDisplay(populatedTask, milestones, events, [], []);
    assert.equal(populatedDisplay.worktree, 'feat/task-155');
    assert.equal(populatedDisplay.owner, 'dev-1');
    assert.equal(populatedDisplay.latestFile, 'src/parser.ts');
    assert.equal(populatedDisplay.latestLog, 'Implemented parser');
  });

  it('D12: never fabricates token usage from event logs, sorts active seats first, and keeps empty models null', () => {
    const team: TeamState = {
      orchestrator: {
        name: 'controller',
        role: 'Lead',
        kind: 'claude',
        runtime: 'orca',
        model: 'Claude Opus',
        permission: 'default',
        review: false,
        pane: 'p1',
        session: 's1',
        createdBy: 'user',
      },
      agents: [
        {
          name: 'advisor',
          role: 'Advisor',
          kind: 'codex',
          runtime: 'orca',
          model: 'Codex gpt-6.2-astra high',
          permission: 'default',
          review: false,
          pane: 'p2',
          session: 's2',
          createdBy: 'user',
        },
        {
          name: 'nomodel-worker',
          role: 'Worker',
          kind: 'pi',
          runtime: 'orca',
          model: null,
          permission: 'default',
          review: false,
          pane: 'p3',
          session: 's3',
          createdBy: 'user',
        },
      ],
    };
    const chattyEvents: Event[] = [
      { n: 1, ts: 100, who: 'controller', kind: 'note', text: 'Long status update text '.repeat(40), task: null, to: null, file: null },
      { n: 2, ts: 101, who: 'advisor', kind: 'note', text: 'Another long update '.repeat(40), task: null, to: null, file: null },
    ];
    // With stored === null and no reported estimatedTokens, deriveLiveTokenUsage MUST return null
    assert.equal(deriveLiveTokenUsage(null, team, chattyEvents, []), null);

    const panes: PaneHealthRow[] = [
      { name: 'advisor', role: 'Advisor', kind: 'codex', runtime: 'orca', model: 'Codex gpt-6.2-astra high', paneId: 'p2', status: 'idle', currentTaskId: null, currentTaskTitle: null, lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
      { name: 'nomodel-worker', role: 'Worker', kind: 'pi', runtime: 'orca', model: null, paneId: 'p3', status: 'working', currentTaskId: null, currentTaskTitle: null, lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
      { name: 'controller', role: 'Lead', kind: 'claude', runtime: 'orca', model: 'Claude Opus', paneId: 'p1', status: 'working', currentTaskId: null, currentTaskTitle: null, lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
    ];
    const allAgents: Agent[] = [team.orchestrator!, ...team.agents];
    const seats = buildSortedSeatRows(panes, allAgents);
    assert.deepEqual(
      seats.map((s) => s.pane.name),
      ['nomodel-worker', 'controller', 'advisor'],
    );
    assert.equal(seats[0].modelShort, null);
    assert.equal(seats[1].modelShort, 'Claude Opus');
    assert.equal(seats[2].modelShort, 'gpt-6.2-astra');
    assert.equal(formatSeatModelShort('pi · DeepSeek v4 flash'), 'DeepSeek v4');
    assert.equal(formatSeatModelShort(''), null);
    assert.match(formatEventTimeShort(1796813553.7), /^\d{2}:\d{2}$/);
  });

  it('D22: imports task assignee field cleanly and partitions assigned vs pending-assignment tasks', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'assignee-import', runtime: 'mcp', autoDispatch: false });
    try {
      repo.importBundle({
        version: 1,
        source: 'external-tasks',
        tasks: [
          { externalId: 't-1', title: 'Assigned via assignee', step: 'working', assignee: 'core-asr', priority: 'P1' },
          { externalId: 't-2', title: 'Assigned via legacy agent', step: 'queued', agent: 'win-ui', priority: 'P2' },
          { externalId: 't-3', title: 'Truly unassigned item', step: 'queued', priority: 'P2' },
        ],
      });
      const tasks = repo.getTasks().tasks;
      assert.equal(tasks.find((t) => t.externalId === 't-1')?.agent, 'core-asr');
      assert.equal(tasks.find((t) => t.externalId === 't-2')?.agent, 'win-ui');
      assert.equal(tasks.find((t) => t.externalId === 't-3')?.agent, null);

      const partitioned = partitionTasksByAssignee(tasks);
      assert.equal(partitioned.assigned.length, 2);
      assert.equal(partitioned.unassigned.length, 1);
      assert.equal(partitioned.unassigned[0].externalId, 't-3');
    } finally {
      repo.close();
    }
  });

  it('D24: enforces unified color semantics (green=normal active, amber=waiting/warn, red=abnormal/error)', () => {
    // Full capacity 16/16 running normally MUST be green ('ok'), NOT red
    assert.equal(resolveConcurrencyTone(16, 0, 0), 'ok');
    assert.equal(resolveConcurrencyTone(3, 0, 0), 'ok');
    assert.equal(resolveConcurrencyTone(0, 0, 0), 'neutral');
    // Quiet warning -> amber
    assert.equal(resolveConcurrencyTone(16, 0, 1), 'amber');
    // Blocked / timeout / failed -> red ('danger')
    assert.equal(resolveConcurrencyTone(16, 1, 0), 'danger');
    assert.equal(resolveConcurrencyTone(0, 1, 2), 'danger');

    // Task step tones
    assert.equal(resolveTaskStepTone('working'), 'ok');
    assert.equal(resolveTaskStepTone('done'), 'ok');
    assert.equal(resolveTaskStepTone('verify'), 'amber');
    assert.equal(resolveTaskStepTone('in_review'), 'amber');
    assert.equal(resolveTaskStepTone('dispatched'), 'amber');
    assert.equal(resolveTaskStepTone('blocked'), 'danger');
    assert.equal(resolveTaskStepTone('queued'), 'neutral');
  });

  it('D25: colors claimed task bubbles by owner ring color, unclaimed bubbles gray, and leaves status clusters intact', () => {
    const agentColorMap = new Map<string, string>([
      ['core-asr', '96, 180, 255'],
      ['win-check', '147, 229, 198'],
    ]);
    const workers: PaneHealthRow[] = [
      { name: 'core-asr', role: 'ASR', kind: 'claude', runtime: 'orca', model: 'Claude Opus', paneId: 'p1', status: 'working', currentTaskId: 161, currentTaskTitle: 'FUT-01', lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
      { name: 'win-check', role: 'Check', kind: 'claude', runtime: 'orca', model: 'Claude Sonnet', paneId: 'p2', status: 'working', currentTaskId: 262, currentTaskTitle: 'MODE-049', lastEventAt: null, lastDeliveredAt: null, quietMinutes: null, quietLevel: 'ok', interrupted: null },
    ];
    const tasks: Task[] = [
      { id: 161, title: 'FUT-01 Local Qwen ASR', agent: 'core-asr', step: 'working', since: 100, planItemId: null, milestoneId: 'n5', priority: 'P1', acceptanceCriteria: null, externalId: null, history: [] },
      { id: 155, title: 'MODE-036 Unclaimed task', agent: null, step: 'working', since: 100, planItemId: null, milestoneId: 'n5', priority: 'P2', acceptanceCriteria: null, externalId: null, history: [] },
      { id: 156, title: 'Queued cluster member', agent: null, step: 'queued', since: 100, planItemId: null, milestoneId: 'n5', priority: 'P2', acceptanceCriteria: null, externalId: null, history: [] },
    ];
    const res = partitionInnerBubbles({
      tasks,
      planItems: [],
      issues: [],
      workers,
      lang: 'zh',
      agentColorMap,
      taskColorMap: new Map(),
      roseRgb: '248, 113, 113',
      stepLabel: (s) => (s === 'working' ? '执行中' : s),
    });

    const claimedOrb = res.items.find((it) => it.key === 't-161');
    const unclaimedOrb = res.items.find((it) => it.key === 't-155');
    const queuedOrb = res.items.find((it) => it.key === 't-156');

    assert.ok(claimedOrb && !claimedOrb.isCluster);
    assert.equal(claimedOrb.accentRgb, '96, 180, 255');
    assert.equal(claimedOrb.targetAgent, 'core-asr');
    assert.equal(claimedOrb.orbitLayer, 'active');
    assert.match(claimedOrb.statusLabel, /@core-asr/);

    assert.ok(unclaimedOrb && !unclaimedOrb.isCluster);
    assert.equal(unclaimedOrb.accentRgb, UNCLAIMED_BUBBLE_RGB);
    assert.equal(unclaimedOrb.targetAgent, null);
    assert.match(unclaimedOrb.statusLabel, /待分派/);

    assert.ok(queuedOrb && !queuedOrb.isCluster);
    assert.equal(queuedOrb.orbitLayer, 'pickup');
    assert.equal(queuedOrb.accentRgb, UNCLAIMED_BUBBLE_RGB);
  });

  it('D25: parses dispatch/note claim patterns and infers assignees during importBundle', () => {
    const members = ['controller', 'deputy', 'core-asr', 'win-ui', 'win-check'];
    const exclude = new Set(['controller', 'deputy']);

    const c1 = parseEventDispatchClaim(
      { kind: 'note', who: 'claude', to: null, task: null, text: '[通知] 通知 core-asr：辅控派单（对 FUT-01 本机识别线）' },
      members,
      { excludeMembers: exclude },
    );
    assert.equal(c1?.assignee, 'core-asr');
    assert.deepEqual(c1?.refCodes, ['FUT-01']);

    const c2 = parseEventDispatchClaim(
      { kind: 'note', who: 'claude', to: null, task: null, text: '[裁定] 裁定 win-ui：【总控→win-ui，抄辅控】修 DEV-055' },
      members,
      { excludeMembers: exclude },
    );
    assert.equal(c2?.assignee, 'win-ui');
    assert.deepEqual(c2?.refCodes, ['DEV-055']);

    const c3 = parseEventDispatchClaim(
      { kind: 'note', who: 'claude', to: null, task: null, text: '【总控→win-check】验收 MODE-049' },
      members,
      { excludeMembers: exclude },
    );
    assert.equal(c3?.assignee, 'win-check');
    assert.deepEqual(c3?.refCodes, ['MODE-049']);

    // Pure CC to deputy without worker target in header must not assign task to deputy
    const ccOnly = parseEventDispatchClaim(
      { kind: 'note', who: 'claude', to: null, task: null, text: '[通知] 通知 deputy：同步 FUT-01 进度' },
      members,
      { excludeMembers: exclude },
    );
    assert.equal(ccOnly, null);

    // End-to-end importBundle claim inference
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'd25-import', runtime: 'orca', autoDispatch: false });
    try {
      repo.upsertTeam({
        orchestrator: { name: 'controller', role: 'Lead', kind: 'claude', runtime: 'orca', model: null, permission: 'default', review: false, pane: null, session: null, createdBy: 'user' },
        agents: [
          { name: 'core-asr', role: 'ASR', kind: 'claude', runtime: 'orca', model: null, permission: 'default', review: false, pane: null, session: null, createdBy: 'user' },
          { name: 'win-ui', role: 'UI', kind: 'claude', runtime: 'orca', model: null, permission: 'default', review: false, pane: null, session: null, createdBy: 'user' },
        ],
      });
      repo.importBundle({
        version: 1,
        source: 'dispatch-log-sync',
        tasks: [
          { externalId: 'feat:FUT-01', title: 'FUT-01 Local ASR', step: 'working', priority: 'P1' },
          { externalId: 'feat:DEV-055', title: 'DEV-055 Bluetooth hint', step: 'queued', priority: 'P2' },
        ],
        events: [
          { ts: 1000, who: 'claude', kind: 'note', text: '[通知] 通知 core-asr：辅控派单（对 FUT-01 本机识别线）', task: null, to: null, file: null },
          { ts: 1001, who: 'claude', kind: 'note', text: '[裁定] 裁定 win-ui：【总控→win-ui】处理 DEV-055', task: null, to: null, file: null },
        ],
      });
      const imported = repo.getTasks().tasks;
      assert.equal(imported.find((t) => t.externalId === 'feat:FUT-01')?.agent, 'core-asr');
      assert.equal(imported.find((t) => t.externalId === 'feat:DEV-055')?.agent, 'win-ui');

      const map = inferTaskClaimsFromEvents(imported, repo.readLatestEvents(50).items, members, {
        excludeMembers: exclude,
      });
      assert.equal(map.size, 2);
    } finally {
      repo.close();
    }
  });
});
