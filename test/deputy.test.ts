import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DeputyWatcher, type TriageRequest } from '../src/core/deputy.js';
import { derivePaneHealth } from '../src/core/derive.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';
import type { TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-deputy-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildTeam(includeReviewer = true): TeamState {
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
        name: 'd2',
        role: 'Developer 2',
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
        name: 'd3',
        role: 'Developer 3',
        kind: 'codex',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'tmpa',
      },
      ...(includeReviewer
        ? [
            {
              name: 'rv',
              role: 'Independent Reviewer',
              kind: 'claude' as const,
              runtime: 'mcp' as const,
              model: null,
              permission: 'default' as const,
              review: true,
              pane: null,
              session: null,
              createdBy: 'tmpa' as const,
            },
          ]
        : []),
    ],
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WP-4 hybrid @deputy watcher, structured mailbox, and triage', () => {
  it('deterministically schedules readyQueuedTasks within maxConcurrentWorkers while respecting DAG deps', async () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, {
      name: 'deputy-sched',
      runtime: 'mcp',
      maxConcurrentWorkers: 2,
      verifyMode: 'none',
    });
    try {
      repo.upsertTeam(buildTeam());
      const t1 = repo.addTask('Task 1 root', { ts: 1000, priority: 'P1' });
      const t2 = repo.addTask('Task 2 child of 1', { ts: 1001, priority: 'P0', dependsOn: [t1.id] });
      const t3 = repo.addTask('Task 3 independent', { ts: 1002, priority: 'P1' });
      const t4 = repo.addTask('Task 4 overflow queued', { ts: 1003, priority: 'P2' });

      const deputy = new DeputyWatcher({ repo, nowFn: () => 1010 });
      const pulse = await deputy.tick();

      assert.equal(pulse.mode, 'deterministic');
      assert.equal(pulse.llmTriageCalls, 0);
      assert.equal(pulse.activeWorkers, 2);
      assert.equal(pulse.maxConcurrentWorkers, 2);

      const after = repo.getTasks().tasks;
      assert.equal(after.find((t) => t.id === t1.id)?.step, 'dispatched');
      assert.equal(after.find((t) => t.id === t2.id)?.step, 'queued');
      assert.equal(after.find((t) => t.id === t3.id)?.step, 'dispatched');
      assert.equal(after.find((t) => t.id === t4.id)?.step, 'queued');
    } finally {
      repo.close();
    }
  });

  it('handles worker_done mailbox, assigns independent reviewer, and forbids self-review', async () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, {
      name: 'deputy-review',
      runtime: 'mcp',
      maxConcurrentWorkers: 3,
      verifyMode: 'human',
    });
    try {
      repo.upsertTeam(buildTeam(true));
      const t1 = repo.addTask('Implement feature A', { ts: 1000 });
      repo.recordEvent({ ts: 1001, who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Go' });
      repo.recordEvent({ ts: 1002, who: 'd1', kind: 'start', task: t1.id, text: 'Working' });

      const mail = repo.postMailbox({
        kind: 'worker_done',
        fromAgent: 'd1',
        taskId: t1.id,
        summary: 'Implemented feature A cleanly',
        ts: 1003,
      });

      const deputy = new DeputyWatcher({ repo, nowFn: () => 1005 });
      const pulse = await deputy.tick();

      const updatedTask = repo.getTasks().tasks.find((t) => t.id === t1.id)!;
      assert.equal(updatedTask.step, 'in_review');
      assert.equal(updatedTask.agent, 'd1');
      assert.equal(repo.getMailboxMessage(mail.id)?.status, 'handled');
      assert.ok(pulse.lastActions.some((a) => a.kind === 'review_assign' && a.agent === 'rv' && a.taskId === t1.id));
    } finally {
      repo.close();
    }

    // Separate workspace verifying anti-self-review when only the developer has review=true
    const dir2 = makeTempDir('tmpa-deputy-noself-');
    const repo2 = HubRepository.init(dir2, { name: 'no-self-review', runtime: 'mcp', verifyMode: 'human' });
    try {
      repo2.upsertTeam({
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
            name: 'solo',
            role: 'Fullstack + Reviewer',
            kind: 'codex',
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
      const tSolo = repo2.addTask('Self-review block test', { ts: 1000 });
      repo2.recordEvent({ ts: 1001, who: 'lead', kind: 'dispatch', to: 'solo', task: tSolo.id, text: 'Go' });
      repo2.recordEvent({ ts: 1002, who: 'solo', kind: 'start', task: tSolo.id, text: 'Start' });
      repo2.recordEvent({ ts: 1003, who: 'solo', kind: 'deliver', task: tSolo.id, text: 'Delivered' });

      const deputy2 = new DeputyWatcher({ repo: repo2, nowFn: () => 1005 });
      await deputy2.tick();

      assert.equal(repo2.getTasks().tasks.find((t) => t.id === tSolo.id)?.step, 'delivered');
    } finally {
      repo2.close();
    }
  });

  it('escalates question and escalation mailbox messages into Human Focus Queue and webhook alerts', async () => {
    const dir = makeTempDir();
    const webhookPayloads: unknown[] = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      webhookPayloads.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response('ok', { status: 200 });
    };

    const repo = HubRepository.init(dir, {
      name: 'deputy-mailbox',
      runtime: 'mcp',
      notifications: { desktop: false, runtime: false, webhookUrl: 'http://127.0.0.1:9999/hook' },
    });
    try {
      repo.upsertTeam(buildTeam());
      const qMail = repo.postMailbox({
        kind: 'question',
        fromAgent: 'd1',
        summary: 'Should endpoint return 409 or 400 on cycle?',
        options: ['Return 409', 'Return 400'],
      });
      const eMail = repo.postMailbox({
        kind: 'escalation',
        fromAgent: 'd2',
        summary: 'API token scope missing write access',
      });

      const deputy = new DeputyWatcher({ repo, nowFn: () => 2000, fetchImpl: mockFetch });
      await deputy.tick();

      assert.equal(repo.getMailboxMessage(qMail.id)?.status, 'handled');
      assert.equal(repo.getMailboxMessage(eMail.id)?.status, 'handled');

      const pending = repo.listVerifyQueue('pending');
      assert.equal(pending.length, 2);
      assert.deepEqual(pending[0].options, ['Return 409', 'Return 400']);
      assert.equal(webhookPayloads.length, 2);
    } finally {
      repo.close();
    }
  });

  it('triggers honest 45m/90m quiet alerts, on-demand triage hook once, and zero-LLM deterministic fallback', async () => {
    const dir = makeTempDir();
    let nowSec = 10_000;
    const triageCalls: TriageRequest[] = [];
    const repo = HubRepository.init(dir, {
      name: 'deputy-patrol',
      runtime: 'mcp',
      verifyMode: 'human',
    });

    try {
      repo.upsertTeam(buildTeam(false));
      const t1 = repo.addTask('Long running migration', { ts: nowSec });
      repo.recordEvent({ ts: nowSec, who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Run' });
      repo.recordEvent({ ts: nowSec + 1, who: 'd1', kind: 'start', task: t1.id, text: 'Working' });

      const deputy = new DeputyWatcher({
        repo,
        nowFn: () => nowSec,
        triageHook: (req) => {
          triageCalls.push(req);
          return {
            summary: `Analyzed ${req.reason} for @${req.agent}`,
            suggestedAction: 'Inspect worker logs',
            escalateToHuman: true,
          };
        },
      });

      // Normal tick at +10m: 0 LLM calls, no stale alerts
      nowSec = 10_000 + 10 * 60;
      const p10 = await deputy.tick();
      assert.equal(p10.staleWarn.length, 0);
      assert.equal(p10.staleBad.length, 0);
      assert.equal(p10.llmTriageCalls, 0);

      // +46m: staleWarn fires once without triggering LLM
      nowSec = 10_000 + 46 * 60;
      const p46 = await deputy.tick();
      assert.deepEqual(p46.staleWarn, ['d1']);
      assert.equal(p46.llmTriageCalls, 0);

      // +47m: no duplicate [stale:warn] note
      nowSec = 10_000 + 47 * 60;
      await deputy.tick();
      const warnNotes = repo.readEvents(0, 100).items.filter((e) => e.text.includes('[stale:warn]'));
      assert.equal(warnNotes.length, 1);

      // +91m: staleBad fires + invokes triageHook exactly ONCE
      nowSec = 10_000 + 91 * 60;
      const p91 = await deputy.tick();
      assert.deepEqual(p91.staleBad, ['d1']);
      assert.equal(p91.llmTriageCalls, 1);
      assert.equal(triageCalls.length, 1);
      assert.equal(triageCalls[0].reason, 'stale_bad');

      // Subsequent tick at +95m does NOT call triageHook again for the same key
      nowSec = 10_000 + 95 * 60;
      const p95 = await deputy.tick();
      assert.equal(p95.llmTriageCalls, 1);
    } finally {
      repo.close();
    }

    // Zero-model deterministic fallback when triageHook=null on merge conflict block
    const dir2 = makeTempDir('tmpa-deputy-nomodel-');
    const repo2 = HubRepository.init(dir2, { name: 'det-fallback', runtime: 'mcp' });
    try {
      repo2.upsertTeam(buildTeam(true));
      const tConflict = repo2.addTask('Merge module X', { ts: 5000 });
      repo2.recordEvent({ ts: 5001, who: 'lead', kind: 'dispatch', to: 'd1', task: tConflict.id, text: 'Go' });
      repo2.recordEvent({ ts: 5002, who: 'd1', kind: 'start', task: tConflict.id, text: 'Start' });
      repo2.recordEvent({
        ts: 5003,
        who: 'd1',
        kind: 'blocked',
        task: tConflict.id,
        text: 'Merge conflict in src/app.ts',
      });

      const detDeputy = new DeputyWatcher({ repo: repo2, nowFn: () => 5010, triageHook: null });
      const detPulse = await detDeputy.tick();
      assert.equal(detPulse.mode, 'deterministic');
      assert.equal(detPulse.llmTriageCalls, 0);
      assert.ok(repo2.listVerifyQueue('pending').some((v) => v.title.includes('[triage:merge_conflict]')));
    } finally {
      repo2.close();
    }
  });

  it('exposes /api/deputy, /api/deputy/tick, /api/mailbox and streams SSE deputy pulses', async () => {
    const dir = makeTempDir();
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    const repo = HubRepository.init(dir, { name: 'http-deputy', verifyMode: 'human' });
    repo.upsertTeam(buildTeam(true));
    const task = repo.addTask('HTTP mailbox flow', { ts: 1000 });
    repo.recordEvent({ ts: 1001, who: 'lead', kind: 'dispatch', to: 'd1', task: task.id, text: 'Go' });
    repo.recordEvent({ ts: 1002, who: 'd1', kind: 'start', task: task.id, text: 'Working' });
    repo.close();

    const srv = await startTmpaServer(dir, {
      port: 0,
      webDir,
      watchdogIntervalMs: 0,
      deputyIntervalMs: 0,
    });

    try {
      const abort = new AbortController();
      const sseRes = await fetch(`${srv.url}/api/stream`, { signal: abort.signal });
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();

      let sseBuffer = '';
      while (!sseBuffer.includes('event: state')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }

      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };
      const mailRes = await fetch(`${srv.url}/api/mailbox`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: 'worker_done',
          fromAgent: 'd1',
          taskId: task.id,
          summary: 'Ready for review via mailbox',
        }),
      });
      assert.equal(mailRes.status, 200);

      const tickRes = await fetch(`${srv.url}/api/deputy/tick`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(tickRes.status, 200);
      const tickJson = (await tickRes.json()) as { ok: boolean; pulse: { ticks: number } };
      assert.equal(tickJson.ok, true);
      assert.equal(tickJson.pulse.ticks, 1);

      const statusRes = await fetch(`${srv.url}/api/deputy`);
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        pulse: { ticks: number };
        pendingMailbox: unknown[];
      };
      assert.equal(statusJson.pulse.ticks, 1);
      assert.equal(statusJson.pendingMailbox.length, 0);

      while (!sseBuffer.includes('event: deputy')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      assert.match(sseBuffer, /event: deputy/);
      abort.abort();
    } finally {
      await srv.close();
    }
  });

  it('respects [agent] target tag in task title and never mis-dispatches to another idle worker', async () => {
    const dir = makeTempDir('tmpa-deputy-target-');
    const repo = HubRepository.init(dir, {
      name: 'deputy-target',
      runtime: 'mcp',
      maxConcurrentWorkers: 4,
      verifyMode: 'none',
    });
    try {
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
            name: 'be-api',
            role: 'Backend API',
            kind: 'gemini',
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

      const busyTask = repo.addTask('[be-api] Initial schema setup', { ts: 1000 });
      repo.recordEvent({ ts: 1001, who: 'lead', kind: 'dispatch', to: 'be-api', task: busyTask.id, text: 'Go' });
      repo.recordEvent({ ts: 1002, who: 'be-api', kind: 'start', task: busyTask.id, text: 'Working' });

      const apiTask = repo.addTask('[be-api] Build REST API endpoints', { ts: 1003, priority: 'P0' });
      const genericTask = repo.addTask('Update shared config docs', { ts: 1004, priority: 'P1' });

      const deputy = new DeputyWatcher({ repo, nowFn: () => 1010 });
      await deputy.tick();

      // fw-uplink is idle and takes genericTask, while apiTask waits for be-api rather than mis-dispatching
      const afterFirstTick = repo.getTasks().tasks;
      assert.equal(afterFirstTick.find((t) => t.id === apiTask.id)?.step, 'queued');
      assert.equal(afterFirstTick.find((t) => t.id === apiTask.id)?.agent, null);
      assert.equal(afterFirstTick.find((t) => t.id === genericTask.id)?.step, 'dispatched');
      assert.equal(afterFirstTick.find((t) => t.id === genericTask.id)?.agent, 'fw-uplink');

      // Once be-api finishes busyTask (verifyMode='none' auto-transitions accept -> done), next deputy tick dispatches apiTask specifically to be-api
      repo.recordEvent({ ts: 1015, who: 'be-api', kind: 'deliver', task: busyTask.id, text: 'Done' });
      repo.recordEvent({ ts: 1016, who: 'lead', kind: 'accept', task: busyTask.id, text: 'Accept' });

      await deputy.tick();
      const afterSecondTick = repo.getTasks().tasks;
      assert.equal(afterSecondTick.find((t) => t.id === apiTask.id)?.step, 'dispatched');
      assert.equal(afterSecondTick.find((t) => t.id === apiTask.id)?.agent, 'be-api');
    } finally {
      repo.close();
    }
  });

  it('resets quiet timer on newly dispatched task and clears stale worktree on idle agents', async () => {
    const dir = makeTempDir('tmpa-deputy-quiet-reset-');
    const repo = HubRepository.init(dir, { name: 'quiet-reset', runtime: 'mcp', verifyMode: 'none' });
    try {
      const team = buildTeam(false);
      team.agents[0].worktree = 'tmpa/t-1';
      repo.upsertTeam(team);

      const t1 = repo.addTask('Old finished task', { ts: 1000 });
      repo.recordEvent({ ts: 1001, who: 'lead', kind: 'dispatch', to: 'd1', task: t1.id, text: 'Go' });
      repo.recordEvent({ ts: 1002, who: 'd1', kind: 'start', task: t1.id, text: 'Working' });
      repo.recordEvent({ ts: 1010, who: 'd1', kind: 'deliver', task: t1.id, text: 'Done' });
      repo.recordEvent({ ts: 1011, who: 'lead', kind: 'accept', task: t1.id, text: 'Accept' });

      // d1 is idle 120 minutes later -> stale member.worktree should be hidden as null
      const t2 = repo.addTask('[d1] Fresh follow-up task after long idle', { ts: 1010 + 120 * 60 });
      const nowIdle = 1010 + 120 * 60;
      const idleHealth = derivePaneHealth(
        repo.getTeam(),
        repo.getTasks().tasks,
        repo.readEvents(0, 100).items,
        repo.listPaneSnapshots(),
        nowIdle,
      );
      assert.equal(idleHealth.find((r) => r.name === 'd1')?.worktree, null);

      // Deputy dispatches t2 at nowIdle; d1 has zero prior events on t2, so quietMinutes must be 0
      const deputy = new DeputyWatcher({ repo, nowFn: () => nowIdle });
      const pulse = await deputy.tick();
      assert.deepEqual(pulse.staleWarn, []);
      assert.deepEqual(pulse.staleBad, []);
      assert.equal(repo.getTasks().tasks.find((t) => t.id === t2.id)?.step, 'dispatched');

      const activeHealth = derivePaneHealth(
        repo.getTeam(),
        repo.getTasks().tasks,
        repo.readEvents(0, 100).items,
        repo.listPaneSnapshots(),
        nowIdle,
      );
      const d1Row = activeHealth.find((r) => r.name === 'd1')!;
      assert.equal(d1Row.quietMinutes, 0);
      assert.equal(d1Row.quietLevel, 'ok');
      assert.equal(repo.listVerifyQueue('pending').length, 0);
    } finally {
      repo.close();
    }
  });

  it('routes [rv] tagged tasks exclusively to the explicit reviewer rather than idle developers', async () => {
    const dir = makeTempDir('tmpa-deputy-rv-tag-');
    const repo = HubRepository.init(dir, { name: 'rv-tag', runtime: 'mcp', verifyMode: 'human' });
    try {
      repo.upsertTeam(buildTeam(true));
      // d1 is an idle developer; rv is busy reviewing Task #1 first
      const tDev = repo.addTask('[d1] Feature module', { ts: 2000 });
      repo.recordEvent({ ts: 2001, who: 'lead', kind: 'dispatch', to: 'd1', task: tDev.id, text: 'Go' });
      repo.recordEvent({ ts: 2002, who: 'd1', kind: 'start', task: tDev.id, text: 'Work' });
      repo.recordEvent({ ts: 2003, who: 'd1', kind: 'deliver', task: tDev.id, text: 'Ready' });
      repo.recordEvent({ ts: 2004, who: 'rv', kind: 'review', task: tDev.id, text: 'begin review' });

      // d2 and d3 are already idle in buildTeam(true); rv is busy reviewing tDev

      const rvAuditTask = repo.addTask('[rv] 全仓独立代码审核与安全契约核验', { ts: 2005, priority: 'P0' });
      const deputy = new DeputyWatcher({ repo, nowFn: () => 2010 });
      await deputy.tick();

      // d2 is idle, yet rvAuditTask MUST NOT be mis-dispatched to d2 while rv is busy
      const mid = repo.getTasks().tasks.find((t) => t.id === rvAuditTask.id)!;
      assert.equal(mid.step, 'queued');
      assert.equal(mid.agent, null);

      // Once rv passes tDev and lead accepts+completes, next tick dispatches rvAuditTask directly to rv
      repo.recordEvent({ ts: 2011, who: 'rv', kind: 'review', task: tDev.id, text: 'pass' });
      const v1 = repo.recordEvent({ ts: 2012, who: 'lead', kind: 'accept', task: tDev.id, text: 'Accept' }).verifyItem!;
      repo.submitVerify({ id: v1.id, decision: 'pass' });

      await deputy.tick();
      const after = repo.getTasks().tasks.find((t) => t.id === rvAuditTask.id)!;
      assert.equal(after.step, 'dispatched');
      assert.equal(after.agent, 'rv');
    } finally {
      repo.close();
    }
  });
});
