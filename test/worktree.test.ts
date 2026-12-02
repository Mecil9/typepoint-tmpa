import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { HubRepository } from '../src/db/repository.js';
import { syncPlanToRepoDocs } from '../src/io/sync.js';
import { HeadlessAdapter } from '../src/runtime/headless.js';
import {
  continueSession,
  provisionTaskWorktreeForDispatch,
  verifyAndMergeTask,
} from '../src/runtime/orchestrator.js';
import {
  createTaskWorktree,
  inspectWorktreeStatus,
  mergeTaskWorktree,
} from '../src/runtime/worktree.js';
import type { TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-wt-'): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGitRepo(dir: string, files: Record<string, string> = { 'README.md': '# Base\n' }): string {
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'tmpa-test']);
  git(dir, ['config', 'user.email', 'tmpa-test@local']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body, 'utf8');
  }
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'chore: initial commit']);
  return git(dir, ['symbolic-ref', '--short', 'HEAD']);
}

function makeTeam(runtime: 'mcp' | 'headless' = 'mcp'): TeamState {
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
        name: 'd1',
        role: 'Developer 1',
        kind: 'claude',
        runtime,
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'tmpa',
      },
      {
        name: 'd2',
        role: 'Developer 2',
        kind: 'claude',
        runtime,
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'tmpa',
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

describe('WP-6 task-level Git worktrees, safe --no-ff local merge, and continue recovery', () => {
  it('runs two parallel isolated worktrees and cleanly merges both (--no-ff) on human verify Pass', () => {
    const dir = makeTempDir();
    initGitRepo(dir, { 'README.md': '# Parallel Test\n' });

    const repo = HubRepository.init(dir, { name: 'wt-parallel', verifyMode: 'human', runtime: 'mcp' });
    try {
      git(dir, ['add', '.gitignore']);
      git(dir, ['commit', '-m', 'chore: add .gitignore']);
      repo.upsertTeam(makeTeam('mcp'));

      const t1 = repo.addTask('Create module A');
      const t2 = repo.addTask('Create module B');

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Work in t-1' });
      const wt1 = provisionTaskWorktreeForDispatch(repo, t1.id, 'd1');
      assert.equal(wt1.ok, true);
      assert.equal(wt1.created, true);

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd2', task: t2.id, text: 'Work in t-2' });
      const wt2 = provisionTaskWorktreeForDispatch(repo, t2.id, 'd2');
      assert.equal(wt2.ok, true);
      assert.equal(wt2.created, true);

      // Concurrent modifications in isolated worktrees
      writeFileSync(join(wt1.path, 'a.txt'), 'from task 1\n', 'utf8');
      git(wt1.path, ['add', 'a.txt']);
      git(wt1.path, ['commit', '-m', 'feat: add a.txt']);

      writeFileSync(join(wt2.path, 'b.txt'), 'from task 2\n', 'utf8');
      git(wt2.path, ['add', 'b.txt']);
      git(wt2.path, ['commit', '-m', 'feat: add b.txt']);

      const st1 = inspectWorktreeStatus(dir, t1.id);
      assert.equal(st1.exists, true);
      assert.equal(st1.aheadCount, 1);
      assert.equal(st1.dirtyFiles.length, 0);

      // Drive both through human verify queue
      repo.recordEvent({ who: 'd1', kind: 'start', task: t1.id, text: 'Start' });
      repo.recordEvent({ who: 'd1', kind: 'deliver', task: t1.id, text: 'Deliver A' });
      const v1 = repo.recordEvent({ who: 'lead', kind: 'accept', task: t1.id, text: 'Accept A' }).verifyItem!;

      repo.recordEvent({ who: 'd2', kind: 'start', task: t2.id, text: 'Start' });
      repo.recordEvent({ who: 'd2', kind: 'deliver', task: t2.id, text: 'Deliver B' });
      const v2 = repo.recordEvent({ who: 'lead', kind: 'accept', task: t2.id, text: 'Accept B' }).verifyItem!;

      const m1 = verifyAndMergeTask(repo, { id: v1.id, decision: 'pass', note: 'LGTM A' });
      assert.equal(m1.mergeResult?.merged, true);
      assert.equal(m1.mergeResult?.cleanedUp, true);
      assert.equal(existsSync(wt1.path), false);

      const m2 = verifyAndMergeTask(repo, { id: v2.id, decision: 'pass', note: 'LGTM B' });
      assert.equal(m2.mergeResult?.merged, true);
      assert.equal(m2.mergeResult?.cleanedUp, true);
      assert.equal(existsSync(wt2.path), false);

      assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'from task 1\n');
      assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'from task 2\n');
      assert.equal(git(dir, ['status', '--porcelain', '--untracked-files=no']), '');
      const branches = git(dir, ['branch', '--list', 'tmpa/*']);
      assert.equal(branches, '');

      const logSubjects = git(dir, ['log', '--oneline', '-n', '5']);
      assert.match(logSubjects, /tmpa: merge task #2/);
      assert.match(logSubjects, /tmpa: merge task #1/);
    } finally {
      repo.close();
    }
  });

  it('aborts same-line conflict cleanly, keeps main clean, preserves branch, and marks task blocked', () => {
    const dir = makeTempDir('tmpa-wt-conflict-');
    initGitRepo(dir, { 'shared.txt': 'line-1-initial\n' });

    const repo = HubRepository.init(dir, { name: 'wt-conflict', verifyMode: 'human', runtime: 'mcp' });
    try {
      git(dir, ['add', '.gitignore']);
      git(dir, ['commit', '-m', 'chore: add .gitignore']);
      repo.upsertTeam(makeTeam('mcp'));

      const t1 = repo.addTask('Edit shared line first');
      const t2 = repo.addTask('Edit same shared line concurrently');

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Go 1' });
      const wt1 = provisionTaskWorktreeForDispatch(repo, t1.id, 'd1');
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd2', task: t2.id, text: 'Go 2' });
      const wt2 = provisionTaskWorktreeForDispatch(repo, t2.id, 'd2');

      writeFileSync(join(wt1.path, 'shared.txt'), 'change-from-task-1\n', 'utf8');
      git(wt1.path, ['add', 'shared.txt']);
      git(wt1.path, ['commit', '-m', 'feat: t1 change']);

      writeFileSync(join(wt2.path, 'shared.txt'), 'CONFLICT-from-task-2\n', 'utf8');
      git(wt2.path, ['add', 'shared.txt']);
      git(wt2.path, ['commit', '-m', 'feat: t2 conflicting change']);

      repo.recordEvent({ who: 'd1', kind: 'start', task: t1.id, text: 'Start' });
      repo.recordEvent({ who: 'd1', kind: 'deliver', task: t1.id, text: 'Done' });
      const v1 = repo.recordEvent({ who: 'lead', kind: 'accept', task: t1.id, text: 'Accept' }).verifyItem!;
      const res1 = verifyAndMergeTask(repo, { id: v1.id, decision: 'pass' });
      assert.equal(res1.mergeResult?.merged, true);

      repo.recordEvent({ who: 'd2', kind: 'start', task: t2.id, text: 'Start' });
      repo.recordEvent({ who: 'd2', kind: 'deliver', task: t2.id, text: 'Done' });
      const v2 = repo.recordEvent({ who: 'lead', kind: 'accept', task: t2.id, text: 'Accept' }).verifyItem!;
      const res2 = verifyAndMergeTask(repo, { id: v2.id, decision: 'pass' });

      assert.equal(res2.blockedByConflict, true);
      assert.equal(res2.mergeResult?.ok, false);
      assert.equal(res2.mergeResult?.conflict, true);
      assert.deepEqual(res2.mergeResult?.conflictFiles, ['shared.txt']);

      // Main branch stayed untouched and clean
      assert.equal(readFileSync(join(dir, 'shared.txt'), 'utf8'), 'change-from-task-1\n');
      assert.equal(git(dir, ['status', '--porcelain', '--untracked-files=no']), '');
      // Worktree & branch preserved for manual resolution
      assert.equal(existsSync(wt2.path), true);
      assert.ok(git(dir, ['branch', '--list', 'tmpa/t-2']).includes('tmpa/t-2'));

      // Task transitioned to blocked + Decision Gate opened
      const t2State = repo.getTasks().tasks.find((t) => t.id === t2.id)!;
      assert.equal(t2State.step, 'blocked');
      assert.ok(repo.listVerifyQueue('pending').some((v) => v.title.includes(`Merge conflict on Task #${t2.id}`)));
    } finally {
      repo.close();
    }
  });

  it('recovers headless worker slot, worktree cwd, and dirty/ahead summary via continueSession', async () => {
    const dir = makeTempDir('tmpa-wt-continue-');
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const fakeClaude = join(binDir, 'claude');
    writeFileSync(fakeClaude, '#!/usr/bin/env node\nprocess.exit(0);\n', { mode: 0o755 });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
    };

    initGitRepo(dir, { 'app.ts': 'export const v = 1;\n' });
    const repo = HubRepository.init(dir, { name: 'wt-continue', runtime: 'headless', verifyMode: 'human' });
    git(dir, ['add', '.gitignore', 'bin/claude']);
    git(dir, ['commit', '-m', 'chore: init repo']);

    try {
      repo.upsertTeam(makeTeam('headless'));
      const t1 = repo.addTask('Long running task');
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Start in worktree' });
      const wt = provisionTaskWorktreeForDispatch(repo, t1.id, 'd1', { env });
      assert.equal(wt.ok, true);
      repo.recordEvent({ who: 'd1', kind: 'start', task: t1.id, text: 'Working' });

      // Simulate worker made 1 commit + 1 dirty uncommitted file before process restart
      writeFileSync(join(wt.path, 'committed.ts'), 'export const c = 1;\n', 'utf8');
      git(wt.path, ['add', 'committed.ts']);
      git(wt.path, ['commit', '-m', 'wip: commit 1']);
      writeFileSync(join(wt.path, 'app.ts'), 'export const v = 2;\n', 'utf8');

      // Simulate restart: fresh HeadlessAdapter with zero in-memory slots
      const freshAdapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });
      const summary = await continueSession(repo, { adapter: freshAdapter, env });

      const d1Summary = summary.members.find((m) => m.name === 'd1')!;
      assert.equal(d1Summary.openTaskId, t1.id);
      assert.equal(d1Summary.respawned, true);
      assert.equal(d1Summary.recoveredBrief, true);
      assert.equal(d1Summary.worktreeBranch, 'tmpa/t-1');
      assert.equal(d1Summary.worktreeAhead, 1);
      assert.equal(d1Summary.worktreeDirty, 1);
      assert.equal(realpathSync(d1Summary.worktreePath!), realpathSync(wt.path));

      const slot = freshAdapter.getSlot(d1Summary.pane!)!;
      assert.equal(realpathSync(slot.cwd), realpathSync(wt.path));
      assert.match(slot.brief ?? '', /tmpa\/t-1/);
      assert.match(slot.brief ?? '', /1 ahead commit/);
    } finally {
      repo.close();
    }
  });

  it('skips cleanly without throwing when workspace is not a Git repository', () => {
    const dir = makeTempDir('tmpa-wt-nongit-');
    const created = createTaskWorktree(dir, 1);
    assert.equal(created.ok, false);
    assert.equal(created.skipped, true);

    const merged = mergeTaskWorktree(dir, 1);
    assert.equal(merged.ok, true);
    assert.equal(merged.skipped, true);
    assert.equal(merged.merged, false);
  });

  it('never merges active task worktree on decision pass, and auto-syncs [x] to PROJECT-PLAN.md on verify pass', () => {
    const dir = makeTempDir('tmpa-wt-decision-guard-');
    initGitRepo(dir, { 'README.md': 'base\n' });
    const repo = HubRepository.init(dir, { name: 'decision-guard', runtime: 'mcp', verifyMode: 'human' });
    git(dir, ['add', '.gitignore']);
    git(dir, ['commit', '-m', 'chore: ignore hub']);

    try {
      repo.upsertTeam(makeTeam('mcp'));
      repo.setPlan({
        goal: 'Guard decision merge and sync plan docs',
        milestones: [{ id: 'm1', title: 'M1' }],
        items: [{ id: 'f1', title: 'Feature One', priority: 'P0', milestone: 'm1' }],
      });
      const t1 = repo.addTask('Feature One', { planItemId: 'f1', milestoneId: 'm1', priority: 'P0' });
      syncPlanToRepoDocs(repo);
      git(dir, ['add', 'docs']);
      git(dir, ['commit', '-m', 'docs: seed plan']);

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Go' });
      const wt1 = provisionTaskWorktreeForDispatch(repo, t1.id, 'd1');
      assert.equal(wt1.ok, true);
      repo.recordEvent({ who: 'd1', kind: 'start', task: t1.id, text: 'Working' });

      writeFileSync(join(wt1.path, 'feature.ts'), 'export const feature = 1;\n', 'utf8');
      git(wt1.path, ['add', 'feature.ts']);
      git(wt1.path, ['commit', '-m', 'wip: feature one']);

      // Enqueue a triage decision referencing active Task #1 and resolve it with 'pass'
      const dec = repo.askHuman({
        title: `[triage:stale_bad] Task #${t1.id}`,
        summary: 'Working agent asked for check-in',
        taskId: t1.id,
        sourceAgent: 'd1',
        options: ['Inspect Logs', 'Unblock'],
      }).item;
      const decRes = verifyAndMergeTask(repo, { id: dec.id, decision: 'pass', note: 'keep working' });
      assert.equal(decRes.mergeResult, undefined);
      assert.equal(existsSync(wt1.path), true);
      assert.equal(existsSync(join(dir, 'feature.ts')), false);
      assert.equal(repo.getTasks().tasks.find((t) => t.id === t1.id)?.step, 'working');

      // Now finish Task #1 normally -> verify pass merges worktree and ticks [x] in PROJECT-PLAN.md
      repo.recordEvent({ who: 'd1', kind: 'deliver', task: t1.id, text: 'Delivered' });
      const v1 = repo.recordEvent({ who: 'lead', kind: 'accept', task: t1.id, text: 'Accept' }).verifyItem!;
      const passRes = verifyAndMergeTask(repo, { id: v1.id, decision: 'pass' });
      assert.equal(passRes.mergeResult?.merged, true);
      assert.equal(existsSync(join(dir, 'feature.ts')), true);
      assert.equal(repo.getTasks().tasks.find((t) => t.id === t1.id)?.step, 'done');

      const planMd = readFileSync(join(dir, 'docs', 'PROJECT-PLAN.md'), 'utf8');
      assert.match(planMd, /- \[x\] \[f1\]/);
    } finally {
      repo.close();
    }
  });
});
