import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HubRepository } from '../src/db/repository.js';

describe('HubRepository (node:sqlite WAL)', () => {
  it('initializes project, updates gitignore, and enforces transactional verify flow', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-db-'));
    try {
      const repo = HubRepository.init(dir, { name: 'demo-app', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
      const gitignore = readFileSync(join(dir, '.gitignore'), 'utf8');
      assert.match(gitignore, /\.tmpa\//);

      repo.setPlan({
        goal: 'Ship v0.1',
        milestones: [{ id: 'm1', title: 'Core', due: '2026-12-10' }],
        items: [{ id: 'f1', title: 'SQLite store', priority: 'P0', milestone: 'm1' }],
      });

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
      });

      const task = repo.addTask('Implement store', { planItemId: 'f1', milestoneId: 'm1', priority: 'P0' });
      assert.equal(task.id, 1);

      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'be', task: 1, text: 'Build store' });
      repo.recordEvent({ who: 'be', kind: 'start', task: 1, text: 'Started' });
      repo.recordEvent({ who: 'be', kind: 'deliver', task: 1, text: 'Delivered' });
      const acc = repo.recordEvent({ who: 'lead', kind: 'accept', task: 1, text: 'Accepted' });
      assert.ok(acc.verifyItem);
      assert.equal(acc.verifyItem.status, 'pending');

      const pending = repo.listVerifyQueue('pending');
      assert.equal(pending.length, 1);

      const submitted = repo.submitVerify({ id: pending[0].id, decision: 'pass', note: 'Verified on machine' });
      assert.equal(submitted.item.status, 'passed');

      const state = repo.getProjectState();
      assert.equal(state.tasks.tasks[0].step, 'done');
      assert.equal(state.plan.items[0].status, 'done');

      const batch = repo.readEvents(0);
      assert.equal(batch.items.length, 5);
      repo.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('auto-completes when verifyMode is none and supports concurrent second connection reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-db-none-'));
    try {
      const repo1 = HubRepository.init(dir, { verifyMode: 'none' });
      const repo2 = HubRepository.open(dir);
      repo1.upsertTeam({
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
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: false,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
        ],
      });
      repo1.addTask('Task 1');
      repo1.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: 1, text: 'go' });
      repo2.recordEvent({ who: 'fe', kind: 'start', task: 1, text: 'working' });
      repo2.recordEvent({ who: 'fe', kind: 'deliver', task: 1, text: 'ready' });
      const acc = repo1.recordEvent({ who: 'lead', kind: 'accept', task: 1, text: 'ok' });
      assert.equal(acc.events.length, 2);
      assert.equal(acc.events[1].kind, 'done');
      assert.equal(repo2.getTasks().tasks[0].step, 'done');
      repo2.close();
      repo1.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
