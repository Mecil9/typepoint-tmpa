import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ClaimAnimationQueue,
  FrameCadenceController,
  PhysicsSleepTracker,
  SpatialGrid,
  applyCardRepulsionGrid,
  fastIntHash01,
  partitionInnerBubbles,
  resolveOrbCollisionsGrid,
  type GridCardBody,
  type GridOrbEntry,
} from '../src/core/haloPerf.js';
import type { IssueRecord, PaneHealthRow, PlanItem, Step, Task } from '../src/types.js';

function makeTask(id: number, step: Step, planItemId: string | null = null, agent: string | null = null): Task {
  return {
    id,
    title: `Task #${id}`,
    agent,
    step,
    since: 1_700_000_000,
    planItemId,
    milestoneId: 'M1',
    priority: id % 3 === 0 ? 'P0' : id % 3 === 1 ? 'P1' : 'P2',
    acceptanceCriteria: null,
    externalId: null,
    history: [{ ts: 1_700_000_000, step, by: agent }],
  };
}

function makePlanItem(id: string, status: PlanItem['status']): PlanItem {
  return {
    id,
    externalId: null,
    kind: 'feature',
    title: `Feature ${id}`,
    priority: 'P1',
    milestone: 'M1',
    source: null,
    acceptanceCriteria: null,
    status,
    taskId: null,
  };
}

function makeIssue(id: string, closed: boolean, severity: IssueRecord['severity'] = 'medium'): IssueRecord {
  return {
    id,
    title: `Issue ${id}`,
    severity,
    status: closed ? 'closed' : 'new',
    group: 'core',
    owner: null,
    milestone: 'M1',
    foundAt: null,
    taskId: null,
    closed,
    rootCause: null,
    resolution: null,
    effect: null,
    refs: [],
  };
}

