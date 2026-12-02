import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyTaskEvent, readyQueuedTasks, validatePlanDag } from '../src/core/tasks.js';
import { HubRepository, RepositoryError } from '../src/db/repository.js';
import { applySchema } from '../src/db/schema.js';
import {
  PLAN_DOC_FILENAME,
  seedInitialArtifacts,
  syncPlanToRepoDocs,
  syncRepoDocsToHub,
} from '../src/io/sync.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';
import type { TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-sync-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTeamProposal(): TeamState {
  return {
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
        role: 'Developer',
        kind: 'codex',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'user',
      },
      {
        name: 'be',
        role: 'Backend Developer',
        kind: 'codex',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'user',
      },
    ],
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('docs <-> hub.db bidirectional sync & Task DAG', () => {
  it('maintains byte-for-byte round-trip idempotency across DB -> MD -> DB -> MD', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'roundtrip-app', lang: 'zh', verifyMode: 'human' });
    try {
      repo.setPlan({
        goal: 'Ship reliable bidirectional docs sync',
        milestones: [
          { id: 'M1', title: 'Foundation', due: '2026-12-10' },
          { id: 'M2', title: 'Automation', due: null },
        ],
        items: [
          { id: 'P-001', title: 'Initialize schema', priority: 'P0', milestone: 'M1', status: 'done' },
          { id: 'P-002', title: 'Build sync engine', priority: 'P0', milestone: 'M1', dependsOn: ['P-001'], status: 'open' },
          { id: 'P-003', title: 'Add watcher daemon', priority: 'P1', milestone: 'M2', dependsOn: ['P-002'], status: 'open' },
        ],
      });

      const firstWrite = syncPlanToRepoDocs(repo);
      assert.equal(firstWrite.created, true);
      assert.equal(firstWrite.changed, true);
      assert.equal(firstWrite.milestonesWritten, 2);
      assert.equal(firstWrite.itemsWritten, 3);

      const snapshot1 = readFileSync(firstWrite.file, 'utf8');

      const pulled = syncRepoDocsToHub(repo);
      assert.equal(pulled.found, true);
      assert.equal(pulled.goalUpdated, false);
      assert.equal(pulled.milestonesAdded, 0);
      assert.equal(pulled.milestonesUpdated, 0);
      assert.equal(pulled.itemsAdded, 0);
      assert.equal(pulled.itemsUpdated, 0);
      assert.equal(pulled.unchanged, 3);

      const secondWrite = syncPlanToRepoDocs(repo);
      assert.equal(secondWrite.created, false);
      assert.equal(secondWrite.changed, false);

      const snapshot2 = readFileSync(firstWrite.file, 'utf8');
      assert.equal(snapshot2, snapshot1);

      const plan = repo.getPlan();
      assert.equal(plan.items.length, 3);
      assert.deepEqual(plan.items[1].dependsOn, ['P-001']);
      assert.deepEqual(plan.items[2].dependsOn, ['P-002']);
    } finally {
      repo.close();
    }
  });

  it('preserves user unmanaged prose and unrelated docs files on DB -> docs updates', () => {
    const dir = makeTempDir();
    const docsDir = join(dir, 'docs');
    mkdirSync(docsDir, { recursive: true });
    const unrelatedFile = join(docsDir, 'DESIGN-NOTES.md');
    writeFileSync(unrelatedFile, '# Custom Architecture Notes\n\nKeep me untouched.\n', 'utf8');

    const repo = HubRepository.init(dir, { name: 'preserve-app', lang: 'en', verifyMode: 'none' });
    try {
      repo.setPlan({
        goal: 'Initial Goal',
        milestones: [{ id: 'M1', title: 'Phase 1', due: null }],
        items: [{ id: 'P-001', title: 'Task A', priority: 'P0', milestone: 'M1' }],
      });

      const res1 = syncPlanToRepoDocs(repo, docsDir);
      const original = readFileSync(res1.file, 'utf8');
      const customized = original
        .replace('# preserve-app — Project Plan', '# Custom Title\n\nIntro paragraph written by human.')
        .replace(
          '<!-- Write free-form notes, design rationale, or links below. Managed blocks above are synced with .tmpa/hub.db. -->',
          '## User Rationale\n- Must remain byte-for-byte identical.',
        );
      writeFileSync(res1.file, customized, 'utf8');

      repo.setPlan({
        goal: 'Updated Goal v2',
        milestones: [{ id: 'M1', title: 'Phase 1', due: '2026-12-20' }],
        items: [
          { id: 'P-001', title: 'Task A', priority: 'P0', milestone: 'M1', status: 'done' },
          { id: 'P-002', title: 'Task B', priority: 'P1', milestone: 'M1', dependsOn: ['P-001'] },
        ],
      });

      const res2 = syncPlanToRepoDocs(repo, docsDir);
      assert.equal(res2.changed, true);

      const after = readFileSync(res1.file, 'utf8');
      assert.ok(after.includes('Intro paragraph written by human.'));
      assert.ok(after.includes('## User Rationale\n- Must remain byte-for-byte identical.'));
      assert.ok(after.includes('> Goal: Updated Goal v2'));
      assert.ok(after.includes('- [x] [P-001] [P0] Task A'));
      assert.ok(after.includes('- [ ] [P-002] [P1] Task B (depends: P-001)'));
      assert.equal(readFileSync(unrelatedFile, 'utf8'), '# Custom Architecture Notes\n\nKeep me untouched.\n');
    } finally {
      repo.close();
    }
  });

  it('syncs Markdown edits into active Task without resetting working progress or history', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'active-task-sync', lang: 'en', verifyMode: 'human' });
    try {
      repo.upsertTeam(createTeamProposal());
      repo.setPlan({
        goal: 'Active Task Preservation',
        milestones: [{ id: 'M1', title: 'Delivery' }],
        items: [{ id: 'P-001', title: 'Original feature title', priority: 'P1', milestone: 'M1' }],
      });

      const createdTask = repo.addTask('Original feature title', {
        planItemId: 'P-001',
        milestoneId: 'M1',
        priority: 'P1',
      });
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: createdTask.id, text: 'Go' });
      repo.recordEvent({ who: 'fe', kind: 'start', task: createdTask.id, text: 'Started work' });

      const { file } = syncPlanToRepoDocs(repo);
      const md = readFileSync(file, 'utf8');
      const editedMd = md.replace(
        '- [ ] [P-001] [P1] Original feature title <!-- task:#1 -->',
        '- [ ] [P-001] [P0] Refined feature title <!-- task:#1 -->\n- [ ] Added directly in Markdown P2',
      );
      writeFileSync(file, editedMd, 'utf8');

      const syncRes = syncRepoDocsToHub(repo);
      assert.equal(syncRes.found, true);
      assert.equal(syncRes.itemsUpdated, 1);
      assert.equal(syncRes.itemsAdded, 1);
      assert.equal(syncRes.tasksTitleSynced, 1);

      const state = repo.getProjectState();
      const item1 = state.plan.items.find((i) => i.id === 'P-001')!;
      assert.equal(item1.title, 'Refined feature title');
      assert.equal(item1.priority, 'P0');
      assert.equal(item1.status, 'in_progress');
      assert.equal(item1.taskId, createdTask.id);

      const liveTask = state.tasks.tasks.find((t) => t.id === createdTask.id)!;
      assert.equal(liveTask.title, 'Refined feature title');
      assert.equal(liveTask.priority, 'P0');
      assert.equal(liveTask.step, 'working');
      assert.equal(liveTask.agent, 'fe');
      assert.deepEqual(
        liveTask.history.map((h) => h.step),
        ['queued', 'dispatched', 'working'],
      );
    } finally {
      repo.close();
    }
  });

  it('rejects PlanItem DAG cycles/unknown deps and blocks dispatching Tasks with unmet dependencies', () => {
    const unknownRes = validatePlanDag([{ id: 'A', dependsOn: ['MISSING'] }]);
    assert.equal(unknownRes.ok, false);
    if (!unknownRes.ok) assert.equal(unknownRes.reason, 'unknown_dep');

    const cycleRes = validatePlanDag([
      { id: 'A', dependsOn: ['B'] },
      { id: 'B', dependsOn: ['A'] },
    ]);
    assert.equal(cycleRes.ok, false);
    if (!cycleRes.ok) assert.equal(cycleRes.reason, 'cycle');

    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'dag-app', lang: 'zh', verifyMode: 'none' });
    try {
      repo.upsertTeam(createTeamProposal());
      assert.throws(
        () =>
          repo.setPlan({
            goal: 'Cyclic plan',
            milestones: [{ id: 'M1', title: 'M1' }],
            items: [
              { id: 'A', title: 'Task A', milestone: 'M1', dependsOn: ['B'] },
              { id: 'B', title: 'Task B', milestone: 'M1', dependsOn: ['A'] },
            ],
          }),
        (err: unknown) => err instanceof RepositoryError && err.code === 'invalid_plan_dag',
      );

      repo.setPlan({
        goal: 'Valid DAG',
        milestones: [{ id: 'M1', title: 'M1' }],
        items: [
          { id: 'A', title: 'Foundation', milestone: 'M1' },
          { id: 'B', title: 'Dependent', milestone: 'M1', dependsOn: ['A'] },
        ],
      });
      const { file } = syncPlanToRepoDocs(repo);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace('- [ ] [A] [P1] Foundation', '- [ ] [A] [P1] Foundation (depends: B)'),
        'utf8',
      );
      assert.throws(
        () => syncRepoDocsToHub(repo),
        (err: unknown) => err instanceof RepositoryError && err.code === 'invalid_plan_dag',
      );
      // Transaction rolled back cleanly.
      assert.deepEqual(repo.getPlan().items.find((i) => i.id === 'A')?.dependsOn, []);

      const t1 = repo.addTask('Foundation task', { priority: 'P1' });
      const t2 = repo.addTask('Dependent task', { priority: 'P0', dependsOn: [t1.id] });

      assert.deepEqual(
        readyQueuedTasks(repo.getTasks()).map((t) => t.id),
        [t1.id],
      );

      const team = repo.getTeam();
      const blockedDispatch = applyTaskEvent(
        repo.getTasks(),
        { ts: 100, who: 'lead', kind: 'dispatch', to: 'be', task: t2.id, text: 'Try early', file: null },
        team,
        'none',
      );
      assert.equal(blockedDispatch.error, 'deps_unmet');

      assert.throws(
        () => repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'be', task: t2.id, text: 'Early' }),
        (err: unknown) => err instanceof RepositoryError && err.rule === 'deps_unmet',
      );

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: t1.id, text: 'Do t1' });
      repo.recordEvent({ who: 'fe', kind: 'start', task: t1.id, text: 'Start t1' });
      repo.recordEvent({ who: 'fe', kind: 'deliver', task: t1.id, text: 'Deliver t1' });
      repo.recordEvent({ who: 'lead', kind: 'accept', task: t1.id, text: 'Done t1' });

      assert.deepEqual(
        readyQueuedTasks(repo.getTasks()).map((t) => t.id),
        [t2.id],
      );
      const okDispatch = repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'be', task: t2.id, text: 'Now ready' });
      assert.equal(okDispatch.state.tasks.find((t) => t.id === t2.id)?.step, 'dispatched');
    } finally {
      repo.close();
    }
  });

  it('seeds PROJECT-PLAN.md + ARCHITECTURE.md and preserves ARCHITECTURE.md unless overwriteArchitecture=true', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'seed-app', lang: 'zh', verifyMode: 'human' });
    try {
      const seeded = seedInitialArtifacts(repo, undefined, {
        goal: 'Build v3 mission control',
        milestones: [{ id: 'M1', title: 'Core Engine', due: '2026-12-15' }],
        items: [
          { id: 'WP-1', title: 'Setup doctor & skills', priority: 'P0', milestone: 'M1', status: 'done' },
          { id: 'WP-2', title: 'Docs sync engine', priority: 'P0', milestone: 'M1', dependsOn: ['WP-1'] },
        ],
        architectureMd: '# Architecture\n\nInitial draft.',
      });

      assert.equal(existsSync(seeded.planFile), true);
      assert.ok(seeded.architectureFile && existsSync(seeded.architectureFile));
      assert.equal(seeded.architectureCreated, true);

      const docs = repo.listKbDocs();
      assert.ok(docs.some((d) => d.id === 'doc-project-plan' && d.path === `docs/${PLAN_DOC_FILENAME}`));
      assert.ok(docs.some((d) => d.id === 'doc-architecture' && d.path === 'docs/ARCHITECTURE.md'));

      writeFileSync(seeded.architectureFile!, '# Architecture\n\nUser refined diagram notes.\n', 'utf8');

      const reseeded = seedInitialArtifacts(repo, undefined, {
        goal: 'Build v3 mission control',
        milestones: [{ id: 'M1', title: 'Core Engine', due: '2026-12-15' }],
        items: [{ id: 'WP-1', title: 'Setup doctor & skills', priority: 'P0', milestone: 'M1', status: 'done' }],
        architectureMd: '# Should Not Overwrite',
      });
      assert.equal(reseeded.architectureCreated, false);
      assert.equal(readFileSync(seeded.architectureFile!, 'utf8'), '# Architecture\n\nUser refined diagram notes.\n');
    } finally {
      repo.close();
    }
  });

  it('auto-syncs via tmpa_plan_set and supports tmpa_sync & dependsOn in MCP server', async () => {
    const dir = makeTempDir();
    const handler = new TmpaMcpHandler({ cwd: dir, env: { PATH: '' } });

    await handler.callTool('tmpa_init', { root: dir, name: 'mcp-sync-proj', verifyMode: 'none' });
    await handler.callTool('tmpa_plan_set', {
      root: dir,
      goal: 'MCP Sync Goal',
      milestones: [{ id: 'M1', title: 'MCP M1' }],
      items: [
        { id: 'P-001', title: 'Base item', priority: 'P0', milestone: 'M1' },
        { id: 'P-002', title: 'Child item', priority: 'P1', milestone: 'M1', dependsOn: ['P-001'] },
      ],
    });

    const planFile = join(dir, 'docs', PLAN_DOC_FILENAME);
    assert.equal(existsSync(planFile), true);
    const mdBefore = readFileSync(planFile, 'utf8');
    assert.ok(mdBefore.includes('- [ ] [P-002] [P1] Child item (depends: P-001)'));

    writeFileSync(
      planFile,
      mdBefore.replace('- [ ] [P-001] [P0] Base item', '- [x] [P-001] [P0] Base item'),
      'utf8',
    );

    const syncRes = (await handler.callTool('tmpa_sync', { root: dir, direction: 'both' })) as {
      fromDocs: { itemsUpdated: number };
      toDocs: { changed: boolean };
    };
    assert.equal(syncRes.fromDocs.itemsUpdated, 1);

    const t1 = (await handler.callTool('tmpa_task_add', { root: dir, title: 'T1' })) as { id: number };
    const t2 = (await handler.callTool('tmpa_task_add', {
      root: dir,
      title: 'T2',
      dependsOn: [t1.id],
    })) as { id: number; dependsOn: number[] };
    assert.deepEqual(t2.dependsOn, [t1.id]);
  });

  it('migrates legacy SQLite tables missing depends_on_json cleanly in applySchema', () => {
    const dir = makeTempDir();
    const dbFile = join(dir, '.tmpa', 'hub.db');
    mkdirSync(join(dir, '.tmpa'), { recursive: true });
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, lang TEXT NOT NULL, verify_mode TEXT NOT NULL, runtime TEXT NOT NULL, import_sources_json TEXT NOT NULL, notifications_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE milestones (id TEXT PRIMARY KEY, title TEXT NOT NULL, due TEXT, sort_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE plan_items (id TEXT PRIMARY KEY, external_id TEXT UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, priority TEXT NOT NULL, milestone_id TEXT, source TEXT, acceptance_criteria TEXT, status TEXT NOT NULL, task_id INTEGER);
      CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT NOT NULL, agent TEXT, step TEXT NOT NULL, since REAL NOT NULL, plan_item_id TEXT, milestone_id TEXT, priority TEXT NOT NULL, acceptance_criteria TEXT, external_id TEXT UNIQUE);
    `);
    applySchema(rawDb);
    const planCols = rawDb.prepare(`PRAGMA table_info(plan_items)`).all() as Array<{ name: string }>;
    const taskCols = rawDb.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>;
    rawDb.close();

    assert.ok(planCols.some((c) => c.name === 'depends_on_json'));
    assert.ok(taskCols.some((c) => c.name === 'depends_on_json'));
  });
});
