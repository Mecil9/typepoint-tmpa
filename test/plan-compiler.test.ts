import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { compilePlanToTasks, inspectWorkflowGates } from '../src/core/plan-compiler.js';
import { HubRepository } from '../src/db/repository.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-compile-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('6-Gate 0->1 Workflow & Plan-to-Tasks Compiler', () => {
  it('progresses workflowGates cleanly through all 6 mandatory kickoff stages', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'gate-proj', lang: 'zh', runtime: 'headless' });
    try {
      let gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.readyForExecution, false);
      assert.equal(gates.nextStep, 'write_prd');

      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'PRD.md'), '# PRD\nCore goals & requirements.\n', 'utf8');
      gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.nextStep, 'draw_architecture');

      writeFileSync(join(dir, 'docs', 'ARCHITECTURE.md'), '# Architecture\nClient -> Server -> SQLite.\n', 'utf8');
      gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.nextStep, 'define_features');

      repo.setPlan({
        goal: 'Ship V1 cleanly',
        milestones: [{ id: 'm1', title: 'M1 Core' }],
        items: [{ id: 'f1', title: 'Build API & auth', priority: 'P0', milestone: 'm1' }],
      });
      gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.nextStep, 'staff_team');

      repo.upsertTeam({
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
            name: 'be',
            role: 'Backend Engineer',
            kind: 'codex',
            runtime: 'mcp',
            model: null,
            permission: 'auto',
            review: false,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
          {
            name: 'rv',
            role: 'Independent Reviewer',
            kind: 'pi',
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: true,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
        ],
      });
      gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.nextStep, 'compile_plan_tasks');
      assert.deepEqual(gates.uncompiledPlanItemIds, ['f1']);
      assert.equal(gates.hasReviewer, true);

      const res = compilePlanToTasks(repo, { ownerMap: { f1: 'be' } });
      assert.equal(res.created.length, 3); // design -> dev -> milestone test
      assert.equal(res.workflowGatesAfter.readyForExecution, true);
      assert.equal(res.workflowGatesAfter.nextStep, 'execute_tasks');
      assert.deepEqual(res.workflowGatesAfter.uncompiledPlanItemIds, []);
    } finally {
      repo.close();
    }
  });

  it('compiles M1/M2 features into Design -> Dev -> Milestone Test DAG, enforces idempotency & incremental V2 compile', async () => {
    const dir = makeTempDir('tmpa-compile-dag-');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'PRD.md'), '# PRD\nCamera & Console\n', 'utf8');
    writeFileSync(join(dir, 'docs', 'ARCHITECTURE.md'), '# Arch\nESP32 + Node + Web\n', 'utf8');

    const repo = HubRepository.init(dir, { name: 'dag-proj', lang: 'zh', runtime: 'mcp' });
    repo.upsertTeam({
      orchestrator: {
        name: 'lead',
        role: 'Orchestrator',
        kind: 'gemini',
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
          name: 'ui-ux',
          role: 'UI/UX Designer & Frontend',
          kind: 'gemini',
          runtime: 'mcp',
          model: null,
          permission: 'auto',
          review: false,
          pane: null,
          session: null,
          createdBy: 'tmpa',
        },
        {
          name: 'be-api',
          role: 'Backend REST & SQLite',
          kind: 'codex',
          runtime: 'mcp',
          model: null,
          permission: 'auto',
          review: false,
          pane: null,
          session: null,
          createdBy: 'tmpa',
        },
        {
          name: 'qa-test',
          role: 'QA & Integration Testing',
          kind: 'codex',
          runtime: 'mcp',
          model: null,
          permission: 'auto',
          review: false,
          pane: null,
          session: null,
          createdBy: 'tmpa',
        },
        {
          name: 'rv',
          role: 'Independent Code Reviewer',
          kind: 'pi',
          runtime: 'mcp',
          model: null,
          permission: 'default',
          review: true,
          pane: null,
          session: null,
          createdBy: 'tmpa',
        },
      ],
    });
    repo.setPlan({
      goal: 'Deliver V1 cleanly',
      milestones: [
        { id: 'm1', title: 'M1 Backend Core' },
        { id: 'm2', title: 'M2 Web Console' },
      ],
      items: [
        {
          id: 'f2',
          title: '实现 Web 前端管理页与原型联动',
          priority: 'P1',
          milestone: 'm2',
          dependsOn: ['f1'],
        },
        {
          id: 'f1',
          title: '实现 SQLite WAL 存储与设备心跳 API',
          priority: 'P0',
          milestone: 'm1',
        },
      ],
    });

    // Dry run must preview full DAG without mutating hub.db
    const preview = compilePlanToTasks(repo, {
      dryRun: true,
      ownerMap: { f1: 'be-api', f2: 'ui-ux' },
    });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.created.length, 6); // M1 (design + dev + test) + M2 (design + dev + test)
    assert.equal(repo.getTasks().tasks.length, 0);
    repo.close();

    // Execute via MCP tool tmpa_plan_compile
    const mcp = new TmpaMcpHandler({ cwd: dir, env: { PATH: '' } });
    const compiled = (await mcp.callTool('tmpa_plan_compile', {
      root: dir,
      ownerMap: { f1: 'be-api', f2: 'ui-ux' },
    })) as {
      created: Array<{ id: number; phase: string; planItemId: string | null; dependsOn: number[]; owner: string | null; title: string }>;
      syncedDocs: boolean;
      workflowGatesAfter: { readyForExecution: boolean; nextStep: string };
    };

    assert.equal(compiled.syncedDocs, true);
    assert.equal(compiled.workflowGatesAfter.readyForExecution, true);
    assert.equal(compiled.workflowGatesAfter.nextStep, 'execute_tasks');
    assert.equal(compiled.created.length, 6);

    const f1Design = compiled.created.find((t) => t.phase === 'design' && t.title.includes('SQLite'))!;
    const f1Dev = compiled.created.find((t) => t.phase === 'dev' && t.planItemId === 'f1')!;
    const m1Test = compiled.created.find((t) => t.phase === 'test' && t.title.includes('M1 Backend Core'))!;
    const f2Design = compiled.created.find((t) => t.phase === 'design' && t.title.includes('Web 前端'))!;
    const f2Dev = compiled.created.find((t) => t.phase === 'dev' && t.planItemId === 'f2')!;
    const m2Test = compiled.created.find((t) => t.phase === 'test' && t.title.includes('M2 Web Console'))!;

    assert.equal(f1Design.owner, 'be-api');
    assert.equal(f1Dev.owner, 'be-api');
    assert.deepEqual(f1Dev.dependsOn, [f1Design.id]);
    assert.equal(m1Test.owner, 'qa-test');
    assert.deepEqual(m1Test.dependsOn, [f1Dev.id]);

    // M2 item f2 depends on f1 dev task; f2 dev depends on f1 dev + f2 design!
    assert.equal(f2Design.owner, 'ui-ux');
    assert.deepEqual(f2Design.dependsOn, [f1Dev.id]);
    assert.equal(f2Dev.owner, 'ui-ux');
    assert.deepEqual(f2Dev.dependsOn, [f1Dev.id, f2Design.id]);
    assert.deepEqual(m2Test.dependsOn, [f2Dev.id]);

    // Verify docs/PROJECT-PLAN.md received linked <!-- task:#N --> markers
    const planDoc = readFileSync(join(dir, 'docs', 'PROJECT-PLAN.md'), 'utf8');
    assert.match(planDoc, new RegExp(`<!-- task:#${f1Dev.id} -->`));
    assert.match(planDoc, new RegExp(`<!-- task:#${f2Dev.id} -->`));

    // Verify tmpa_status reports workflowGates
    const status = (await mcp.callTool('tmpa_status', { root: dir })) as {
      workflowGates: { readyForExecution: boolean; gates: Array<{ key: string; done: boolean }> };
    };
    assert.equal(status.workflowGates.readyForExecution, true);
    assert.equal(status.workflowGates.gates.length, 6);

    // Idempotency: re-running compile creates 0 new tasks and updates 0 existing tasks
    const secondRun = (await mcp.callTool('tmpa_plan_compile', {
      root: dir,
      ownerMap: { f1: 'be-api', f2: 'ui-ux' },
    })) as { created: unknown[]; updated: unknown[]; skipped: unknown[] };
    assert.equal(secondRun.created.length, 0);
    assert.equal(secondRun.updated.length, 0);
    assert.ok(secondRun.skipped.length >= 4);

    // Incremental feature change: add f3 in M2 -> compiles ONLY f3 design + dev while keeping existing tasks
    const repo2 = HubRepository.open(dir);
    try {
      repo2.setPlan({
        goal: 'Deliver V1 + V2 notification',
        milestones: [
          { id: 'm1', title: 'M1 Backend Core' },
          { id: 'm2', title: 'M2 Web Console' },
        ],
        items: [
          { id: 'f1', title: '实现 SQLite WAL 存储与设备心跳 API', priority: 'P0', milestone: 'm1', taskId: f1Dev.id },
          { id: 'f2', title: '实现 Web 前端管理页与原型联动', priority: 'P1', milestone: 'm2', dependsOn: ['f1'], taskId: f2Dev.id },
          { id: 'f3', title: '实现 Webhook 与 SSE 实时告警', priority: 'P0', milestone: 'm2', dependsOn: ['f1'] },
        ],
      });
      const incremental = compilePlanToTasks(repo2, { ownerMap: { f3: 'be-api' } });
      assert.equal(incremental.created.length, 2); // f3 design + f3 dev
      assert.ok(incremental.created.every((c) => c.owner === 'be-api'));
      // Existing queued m2:test task also picks up f3Dev dependency cleanly
      assert.equal(incremental.updated.length, 1);
      assert.equal(incremental.updated[0].externalId, 'milestone:m2:test');
      assert.ok(incremental.updated[0].dependsOn.some((id) => id === incremental.created[1].id));
    } finally {
      repo2.close();
    }
  });

  it('accepts docs/REQUIREMENTS.md as PRD gate and syncs modified queued tasks without touching working ones', () => {
    const dir = makeTempDir('tmpa-compile-req-sync-');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'REQUIREMENTS.md'), '# Requirements\nDevice specs.\n', 'utf8');
    writeFileSync(join(dir, 'docs', 'ARCHITECTURE.md'), '# Arch\nESP32 -> Server.\n', 'utf8');

    const repo = HubRepository.init(dir, { name: 'req-sync', lang: 'zh', runtime: 'mcp' });
    try {
      const gates = inspectWorkflowGates(dir, repo.getProjectState());
      assert.equal(gates.gates.find((g) => g.key === 'prd_ready')?.done, true);
      assert.equal(gates.gates.find((g) => g.key === 'prd_ready')?.detail, 'docs/REQUIREMENTS.md');

      repo.upsertTeam({
        orchestrator: {
          name: 'lead',
          role: 'Orchestrator',
          kind: 'gemini',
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
            name: 'fw-uplink',
            role: 'Firmware Uplink',
            kind: 'codex',
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: false,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
          {
            name: 'rv',
            role: 'Reviewer',
            kind: 'pi',
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: true,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
        ],
      });

      repo.setPlan({
        goal: 'Sync changed queued features',
        milestones: [{ id: 'm1', title: 'M1 Uplink' }],
        items: [
          { id: 'f1', title: '[fw-uplink] 基础固件路由', priority: 'P0', milestone: 'm1' },
          { id: 'f2', title: '[fw-uplink] 实现 Wi-Fi 与 4G 双通道', priority: 'P1', milestone: 'm1', dependsOn: ['f1'] },
        ],
      });
      // Simulate pre-existing tasks (no design phase) where #1 is already working and #2 is queued
      const compiled1 = compilePlanToTasks(repo, { includeDesign: false, includeMilestoneTest: false });
      assert.equal(compiled1.created.length, 2);
      const t1Id = compiled1.created[0].id;
      const t2Id = compiled1.created[1].id;
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fw-uplink', task: t1Id, text: 'Go' });
      repo.recordEvent({ who: 'fw-uplink', kind: 'start', task: t1Id, text: 'Working' });

      // Update BOTH f1 (working -> must NOT change) and f2 (queued -> MUST update title & priority)
      repo.setPlan({
        goal: 'Sync changed queued features',
        milestones: [{ id: 'm1', title: 'M1 Uplink' }],
        items: [
          { id: 'f1', title: '[fw-uplink] 已改名的运行中任务', priority: 'P2', milestone: 'm1', taskId: t1Id },
          { id: 'f2', title: '[fw-uplink] 优先调通 Wi-Fi 局域网通道', priority: 'P0', milestone: 'm1', dependsOn: ['f1'], taskId: t2Id },
        ],
      });

      const recompiled = compilePlanToTasks(repo, { includeDesign: false, includeMilestoneTest: false });
      assert.equal(recompiled.created.length, 0);
      assert.equal(recompiled.updated.length, 1);
      assert.equal(recompiled.updated[0].id, t2Id);
      assert.match(recompiled.updated[0].title, /优先调通 Wi-Fi 局域网通道/);
      assert.equal(recompiled.updated[0].priority, 'P0');

      const tasksAfter = repo.getTasks().tasks;
      assert.match(tasksAfter.find((t) => t.id === t1Id)!.title, /基础固件路由/); // untouched!
      assert.equal(tasksAfter.find((t) => t.id === t1Id)!.priority, 'P0');
      assert.match(tasksAfter.find((t) => t.id === t2Id)!.title, /优先调通 Wi-Fi 局域网通道/);
      assert.equal(tasksAfter.find((t) => t.id === t2Id)!.priority, 'P0');
    } finally {
      repo.close();
    }
  });
});
