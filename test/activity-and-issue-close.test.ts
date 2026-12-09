import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { derivePaneHealth } from '../src/core/derive.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';
import type { Event, PaneSnapshot, Task, TeamState } from '../src/types.js';

const sampleTeam: TeamState = {
  orchestrator: {
    name: 'controller',
    role: 'Orchestrator',
    kind: 'claude',
    runtime: 'orca',
    model: 'Claude',
    permission: 'auto',
    review: false,
    pane: 'orca_session_id:ctrl',
    session: 'ctrl',
    createdBy: 'user',
  },
  agents: [
    {
      name: 'core-asr',
      role: 'ASR',
      kind: 'claude',
      runtime: 'orca',
      model: 'Claude Opus',
      permission: 'auto',
      review: false,
      pane: 'orca_session_id:asr',
      session: 'asr',
      createdBy: 'user',
    },
    {
      name: 'deepseek',
      role: 'Reviewer 1',
      kind: 'pi',
      runtime: 'orca',
      model: 'DeepSeek v4',
      permission: 'auto',
      review: true,
      pane: 'orca_session_id:ds1',
      session: 'ds1',
      createdBy: 'user',
    },
    {
      name: 'deepseek2',
      role: 'Reviewer 2',
      kind: 'pi',
      runtime: 'orca',
      model: 'DeepSeek v4',
      permission: 'auto',
      review: true,
      pane: 'orca_session_id:ds2',
      session: 'ds2',
      createdBy: 'user',
    },
  ],
};

test('derivePaneHealth uses runtime lastActivityAt and directed/relay events instead of stale import since', () => {
  const nowSec = 100_000;
  const oldImportTs = nowSec - 400 * 60; // 400 minutes ago

  const tasks: Task[] = [
    {
      id: 161,
      title: 'FUT-01 Local ASR',
      agent: 'core-asr',
      step: 'working',
      since: oldImportTs,
      planItemId: 'FUT-01',
      milestoneId: 'n5',
      priority: 'P1',
      acceptanceCriteria: null,
      externalId: 'FUT-01',
      history: [{ ts: oldImportTs, step: 'working', by: 'core-asr' }],
    },
    {
      id: 262,
      title: 'MODE-049 Old Correction Mode',
      agent: 'deepseek',
      step: 'working',
      since: oldImportTs,
      planItemId: 'MODE-049',
      milestoneId: 'n5',
      priority: 'P1',
      acceptanceCriteria: null,
      externalId: 'MODE-049',
      history: [{ ts: oldImportTs, step: 'working', by: 'deepseek' }],
    },
  ];

  const snapshots: PaneSnapshot[] = [
    {
      name: 'core-asr',
      paneId: 'orca_session_id:asr',
      runtime: 'orca',
      kind: 'claude',
      status: 'working',
      interrupted: null,
      since: nowSec,
      lastHeartbeatAt: nowSec,
      lastActivityAt: nowSec - 5 * 60, // Active in Orca 5 minutes ago!
    },
    {
      name: 'deepseek',
      paneId: 'orca_session_id:ds1',
      runtime: 'orca',
      kind: 'pi',
      status: 'idle',
      interrupted: null,
      since: nowSec,
      lastHeartbeatAt: nowSec,
      lastActivityAt: nowSec - 10 * 60, // Finished review 10 minutes ago!
    },
    {
      name: 'deepseek2',
      paneId: 'orca_session_id:ds2',
      runtime: 'orca',
      kind: 'pi',
      status: 'working',
      interrupted: null,
      since: nowSec,
      lastHeartbeatAt: nowSec,
      lastActivityAt: nowSec - 120 * 60, // Actually silent for 120m
    },
  ];

  const events: Event[] = [
    {
      n: 1,
      ts: nowSec - 8 * 60,
      who: 'claude',
      kind: 'note',
      to: 'core-asr',
      task: null,
      file: null,
      text: '[通知] 通知 core-asr：继续跑 FUT-01 组合门禁',
    },
    {
      n: 2,
      ts: nowSec - 12 * 60,
      who: 'claude',
      kind: 'note',
      to: 'deepseek',
      task: null,
      file: null,
      text: '[通知] 通知 deepseek：初审单：win-ui G-01 会议窗口重排',
    },
    {
      n: 3,
      ts: nowSec - 7 * 60,
      who: 'claude',
      kind: 'note',
      to: 'deputy',
      task: null,
      file: null,
      text: '[通知] 通知 deputy：deepseek→deputy：win-ui G-01 初审完成',
    },
  ];

  const rows = derivePaneHealth(sampleTeam, tasks, events, snapshots, nowSec);
  const asr = rows.find((r) => r.name === 'core-asr')!;
  const ds1 = rows.find((r) => r.name === 'deepseek')!;
  const ds2 = rows.find((r) => r.name === 'deepseek2')!;

  // core-asr: active in Orca 5m ago -> quietMinutes=5 (ok), NOT 400m!
  assert.equal(asr.status, 'working');
  assert.equal(asr.quietMinutes, 5);
  assert.equal(asr.quietLevel, 'ok');
  assert.equal(asr.currentTaskId, 161);

  // deepseek: newer dispatch for G-01 superseded stale MODE-049 AND Orca status is idle -> no longer stuck on #262!
  assert.equal(ds1.status, 'idle');
  assert.equal(ds1.currentTaskId, null);
  assert.equal(ds1.quietMinutes, 7);
  assert.equal(ds1.quietLevel, 'ok');

  // deepseek2: must NOT inherit deepseek's events; stays truly 120m quiet!
  assert.equal(ds2.status, 'working');
  assert.equal(ds2.quietMinutes, 120);
  assert.equal(ds2.quietLevel, 'bad');
});