describe('D6 HaloCoreCanvas performance primitives', () => {
  it('renders all current non-done tasks and open plans as layered individual bubbles (pickup outer rim, active middle) while clustering done and issues', () => {
    const tasks: Task[] = [];
    let tid = 1;
    // 5 working, 2 dispatched (claiming), 3 verify
    for (let i = 0; i < 5; i += 1) tasks.push(makeTask(tid++, 'working', `f-work-${i}`, 'fe'));
    for (let i = 0; i < 2; i += 1) tasks.push(makeTask(tid++, 'dispatched', null, 'be'));
    for (let i = 0; i < 3; i += 1) tasks.push(makeTask(tid++, 'verify', null, 'qa'));
    // 140 queued (pickup outer rim), 4 in_review, 2 blocked, 15 done (clustered)
    for (let i = 0; i < 140; i += 1) tasks.push(makeTask(tid++, 'queued'));
    for (let i = 0; i < 4; i += 1) tasks.push(makeTask(tid++, 'in_review'));
    for (let i = 0; i < 2; i += 1) tasks.push(makeTask(tid++, 'blocked'));
    for (let i = 0; i < 15; i += 1) tasks.push(makeTask(tid++, 'done'));

    const planItems: PlanItem[] = [];
    // Linked plan items (must not be double-counted)
    for (let i = 0; i < 5; i += 1) planItems.push(makePlanItem(`f-work-${i}`, 'in_progress'));
    // Unlinked plan items: 1 in_progress (active), 19 open (pickup outer rim), 900 done (clustered with done tasks)
    planItems.push(makePlanItem('f-unlinked-wip', 'in_progress'));
    for (let i = 0; i < 19; i += 1) planItems.push(makePlanItem(`f-open-${i}`, 'open'));
    for (let i = 0; i < 900; i += 1) planItems.push(makePlanItem(`f-done-${i}`, 'done'));

    const issues: IssueRecord[] = [];
    for (let i = 0; i < 132; i += 1) issues.push(makeIssue(`ISS-${i}`, false, i < 2 ? 'blocker' : 'medium'));
    for (let i = 0; i < 50; i += 1) issues.push(makeIssue(`ISS-C-${i}`, true));

    const workers: PaneHealthRow[] = [
      {
        name: 'fe',
        role: 'frontend',
        kind: 'claude',
        runtime: 'mcp',
        model: null,
        paneId: null,
        status: 'working',
        interrupted: null,
        quietMinutes: 0,
        quietLevel: 'ok',
        currentTaskId: 1,
        currentTaskTitle: 'Task #1',
        lastDeliveredAt: null,
        lastEventAt: null,
      },
    ];

    const res = partitionInnerBubbles({
      tasks,
      planItems,
      issues,
      workers,
      lang: 'zh',
      agentColorMap: new Map([['fe', '92, 255, 214']]),
      taskColorMap: new Map(),
      roseRgb: '244, 63, 94',
      stepLabel: (s) => s,
    });

    // All 156 non-done tasks + 1 in_progress plan + 19 open plans = 176 individual bubbles
    assert.equal(res.activeCount, 176);
    // 2 compact innermost clusters: issues (132) and done (15 + 900 = 915)
    assert.equal(res.clusterCount, 2);
    assert.equal(res.items.length, 178);
    assert.equal(res.totalSourceItems, tasks.length + 1 + 19 + 900 + 132);

    const byKey = new Map(res.items.map((it) => [it.key, it]));
    assert.equal(byKey.get('t-1')?.orbitLayer, 'active');
    assert.equal(byKey.get('t-1')?.isCluster, false);
    assert.equal(byKey.get('t-11')?.orbitLayer, 'pickup'); // queued task on outer pickup rim
    assert.equal(byKey.get('p-f-open-0')?.orbitLayer, 'pickup'); // open plan on outer pickup rim
    assert.equal(byKey.get('cluster-done')?.orbitLayer, 'cluster');
    assert.equal(byKey.get('cluster-done')?.clusterCount, 915);
    assert.equal(byKey.get('cluster-issues')?.orbitLayer, 'cluster');
    assert.equal(byKey.get('cluster-issues')?.clusterCount, 132);
    assert.ok(byKey.get('cluster-issues')?.statusLabel.includes('2 高优'));
    assert.equal(byKey.get('t-6')?.subTag, '认领中');
    assert.equal(byKey.get('t-8')?.subTag, '待验收');
  });

  it('uses spatial grid bucketing to avoid O(n^2) pair checks for cards and inner orbs', () => {
    const grid = new SpatialGrid();
    // 200 cards laid out on a sparse 20x10 grid — pairwise O(n^2) would check 19,900 pairs
    const cards: GridCardBody[] = [];
    for (let i = 0; i < 200; i += 1) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      cards.push({
        x: col * 360,
        y: row * 120,
        vx: 0,
        vy: 0,
        w: 240,
        h: 64,
        ay: row * 120,
      });
    }
    const cardPairs = applyCardRepulsionGrid(cards, 0.016, grid, 22, 16);
    assert.ok(cardPairs < 1500, `Expected far fewer than O(n^2) pairs, got ${cardPairs}`);

    // Verify overlapping cards DO repel each other
    const overlapping: GridCardBody[] = [
      { x: 100, y: 100, vx: 0, vy: 0, w: 200, h: 60, ay: 100 },
      { x: 120, y: 110, vx: 0, vy: 0, w: 200, h: 60, ay: 120 },
    ];
    applyCardRepulsionGrid(overlapping, 0.016, grid, 22, 16);
    assert.ok(overlapping[0].vy < 0 && overlapping[1].vy > 0, 'Overlapping cards should push apart vertically');

    // 400 spread inner orbs — O(n^2) per pass would be 79,800 pairs; spatial grid should be dramatically lower
    const orbs: GridOrbEntry[] = [];
    for (let i = 0; i < 400; i += 1) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      orbs.push({ x: col * 80, y: row * 80, vx: 0, vy: 0, r: 16 });
    }
    const { pairsChecked } = resolveOrbCollisionsGrid(orbs, grid, () => {}, 1, 6);
    assert.ok(pairsChecked < 3000, `Expected spatial grid orb pairs << 79800, got ${pairsChecked}`);

    // Overlapping orbs resolve cleanly without overlap
    const pairOrbs: GridOrbEntry[] = [
      { x: 100, y: 100, vx: 0, vy: 0, r: 20 },
      { x: 108, y: 100, vx: 0, vy: 0, r: 20 },
    ];
    resolveOrbCollisionsGrid(pairOrbs, grid, () => {}, 3, 6);
    const sep = Math.hypot(pairOrbs[0].x - pairOrbs[1].x, pairOrbs[0].y - pairOrbs[1].y);
    assert.ok(sep >= 45.5, `Expected separated distance >= 46, got ${sep}`);
  });

  it('puts physics to sleep after settling and wakes immediately on demand', () => {
    const sleep = new PhysicsSleepTracker(0.5, 0.3, 4);
    assert.equal(sleep.isSettled(), false);
    assert.equal(sleep.observe(2.0, 0.1), false);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(sleep.observe(0.1, 0.1), false);
    }
    assert.equal(sleep.observe(0.1, 0.1), true);
    assert.equal(sleep.isSettled(), true);
    sleep.wake();
    assert.equal(sleep.isSettled(), false);
  });

  it('caps concurrent claim animations at N and queues extras in FIFO order', () => {
    const queue = new ClaimAnimationQueue(3);
    assert.equal(queue.enqueue('t-1'), true);
    assert.equal(queue.enqueue('t-2'), true);
    assert.equal(queue.enqueue('t-3'), true);
    // Duplicate active key ignored
    assert.equal(queue.enqueue('t-2'), false);
    // Items 4 and 5 queued
    assert.equal(queue.enqueue('t-4'), false);
    assert.equal(queue.enqueue('t-5'), false);
    // Duplicate queued key ignored
    assert.equal(queue.enqueue('t-4'), false);

    assert.equal(queue.activeCount, 3);
    assert.equal(queue.pendingCount, 2);
    assert.equal(queue.isQueued('t-4'), true);

    const promoted1 = queue.complete('t-1');
    assert.deepEqual(promoted1, ['t-4']);
    assert.equal(queue.activeCount, 3);
    assert.equal(queue.pendingCount, 1);

    // Pruning stale active key promotes remaining FIFO item
    const promoted2 = queue.prune(new Set(['t-2', 't-4', 't-5']));
    assert.deepEqual(promoted2, ['t-5']);
    assert.equal(queue.activeCount, 3);
    assert.equal(queue.pendingCount, 0);
  });

  it('throttles frames after 10s idle or in background, wakes immediately on new event, and honors off toggle', () => {
    const ctrl = new FrameCadenceController(1_000, 10_000, 166, 1_000);

    // Active within first 10s
    let d = ctrl.evaluate(1_016, false);
    assert.equal(d.mode, 'active');
    assert.equal(d.render, true);

    // After 10s idle -> throttled to ~166ms interval
    d = ctrl.evaluate(11_050, false);
    assert.equal(d.mode, 'idle');
    assert.equal(d.render, true);

    // Next 16ms frame skipped during idle
    d = ctrl.evaluate(11_066, false);
    assert.equal(d.mode, 'idle');
    assert.equal(d.render, false);

    // New event arrives -> wakes IMMEDIATELY to active 60fps
    ctrl.markActivity(11_070);
    d = ctrl.evaluate(11_082, false);
    assert.equal(d.mode, 'active');
    assert.equal(d.render, true);

    // Backgrounded -> background mode throttled
    ctrl.setHidden(true, 11_100);
    d = ctrl.evaluate(11_200, false);
    assert.equal(d.mode, 'background');
    assert.equal(d.render, false);
    d = ctrl.evaluate(12_200, false);
    assert.equal(d.mode, 'background');
    assert.equal(d.render, true);

    // Back to foreground -> active immediately
    ctrl.setHidden(false, 12_300);
    d = ctrl.evaluate(12_316, false);
    assert.equal(d.mode, 'active');
    assert.equal(d.render, true);

    // Animation toggle OFF -> never renders continuous frames
    ctrl.setAnimationsEnabled(false, 12_400);
    d = ctrl.evaluate(12_500, true);
    assert.equal(d.mode, 'off');
    assert.equal(d.render, false);
  });

  it('produces deterministic bounded values in fastIntHash01', () => {
    const a = fastIntHash01(42, 7, 3);
    const b = fastIntHash01(42, 7, 3);
    const c = fastIntHash01(42, 8, 3);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.ok(a >= 0 && a < 1);
    assert.ok(c >= 0 && c < 1);
  });
});
