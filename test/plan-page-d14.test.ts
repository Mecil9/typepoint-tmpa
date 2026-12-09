import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runCli } from '../src/cli.js';
import { readProjectConfig, writeProjectConfig } from '../src/core/config.js';
import {
  derivePlanItemDisplayStatus,
  indexPlanItemTasks,
  matchesFeatureStepFilter,
  shouldShowUncompiledHint,
} from '../src/core/planView.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';
import type { PlanItem, Step, Task } from '../src/types.js';

function makePlanItem(overrides: Partial<PlanItem> & Pick<PlanItem, 'id' | 'title'>): PlanItem {
  return {
    externalId: null,
    kind: 'feature',
    priority: 'P1',
    milestone: 'M1',
    source: null,
    acceptanceCriteria: null,
    status: 'open',
    taskId: null,
    ...overrides,
  };
}

function makeTask(id: number, overrides: Partial<Task> = {}): Task {
  const step: Step = overrides.step ?? 'queued';
  return {
    id,
    title: `Task #${id}`,
    agent: null,
    step,
    since: 1_700_000_000,
    planItemId: null,
    milestoneId: 'M1',
    priority: 'P1',
    acceptanceCriteria: null,
    externalId: null,
    history: [{ ts: 1_700_000_000, step, by: null }],
    ...overrides,
  };
}