test('derivePaneHealth never triggers quiet warnings on idle (done) sessions or queued prerequisite-waiting tasks', () => {
  const nowSec = 100_000;
  const queuedDispatchTs = nowSec - 77 * 60; // 77 minutes ago

  const queuedTasks: Task[] = [
    {
      id: 179,
      title: 'MODE-042 显示脱敏处理依据',
      agent: 'core-asr',
      step: 'queued',
      since: queuedDispatchTs,
      planItemId: 'MODE-042',
      milestoneId: 'n5',
      priority: 'P1',
      acceptanceCriteria: null,
      externalId: 'MODE-042',
      history: [{ ts: queuedDispatchTs, step: 'queued', by: 'controller' }],
    },
  ];
  const idleSnaps: PaneSnapshot[] = [
    {
      name: 'core-asr',
      paneId: 'orca_session_id:asr',
      runtime: 'orca',
      kind: 'claude',
      status: 'idle',
      interrupted: null,
      since: nowSec,
      lastHeartbeatAt: nowSec,
      lastActivityAt: queuedDispatchTs,
    },
  ];
  const queuedEvents: Event[] = [
    {
      n: 10,
      ts: queuedDispatchTs,
      who: 'claude',
      kind: 'note',
      to: 'core-asr',
      task: null,
      file: null,
      text: '[通知] 通知 core-asr：排队单 MODE-042，等前置清空再开工',
    },
  ];

  const rows = derivePaneHealth(sampleTeam, queuedTasks, queuedEvents, idleSnaps, nowSec);
  const asr = rows.find((r) => r.name === 'core-asr')!;
  assert.equal(asr.status, 'idle');
  assert.equal(asr.currentTaskId, null);
  assert.equal(asr.quietLevel, 'ok');
});

test('POST /api/issues/close closes issue manually, records event, and enqueues orchestrator_inbox notification', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-issue-close-'));
  try {
    const repo = HubRepository.open(dir);
    repo.ensureProject({ name: 'demo', runtime: 'mcp', lang: 'zh' });
    repo.upsertIssue({
      id: 'U-232',
      title: '长句识别出错',
      severity: 'high',
      status: 'verify',
      owner: 'core-asr',
      closed: false,
    });
    repo.close();

    const server = await startTmpaServer(dir, {
      port: 0,
      watchdogIntervalMs: 0,
      deputyIntervalMs: 0,
    });

    try {
      const res = await fetch(`${server.url}/api/issues/close`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-TMPA-Token': server.token,
        },
        body: JSON.stringify({
          id: 'U-232',
          notifyTarget: 'core-asr',
          note: '170 实测已通过，手动关闭',
        }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        ok: boolean;
        issue: { id: string; closed: boolean; status: string; effect: string | null };
        inboxItem: { id: number; source: string; text: string; contextRef: string | null };
      };
      assert.equal(data.ok, true);
      assert.equal(data.issue.closed, true);
      assert.equal(data.issue.status, 'closed');
      assert.ok(data.issue.effect?.includes('170 实测已通过'));
      assert.equal(data.inboxItem.source, 'issue');
      assert.equal(data.inboxItem.contextRef, 'issue:U-232');
      assert.ok(data.inboxItem.text.includes('U-232'));
      assert.ok(data.inboxItem.text.includes('@core-asr'));
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
