import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeEvent } from '../src/core/events.js';
import {
  enrichTasksWithEventClaims,
  parseEventDispatchClaim,
  resolveControllerMemberNames,
} from '../src/core/homeMetrics.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';

test('normalizeEvent preserves `to` on note/ruling events and keeps >300 char text intact', () => {
  const longText = `[通知] ${'A'.repeat(300)}`;
  assert.equal(longText.length, 305);

  const evNote = normalizeEvent({ ts: 1700000100.4, who: 'lead', kind: 'note', to: 'core-web', text: longText });
  assert.equal(evNote.to, 'core-web');
  assert.equal(evNote.text.length, 305);

  const evRuling = normalizeEvent({ ts: 1700000200, who: 'lead', kind: 'ruling', to: 'core-asr', text: '裁定 core-asr：MODE-041 通过' });
  assert.equal(evRuling.kind, 'ruling');
  assert.equal(evRuling.to, 'core-asr');
});

test('importBundle deduplicates repeated/truncated events and readLatestEvents sorts by timestamp', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-ev-sync-'));
  try {
    const repo = HubRepository.init(dir, { name: 'EvSync', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
    const longBody = `[通知] ${'长消息内容用于测试防重复写入'.repeat(25)}`;

    // Simulate legacy truncated 300-char row already present in DB at older ts=1000
    repo.db
      .prepare(`INSERT INTO events (ts, who, kind, text, task, to_actor, file) VALUES (?, ?, ?, ?, NULL, NULL, NULL)`)
      .run(1000.0, 'board', 'note', longBody.slice(0, 300));
    // Simulate duplicate legacy row
    repo.db
      .prepare(`INSERT INTO events (ts, who, kind, text, task, to_actor, file) VALUES (?, ?, ?, ?, NULL, NULL, NULL)`)
      .run(1000.0, 'board', 'note', longBody.slice(0, 300));
    // Newer real live event at ts=5000
    repo.recordEvent({ ts: 5000.0, who: 'lead', kind: 'ruling', to: 'core-web', text: '裁定 core-web：MODE-041 通过' });

    // Re-importing the full 305+ char event at ts=1000 MUST be skipped (0 duplicates added)
    const res = repo.importBundle({
      version: 1,
      source: 'test-sync',
      events: [
        { ts: 1000.0, who: 'board', kind: 'note', to: 'lead', text: longBody },
        { ts: 6000.0, who: 'lead', kind: 'note', to: 'win-ui', text: '通知 win-ui：派单 DEV-055' },
      ],
    });
    assert.equal(res.eventsAdded, 1, 'must skip legacy 300-char truncated duplicate and add only the genuinely new event');

    // Even if a historical event with older ts=2000 is appended later with higher n,
    // readLatestEvents must still surface ts=6000 as the latest event!
    repo.recordEvent({ ts: 2000.0, who: 'board', kind: 'note', text: 'historical backfill' });
    const latest = repo.readLatestEvents(2);
    assert.equal(latest.items.length, 2);
    assert.equal(latest.items[0].ts, 5000);
    assert.equal(latest.items[1].ts, 6000);

    // deduplicateEvents cleans the pre-existing legacy duplicate
    const dedup = repo.deduplicateEvents();
    assert.equal(dedup.removed, 1);
    assert.equal(dedup.remaining, 4);

    repo.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D25: parses ruling/note/dispatch `to`, expands slash/tilde feature ranges, excludes deputy relay, and enriches /api/state', async () => {
  const members = ['lead', 'deputy', 'core-web', 'core-asr', 'win-ui'];
  const excludeMembers = new Set(['lead', 'deputy']);

  // 1. Slash list expansion: MODE-032／033／034／035
  const m1 = parseEventDispatchClaim(
    {
      kind: 'note',
      who: 'lead',
      to: 'core-web',
      task: null,
      text: '[通知] 通知 core-web：辅控派单·功能点 MODE-054＋MODE-032／033／034／035',
    },
    members,
    { excludeMembers },
  );
  assert.ok(m1);
  assert.equal(m1.assignee, 'core-web');
  assert.deepEqual(m1.refCodes.sort(), ['MODE-032', 'MODE-033', 'MODE-034', 'MODE-035', 'MODE-054']);

  // 2. Tilde range expansion + ruling kind
  const m2 = parseEventDispatchClaim(
    {
      kind: 'ruling',
      who: 'lead',
      to: 'core-asr',
      task: null,
      text: '裁定 core-asr：OPN-305～307 归你负责',
    },
    members,
    { excludeMembers },
  );
  assert.ok(m2);
  assert.equal(m2.assignee, 'core-asr');
  assert.deepEqual(m2.refCodes.sort(), ['OPN-305', 'OPN-306', 'OPN-307']);

  // 3. Relay notice to deputy MUST NOT assign task to deputy
  const mDeputy = parseEventDispatchClaim(
    {
      kind: 'note',
      who: 'lead',
      to: 'deputy',
      task: null,
      text: '[通知] 通知 deputy：deepseek→辅控：MODE-054 初审完成',
    },
    members,
    { excludeMembers },
  );
  assert.equal(mDeputy, null);

  // 4. Live HTTP /api/state enriches unassigned tasks from recent events
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-ev-http-'));
  const repo = HubRepository.init(dir, { name: 'ClaimHttp', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
  repo.upsertTeam({
    orchestrator: {
      name: 'lead',
      role: '总控',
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
        name: 'deputy',
        role: '辅控',
        kind: 'claude',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'user',
      },
      {
        name: 'core-web',
        role: 'Web Dev',
        kind: 'claude',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'user',
      },
    ],
  });
  const t1 = repo.addTask('MODE-033 感知学习开关', { externalId: 'feat:MODE-033', ts: 100 });
  const t2 = repo.addTask('MODE-034 光标上下文', { externalId: 'feat:MODE-034', ts: 101 });
  // Simulate wrong legacy assignment to deputy
  repo.db.prepare(`UPDATE tasks SET agent = ? WHERE id = ?`).run('deputy', t2.id);
  repo.recordEvent({
    ts: 200,
    who: 'lead',
    kind: 'note',
    to: 'core-web',
    text: '[通知] 通知 core-web：辅控派单 MODE-032／033／034',
  });
  repo.close();

  const ctrl = resolveControllerMemberNames({
    orchestrator: { name: 'lead' } as never,
    agents: [{ name: 'deputy', role: '辅控' } as never, { name: 'core-web', role: 'Web' } as never],
  });
  assert.ok(ctrl.has('lead'));
  assert.ok(ctrl.has('deputy'));
  assert.ok(!ctrl.has('core-web'));

  const srv = await startTmpaServer(dir, { port: 0, deputyIntervalMs: 0, watchdogIntervalMs: 0 });
  try {
    const state = await (await fetch(`http://127.0.0.1:${srv.port}/api/state`)).json();
    const out1 = state.tasks.tasks.find((t: { id: number }) => t.id === t1.id);
    const out2 = state.tasks.tasks.find((t: { id: number }) => t.id === t2.id);
    assert.equal(out1.agent, 'core-web');
    assert.equal(out2.agent, 'core-web');
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
