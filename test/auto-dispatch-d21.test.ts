import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { resolveAutoDispatch } from '../src/core/config.js';
import { DeputyWatcher } from '../src/core/deputy.js';
import { HubRepository } from '../src/db/repository.js';
import type { RuntimeAdapter, RuntimePane } from '../src/runtime/adapter.js';
import { attachMemberPane, promptMemberForDispatch } from '../src/runtime/orchestrator.js';
import { startTmpaServer } from '../src/server/http.js';
import type { TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-d21-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class SpyAdapter implements RuntimeAdapter {
  readonly kind = 'orca' as const;
  readonly sentPrompts: Array<{ target: string; text: string }> = [];
  readonly notifications: Array<{ title: string; body: string }> = [];
  readonly panes: RuntimePane[] = [
    { paneId: 'pane-lead', name: 'lead', agent: 'claude', status: 'idle' },
    { paneId: 'pane-dev1', name: 'dev1', agent: 'codex', status: 'idle' },
    { paneId: 'pane-rv1', name: 'rv1', agent: 'claude', status: 'idle' },
  ];

  isAvailable(): boolean {
    return true;
  }
  inSession(): boolean {
    return true;
  }
  currentPane(): string | null {
    return 'pane-lead';
  }
  async listPanes(): Promise<RuntimePane[]> {
    return this.panes;
  }
  async getStatus(): Promise<'idle'> {
    return 'idle';
  }
  async splitPane(): Promise<string> {
    throw new Error('splitPane must not be called');
  }
  async startAgent(): Promise<void> {
    throw new Error('startAgent must not be called');
  }
  async sendPrompt(target: string, text: string): Promise<void> {
    this.sentPrompts.push({ target, text });
  }
  async renamePane(): Promise<void> {}
  async closePane(): Promise<void> {}
  async notify(title: string, body: string): Promise<void> {
    this.notifications.push({ title, body });
  }
}

function makeTeam(createdBy: 'tmpa' | 'user' = 'tmpa'): TeamState {
  return {
    orchestrator: {
      name: 'lead',
      role: 'Orchestrator',
      kind: 'claude',
      runtime: 'orca',
      model: null,
      permission: 'default',
      review: false,
      pane: 'pane-lead',
      session: 'sess-lead',
      createdBy: 'user',
    },
    agents: [
      {
        name: 'dev1',
        role: 'Developer 1',
        kind: 'codex',
        runtime: 'orca',
        model: null,
        permission: 'default',
        review: false,
        pane: 'pane-dev1',
        session: 'sess-dev1',
        createdBy,
      },
      {
        name: 'dev2',
        role: 'Developer 2',
        kind: 'codex',
        runtime: 'orca',
        model: null,
        permission: 'default',
        review: false,
        pane: 'pane-dev2',
        session: 'sess-dev2',
        createdBy,
      },
      {
        name: 'rv1',
        role: 'Reviewer',
        kind: 'claude',
        runtime: 'orca',
        model: null,
        permission: 'default',
        review: true,
        pane: 'pane-rv1',
        session: 'sess-rv1',
        createdBy,
      },
    ],
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('D21 autoDispatch safety switch', () => {
  it('resolveAutoDispatch defaults to false for imported or externally attached projects and true for fresh projects', () => {
    assert.equal(resolveAutoDispatch({ config: {}, project: { importSources: [] }, team: { agents: [] } }), true);
    assert.equal(
      resolveAutoDispatch({ config: {}, project: { importSources: ['legacy-import'] }, team: { agents: [] } }),
      false,
    );
    assert.equal(
      resolveAutoDispatch({
        config: {},
        project: { importSources: [] },
        team: { agents: makeTeam('user').agents },
      }),
      false,
    );
    // Explicit config overrides defaults in either direction
    assert.equal(
      resolveAutoDispatch({
        config: { autoDispatch: true },
        project: { importSources: ['legacy-import'] },
        team: { agents: makeTeam('user').agents },
      }),
      true,
    );
    assert.equal(
      resolveAutoDispatch({
        config: { autoDispatch: false },
        project: { importSources: [] },
        team: { agents: makeTeam('tmpa').agents },
      }),
      false,
    );
  });

  it('persists autoDispatch: false by default on importBundle and attachMemberPane without overwriting explicit config', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'import-proj', runtime: 'orca' });
    try {
      assert.equal(repo.isAutoDispatchEnabled(), true);
      repo.importBundle({
        version: 1,
        source: 'external-repo',
        tasks: [{ externalId: 'ext-1', title: 'Imported task 1', priority: 'P1', step: 'queued' }],
      });
      assert.equal(repo.isAutoDispatchEnabled(), false);
      const rawCfg = JSON.parse(readFileSync(join(dir, '.tmpa', 'config.json'), 'utf8')) as {
        autoDispatch?: boolean;
      };
      assert.equal(rawCfg.autoDispatch, false);
    } finally {
      repo.close();
    }

    const dir2 = makeTempDir();
    const repo2 = HubRepository.init(dir2, { name: 'attach-proj', runtime: 'orca' });
    try {
      repo2.upsertTeam(makeTeam('tmpa'));
      assert.equal(repo2.isAutoDispatchEnabled(), true);
      attachMemberPane(repo2, 'dev1', 'pane-existing-123');
      assert.equal(repo2.isAutoDispatchEnabled(), false);
      const rawCfg2 = JSON.parse(readFileSync(join(dir2, '.tmpa', 'config.json'), 'utf8')) as {
        autoDispatch?: boolean;
      };
      assert.equal(rawCfg2.autoDispatch, false);

      // Explicit true is respected even after another attach
      repo2.updateProjectConfig({ autoDispatch: true });
      attachMemberPane(repo2, 'rv1', 'pane-existing-456');
      assert.equal(repo2.isAutoDispatchEnabled(), true);
    } finally {
      repo2.close();
    }
  });

  it('blocks all deputy auto-dispatch, auto-review, and outbound prompts when autoDispatch is off', async () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, {
      name: 'passive-hub',
      runtime: 'orca',
      maxConcurrentWorkers: 4,
      autoDispatch: false,
    });
    const spy = new SpyAdapter();
    try {
      repo.upsertTeam(makeTeam('tmpa'));
      const queuedTask = repo.addTask('Must stay queued', { ts: 1000, priority: 'P1' });
      const deliveredTask = repo.addTask('Delivered awaiting manual review', { ts: 1001, priority: 'P1' });
      repo.recordEvent({ ts: 1002, who: 'lead', kind: 'dispatch', to: 'dev1', task: deliveredTask.id, text: 'manual' });
      repo.recordEvent({ ts: 1003, who: 'dev1', kind: 'start', task: deliveredTask.id, text: 'start' });
      repo.recordEvent({ ts: 1004, who: 'dev1', kind: 'deliver', task: deliveredTask.id, text: 'done' });

      const deputy = new DeputyWatcher({
        repo,
        adapterResolver: () => spy,
        nowFn: () => 1010,
      });
      const pulse = await deputy.tick();

      assert.equal(pulse.lastActions.length, 0);
      assert.equal(spy.sentPrompts.length, 0);
      assert.equal(spy.notifications.length, 0);

      const tasksAfter = repo.getTasks().tasks;
      assert.equal(tasksAfter.find((t) => t.id === queuedTask.id)?.step, 'queued');
      assert.equal(tasksAfter.find((t) => t.id === queuedTask.id)?.agent, null);
      assert.equal(tasksAfter.find((t) => t.id === deliveredTask.id)?.step, 'delivered');

      // promptMemberForDispatch must also refuse to send any prompt when autoDispatch is off
      const wakeRes = await promptMemberForDispatch(repo, {
        taskId: queuedTask.id,
        to: 'dev1',
        message: 'should not send',
        adapter: spy,
      });
      assert.equal(wakeRes.prompted, false);
      assert.equal(wakeRes.skippedReason, 'auto_dispatch_disabled');
      assert.equal(spy.sentPrompts.length, 0);

      // Re-enabling in config takes effect dynamically on the next tick without restart
      repo.updateProjectConfig({ autoDispatch: true });
      const pulseEnabled = await deputy.tick();
      assert.ok(pulseEnabled.lastActions.some((a) => a.kind === 'review_assign' && a.taskId === deliveredTask.id));
      assert.ok(pulseEnabled.lastActions.some((a) => a.kind === 'dispatch' && a.taskId === queuedTask.id));
      assert.equal(spy.sentPrompts.length, 2);
    } finally {
      repo.close();
    }
  });

  it('HTTP /api/deputy/tick, /api/chat, and /api/config enforce autoDispatch=false with zero outbound prompts', async () => {
    const dir = makeTempDir();
    const initRepo = HubRepository.init(dir, { name: 'http-passive', runtime: 'orca', autoDispatch: false });
    initRepo.upsertTeam(makeTeam('user'));
    const task = initRepo.addTask('Queued item', { ts: 1000, priority: 'P1' });
    initRepo.close();

    const spy = new SpyAdapter();
    const handle = await startTmpaServer(dir, {
      port: 0,
      adapter: spy,
      deputyIntervalMs: 0,
      watchdogIntervalMs: 0,
      dbSyncIntervalMs: 0,
    });

    try {
      const cfgRes = await fetch(`${handle.url}/api/config`);
      assert.equal(cfgRes.status, 200);
      const cfgJson = (await cfgRes.json()) as { autoDispatch: boolean; config: { autoDispatch?: boolean } };
      assert.equal(cfgJson.autoDispatch, false);
      assert.equal(cfgJson.config.autoDispatch, false);

      const postHeaders = {
        'Content-Type': 'application/json',
        'X-TMPA-Token': handle.token,
      };

      // Manual /api/deputy/tick must not dispatch or prompt any member
      const tickRes = await fetch(`${handle.url}/api/deputy/tick`, {
        method: 'POST',
        headers: postHeaders,
        body: '{}',
      });
      assert.equal(tickRes.status, 200);
      assert.equal(spy.sentPrompts.length, 0);
      assert.equal(handle.repo.getTasks().tasks.find((t) => t.id === task.id)?.step, 'queued');

      // /api/chat records message + inbox without sending prompt to orchestrator pane
      const chatRes = await fetch(`${handle.url}/api/chat`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ from: 'user', to: 'lead', text: 'Status check' }),
      });
      assert.equal(chatRes.status, 200);
      assert.equal(spy.sentPrompts.length, 0);

      // Invalid non-boolean autoDispatch rejected
      const badRes = await fetch(`${handle.url}/api/config`, {
        method: 'POST',
        headers: postHeaders,
        body: JSON.stringify({ autoDispatch: 'yes' }),
      });
      assert.equal(badRes.status, 400);
    } finally {
      await handle.close();
    }
  });
});
