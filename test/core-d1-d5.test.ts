import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeProjectConfig } from '../src/core/config.js';
import { compilePlanToTasks, inspectWorkflowGates } from '../src/core/plan-compiler.js';
import { HubRepository, isValidAgentName, normalizeMaxConcurrentWorkers } from '../src/db/repository.js';
import { AGENT_KINDS, agentLaunchArgs, buildHeadlessInvocation } from '../src/runtime/agents.js';
import { HeadlessAdapter } from '../src/runtime/headless.js';
import { ORCA_AGENT_IDS } from '../src/runtime/orca.js';
import type { Agent } from '../src/types.js';

function makeAgent(partial: Partial<Agent> & Pick<Agent, 'name' | 'role'>): Agent {
  return {
    name: partial.name,
    role: partial.role,
    kind: partial.kind ?? 'claude',
    runtime: partial.runtime ?? 'mcp',
    model: partial.model ?? null,
    permission: partial.permission ?? 'default',
    review: partial.review ?? false,
    pane: partial.pane ?? null,
    session: partial.session ?? null,
    createdBy: partial.createdBy ?? 'user',
  };
}

test('D1: concurrency cap supports up to 32 workers in repository and headless adapter', () => {
  assert.equal(normalizeMaxConcurrentWorkers(32), 32);
  assert.equal(normalizeMaxConcurrentWorkers(24), 24);
  assert.equal(normalizeMaxConcurrentWorkers(64), 32);
  assert.equal(normalizeMaxConcurrentWorkers(0), 1);

  const root = mkdtempSync(join(tmpdir(), 'tmpa-d1-'));
  try {
    const repo = HubRepository.init(root, { name: 'd1-proj', maxConcurrentWorkers: 32, runtime: 'mcp' });
    assert.equal(repo.getProject().maxConcurrentWorkers, 32);
    repo.updateProjectSettings({ maxConcurrentWorkers: 28 });
    assert.equal(repo.getProject().maxConcurrentWorkers, 28);
    repo.close();

    const headless = new HeadlessAdapter({ maxConcurrentWorkers: 32 });
    assert.equal(headless.getMetrics().maxConcurrentWorkers, 32);
    headless.setMaxConcurrentWorkers(24);
    assert.equal(headless.getMetrics().maxConcurrentWorkers, 24);
    headless.setMaxConcurrentWorkers(99);
    assert.equal(headless.getMetrics().maxConcurrentWorkers, 32);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('D2: member names support Chinese characters in team upsert, plan compile, and events', () => {
  assert.equal(isValidAgentName('前端开发'), true);
  assert.equal(isValidAgentName('审查员1号'), true);
  assert.equal(isValidAgentName('core-ui'), true);
  assert.equal(isValidAgentName(''), false);
  assert.equal(isValidAgentName('123bad'), false);
  assert.equal(isValidAgentName('bad name'), false);

  const root = mkdtempSync(join(tmpdir(), 'tmpa-d2-'));
  try {
    const repo = HubRepository.init(root, { name: 'd2-proj', lang: 'zh', runtime: 'mcp' });
    repo.upsertTeam({
      orchestrator: makeAgent({ name: '总控', role: '总控编排', kind: 'claude' }),
      agents: [
        makeAgent({ name: '前端开发', role: 'UI 前端', kind: 'codex' }),
        makeAgent({ name: '独立审查', role: '代码审查', kind: 'gemini', review: true }),
      ],
    });
    const team = repo.getTeam();
    assert.equal(team.orchestrator?.name, '总控');
    assert.deepEqual(
      team.agents.map((a) => a.name),
      ['前端开发', '独立审查'],
    );

    repo.setPlan({
      goal: '中文成员编排测试',
      milestones: [{ id: 'm1', title: '节点一', due: null }],
      items: [
        {
          id: 'f1',
          externalId: null,
          kind: 'feature',
          title: '[前端开发] 登录页原型与实现',
          priority: 'P0',
          milestone: 'm1',
          source: null,
          acceptanceCriteria: null,
          dependsOn: [],
          status: 'open',
          taskId: null,
        },
      ],
    });

    const compiled = compilePlanToTasks(repo, { includeDesign: false, includeMilestoneTest: false, syncDocs: false });
    assert.equal(compiled.created.length, 1);
    assert.equal(compiled.created[0].owner, '前端开发');
    assert.match(compiled.created[0].title, /^\[前端开发\] \[开发\] 登录页原型与实现$/);
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('D3: AgentKind includes antigravity and agy across agent specs, headless invocation, and Orca map', () => {
  assert.ok(AGENT_KINDS.includes('antigravity'));
  assert.ok(AGENT_KINDS.includes('agy'));
  assert.equal(ORCA_AGENT_IDS.antigravity, 'antigravity');
  assert.equal(ORCA_AGENT_IDS.agy, 'agy');

  const ag1 = makeAgent({ name: 'neon', role: 'developer', kind: 'antigravity', model: 'gemini-3-pro' });
  const ag2 = makeAgent({ name: 'agy-dev', role: 'developer', kind: 'agy', model: 'gemini-3-flash' });
  assert.deepEqual(agentLaunchArgs(ag1), ['--model', 'gemini-3-pro']);
  assert.deepEqual(agentLaunchArgs(ag2), ['--model', 'gemini-3-flash']);

  const inv1 = buildHeadlessInvocation(ag1, 'Run tests');
  assert.ok(inv1.args.includes('-p'));
  assert.ok(inv1.args.includes('Run tests'));

  const root = mkdtempSync(join(tmpdir(), 'tmpa-d3-'));
  try {
    const repo = HubRepository.init(root, { name: 'd3-proj', runtime: 'mcp' });
    repo.upsertTeam({
      orchestrator: makeAgent({ name: 'lead', role: 'Orchestrator', kind: 'antigravity' }),
      agents: [makeAgent({ name: 'worker', role: 'Engineer', kind: 'agy' })],
    });
    const team = repo.getTeam();
    assert.equal(team.orchestrator?.kind, 'antigravity');
    assert.equal(team.agents[0].kind, 'agy');
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('D4: plan compile distributes milestone test tasks across multiple reviewers instead of one', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-d4-'));
  try {
    const repo = HubRepository.init(root, { name: 'd4-proj', lang: 'en', runtime: 'mcp' });
    repo.upsertTeam({
      orchestrator: makeAgent({ name: 'lead', role: 'Orchestrator' }),
      agents: [
        makeAgent({ name: 'dev1', role: 'Backend Engineer' }),
        makeAgent({ name: 'rev1', role: 'Reviewer 1', review: true }),
        makeAgent({ name: 'rev2', role: 'Reviewer 2', review: true }),
        makeAgent({ name: 'rev3', role: 'Reviewer 3', review: true }),
      ],
    });
    repo.setPlan({
      goal: 'Multi-milestone review balancing',
      milestones: [
        { id: 'm1', title: 'M1', due: null },
        { id: 'm2', title: 'M2', due: null },
        { id: 'm3', title: 'M3', due: null },
      ],
      items: [
        { id: 'f1', externalId: null, kind: 'feature', title: 'Core A', priority: 'P0', milestone: 'm1', source: null, acceptanceCriteria: null, dependsOn: [], status: 'open', taskId: null },
        { id: 'f2', externalId: null, kind: 'feature', title: 'Core B', priority: 'P0', milestone: 'm2', source: null, acceptanceCriteria: null, dependsOn: [], status: 'open', taskId: null },
        { id: 'f3', externalId: null, kind: 'feature', title: 'Core C', priority: 'P0', milestone: 'm3', source: null, acceptanceCriteria: null, dependsOn: [], status: 'open', taskId: null },
      ],
    });

    const res = compilePlanToTasks(repo, { includeDesign: false, includeMilestoneTest: true, syncDocs: false });
    const testTasks = res.created.filter((c) => c.phase === 'test');
    assert.equal(testTasks.length, 3);
    assert.deepEqual(
      testTasks.map((t) => t.owner),
      ['rev1', 'rev2', 'rev3'],
    );
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('D5: workflowGates supports configurable PRD and architecture file/directory paths in config', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-d5-'));
  try {
    const repo = HubRepository.init(root, { name: 'd5-proj', runtime: 'mcp' });
    mkdirSync(join(root, 'specs', 'product'), { recursive: true });
    mkdirSync(join(root, 'specs', 'arch'), { recursive: true });
    writeFileSync(join(root, 'specs', 'product', 'overview.md'), '# Product Spec\nContent', 'utf8');
    writeFileSync(join(root, 'specs', 'arch', 'system-map.html'), '<!doctype html><title>Arch</title>', 'utf8');

    // Before config: default docs/PRD.md & docs/ARCHITECTURE.md are missing
    const before = inspectWorkflowGates(root, repo.getProjectState());
    assert.equal(before.gates.find((g) => g.key === 'prd_ready')?.done, false);
    assert.equal(before.gates.find((g) => g.key === 'arch_ready')?.done, false);

    // After configuring workflowGates paths in .tmpa/config.json: both gates pass!
    writeProjectConfig(root, {
      workflowGates: {
        prdPaths: ['specs/product/overview.md'],
        archPaths: ['specs/arch'],
      },
    });
    const after = inspectWorkflowGates(root, repo.getProjectState());
    assert.equal(after.gates.find((g) => g.key === 'prd_ready')?.done, true);
    assert.equal(after.gates.find((g) => g.key === 'prd_ready')?.detail, 'specs/product/overview.md');
    assert.equal(after.gates.find((g) => g.key === 'arch_ready')?.done, true);
    assert.equal(after.gates.find((g) => g.key === 'arch_ready')?.detail, 'specs/arch/system-map.html');
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
