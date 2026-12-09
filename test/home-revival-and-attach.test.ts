import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCli } from '../src/cli.js';
import {
  detectAttachProjectSources,
  readProjectConfig,
  resolveAutoDispatch,
  resolveHubMode,
  writeProjectConfig,
} from '../src/core/config.js';
import { deriveFocusTaskDisplay, rankFocusTasks, type LiveGitWorktree } from '../src/core/homeMetrics.js';
import { HubRepository } from '../src/db/repository.js';
import type { Event, Milestone, PaneHealthRow, Task } from '../src/types.js';

test('Cell 3 focus ranking prefers live tasks with owner, matched Git worktree, and events over unowned smallest-ID task', () => {
  const tasks: Task[] = [
    {
      id: 155,
      title: 'MODE-036 Unowned task',
      agent: null,
      step: 'working',
      since: 100,
      planItemId: null,
      milestoneId: 'n5',
      priority: 'P2',
      acceptanceCriteria: null,
      externalId: null,
      history: [],
    },
    {
      id: 158,
      title: 'MODE-041 Active web task',
      agent: 'core-web',
      step: 'working',
      since: 200,
      planItemId: null,
      milestoneId: 'n5',
      priority: 'P1',
      acceptanceCriteria: null,
      externalId: null,
      history: [],
    },
  ];
  const paneHealth: PaneHealthRow[] = [
    {
      name: 'core-web',
      role: 'Web UI',
      kind: 'claude',
      runtime: 'orca',
      model: 'Claude Opus',
      paneId: 'p1',
      status: 'working',
      quietMinutes: 1,
      quietLevel: 'ok',
      interrupted: null,
      currentTaskId: 158,
      currentTaskTitle: 'MODE-041 Active web task',
      lastDeliveredAt: null,
      lastEventAt: 250,
    },
  ];
  const worktrees: LiveGitWorktree[] = [
    {
      path: '/repo/worktrees/typepoint-core-web',
      branch: 'd94/core-web-mode041-ui',
      sha: 'abcdef1234567',
      subject: 'feat(web): wire mode-041 screen',
      author: 'dev',
      ts: 260,
    },
  ];
  const events: Event[] = [
    { n: 1, ts: 250, who: 'claude', kind: 'note', text: '通知 core-web：推进 MODE-041', task: null, to: 'core-web', file: null },
  ];
  const milestones: Milestone[] = [{ id: 'n5', title: '节点五：更新和高级功能', due: null, order: 0 }];

  const ranked = rankFocusTasks(tasks, events, paneHealth, worktrees);
  assert.equal(ranked[0].id, 158);

  const display = deriveFocusTaskDisplay(ranked[0], milestones, events, paneHealth, [], worktrees);
  assert.equal(display.owner, 'core-web');
  assert.equal(display.worktree, 'd94/core-web-mode041-ui');
  assert.match(display.latestFile ?? '', /abcdef1 feat\(web\): wire mode-041 screen/);
  assert.match(display.latestLog ?? '', /MODE-041/);
  assert.equal(display.milestoneTitle, '节点五：更新和高级功能');
});

test('Cell 4 auto-discovery scans prototypeDirs for confirmation drafts, skips archived, and preserves user verdicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-proto-autodiscover-'));
  try {
    const protoDir = join(root, 'ui-prototype');
    mkdirSync(protoDir, { recursive: true });
    writeFileSync(
      join(protoDir, 'settings-confirm.html'),
      '<!doctype html><title>Settings Confirm Draft</title><!-- core-design 12-09 draft --><div class="q"></div>',
      'utf8',
    );
    writeFileSync(
      join(protoDir, 'old-confirm.html'),
      '<!doctype html><title>Old Archived Draft</title><div>点头状态：已确认</div>',
      'utf8',
    );
    writeFileSync(
      join(protoDir, 'random-page.html'),
      '<!doctype html><title>Not a confirmation draft</title>',
      'utf8',
    );

    const repo = HubRepository.init(root, { name: 'discover-proj', lang: 'zh', runtime: 'mcp' });
    writeProjectConfig(root, {
      prototypeDirs: [{ id: 'ui', label: 'ui-prototype', path: protoDir }],
    });

    const synced = repo.syncPrototypeReviewsFromConfigDirs();
    assert.equal(synced, 1);
    const items = repo.listPrototypeReviews();
    assert.equal(items.length, 1);
    assert.equal(items[0].title, 'Settings Confirm Draft');
    assert.equal(items[0].author, 'core-design');
    assert.equal(items[0].status, 'pending');

    // Approve it and re-run auto-discovery: approved verdict must survive!
    repo.submitPrototypeReview({ id: items[0].id, status: 'approved', overallNote: 'LGTM' });
    repo.syncPrototypeReviewsFromConfigDirs();
    const after = repo.getPrototypeReview(items[0].id);
    assert.equal(after?.status, 'approved');
    assert.equal(after?.overallNote, 'LGTM');
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('observe/orchestrate mode and tmpa init --attach auto-detect existing repo sources safely', async () => {
  const existingRepo = mkdtempSync(join(tmpdir(), 'tmpa-existing-repo-'));
  const hubDir = mkdtempSync(join(tmpdir(), 'tmpa-hub-attach-'));
  try {
    mkdirSync(join(existingRepo, '.git'), { recursive: true });
    mkdirSync(join(existingRepo, 'diagrams'), { recursive: true });
    mkdirSync(join(existingRepo, 'prototypes'), { recursive: true });
    mkdirSync(join(existingRepo, 'docs', 'test-cards'), { recursive: true });

    const detected = detectAttachProjectSources(existingRepo);
    assert.equal(detected.mode, 'observe');
    assert.equal(detected.autoDispatch, false);
    assert.equal(detected.gitRepos?.length, 1);
    assert.equal(detected.diagramDirs?.length, 1);
    assert.equal(detected.prototypeDirs?.length, 1);
    assert.equal(detected.kbRoots?.length, 1);
    assert.equal(detected.testCardDirs?.length, 1);

    const code = await runCli(['init', '--name', 'attached-proj', '--attach', existingRepo, '--json'], { cwd: hubDir });
    assert.equal(code, 0);

    const cfg = readProjectConfig(hubDir);
    assert.equal(cfg.mode, 'observe');
    assert.equal(cfg.autoDispatch, false);
    assert.equal(resolveAutoDispatch({ config: cfg }), false);
    assert.equal(resolveHubMode({ config: cfg }), 'observe');
    assert.equal(resolveHubMode({ config: { mode: 'orchestrate' } }), 'orchestrate');
  } finally {
    rmSync(existingRepo, { recursive: true, force: true });
    rmSync(hubDir, { recursive: true, force: true });
  }
});