describe('D14 Plan page linkage, completed hints, and config-driven goal', () => {
  it('never shows uncompiled compile-hint on completed features and filters done/queued accurately', () => {
    const doneFeature = makePlanItem({ id: 'f-done', title: 'Completed feature', status: 'done' });
    const openFeature = makePlanItem({ id: 'f-open', title: 'Pending feature', status: 'open' });
    const wipFeature = makePlanItem({ id: 'f-wip', title: 'WIP feature', status: 'in_progress' });

    const doneDerived = derivePlanItemDisplayStatus(doneFeature, []);
    assert.equal(doneDerived.status, 'done');
    assert.equal(shouldShowUncompiledHint(doneFeature, [], doneDerived.status), false);
    assert.equal(matchesFeatureStepFilter([], [], doneDerived.status, 'done'), true);
    assert.equal(matchesFeatureStepFilter([], [], doneDerived.status, 'queued'), false);

    const openDerived = derivePlanItemDisplayStatus(openFeature, []);
    assert.equal(openDerived.status, 'uncompiled');
    assert.equal(shouldShowUncompiledHint(openFeature, [], openDerived.status), true);
    assert.equal(matchesFeatureStepFilter([], [], openDerived.status, 'queued'), true);
    assert.equal(matchesFeatureStepFilter([], [], openDerived.status, 'done'), false);

    const wipDerived = derivePlanItemDisplayStatus(wipFeature, []);
    assert.equal(wipDerived.status, 'working');
    assert.equal(shouldShowUncompiledHint(wipFeature, [], wipDerived.status), false);
    assert.equal(matchesFeatureStepFilter([], [], wipDerived.status, 'working'), true);
  });

  it('attaches tasks with planItemId directly under their matching feature across id/externalId and milestones', () => {
    const items: PlanItem[] = [
      makePlanItem({ id: 'f-1', externalId: 'ext:F1', title: 'Feature One', milestone: 'M1' }),
      makePlanItem({ id: 'f-2', title: 'Feature Two', milestone: 'M2' }),
    ];
    const tasks: Task[] = [
      makeTask(10, { planItemId: 'f-1', milestoneId: 'M1', step: 'working' }),
      // Linked via item.externalId and different/null milestoneId — must still attach under f-1 and be claimed globally
      makeTask(11, { planItemId: 'ext:F1', milestoneId: null, step: 'queued' }),
      // Linked via planItemId to f-2 with mismatched milestoneId
      makeTask(12, { planItemId: 'f-2', milestoneId: 'M1', step: 'verify' }),
      // Truly standalone task (no planItemId)
      makeTask(13, { planItemId: null, milestoneId: 'M1', step: 'queued' }),
    ];

    const idx = indexPlanItemTasks(items, tasks);
    assert.deepEqual(
      (idx.byItemId.get('f-1') ?? []).map((t) => t.id),
      [10, 11],
    );
    assert.deepEqual(
      (idx.byItemId.get('f-2') ?? []).map((t) => t.id),
      [12],
    );
    assert.equal(idx.claimedTaskIds.has(10), true);
    assert.equal(idx.claimedTaskIds.has(11), true);
    assert.equal(idx.claimedTaskIds.has(12), true);
    assert.equal(idx.claimedTaskIds.has(13), false);

    // Once linked, f-1 must not show uncompiled hint
    const f1Linked = idx.byItemId.get('f-1')!;
    const f1Derived = derivePlanItemDisplayStatus(items[0], f1Linked);
    assert.equal(f1Derived.status, 'working');
    assert.equal(shouldShowUncompiledHint(items[0], f1Linked, f1Derived.status), false);
  });

  it('loads and syncs project goal from .tmpa/config.json and tmpa.config.json without wiping plan items', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-d14-cfg-'));
    try {
      // 1) Root tmpa.config.json picked up on init
      writeFileSync(join(dir, 'tmpa.config.json'), JSON.stringify({ goal: 'Goal from root config' }), 'utf8');
      const repo = HubRepository.init(dir, { name: 'cfg-test', lang: 'zh', gitignore: false });
      assert.equal(repo.getPlan().goal, 'Goal from root config');

      // Seed milestones & items so we prove goal updates preserve them
      repo.setPlan({
        goal: '',
        milestones: [{ id: 'm1', title: 'Milestone 1' }],
        items: [{ id: 'f1', title: 'Core feature', status: 'done' }],
      });

      // 2) Declarative .tmpa/config.json overrides & syncs into hub.db on open / syncProjectConfig
      writeProjectConfig(dir, { goal: 'Updated goal from .tmpa/config.json' });
      repo.close();

      const reopened = HubRepository.open(dir);
      try {
        const plan = reopened.getPlan();
        assert.equal(plan.goal, 'Updated goal from .tmpa/config.json');
        assert.equal(plan.milestones.length, 1);
        assert.equal(plan.items.length, 1);

        // 3) setPlanGoal persists to BOTH DB and .tmpa/config.json without wiping items
        const updated = reopened.setPlanGoal('Goal set via repository');
        assert.equal(updated.goal, 'Goal set via repository');
        assert.equal(updated.items.length, 1);
        assert.equal(readProjectConfig(dir).goal, 'Goal set via repository');
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports updating project goal via HTTP /api/plan/goal, /api/config, and CLI commands', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-d14-http-'));
    try {
      const repo = HubRepository.init(dir, { name: 'http-goal', lang: 'en', gitignore: false });
      repo.setPlan({
        goal: 'Initial goal',
        milestones: [{ id: 'm1', title: 'M1' }],
        items: [{ id: 'f1', title: 'Feature A', status: 'open' }],
      });
      repo.close();

      const srv = await startTmpaServer(dir, { port: 0, deputyIntervalMs: 0 });
      try {
        const base = srv.url;
        const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };

        // POST /api/plan/goal
        const r1 = await fetch(`${base}/api/plan/goal`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ goal: 'Goal via API' }),
        });
        assert.equal(r1.status, 200);
        const j1 = (await r1.json()) as { ok: boolean; goal: string };
        assert.equal(j1.ok, true);
        assert.equal(j1.goal, 'Goal via API');
        assert.equal(readProjectConfig(dir).goal, 'Goal via API');

        // POST /api/config
        const r2 = await fetch(`${base}/api/config`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ goal: 'Goal via /api/config' }),
        });
        assert.equal(r2.status, 200);
        const stRes = await fetch(`${base}/api/state`);
        const st = (await stRes.json()) as { plan: { goal: string; items: unknown[] } };
        assert.equal(st.plan.goal, 'Goal via /api/config');
        assert.equal(st.plan.items.length, 1);
      } finally {
        await srv.close();
      }

      // CLI tmpa config set --goal
      const code = await runCli(['config', 'set', '--goal', 'Goal via CLI config'], { cwd: dir });
      assert.equal(code, 0);
      assert.equal(readProjectConfig(dir).goal, 'Goal via CLI config');

      const verifyRepo = HubRepository.open(dir);
      try {
        assert.equal(verifyRepo.getPlan().goal, 'Goal via CLI config');
      } finally {
        verifyRepo.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
