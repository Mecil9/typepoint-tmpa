import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeProjectConfig } from '../src/core/config.js';
import {
  buildSortedSeatRows,
  formatQuietNoReportLabel,
  formatSeatModelShort,
  isAgentErrored,
  isAgentQuietNoReport,
  resolveAgentCardTone,
} from '../src/core/homeMetrics.js';
import {
  cleanRoutingModelLabel,
  inferAgentKind,
  normalizeAgentKind,
  parseMemberRoutingJson,
} from '../src/core/memberRouting.js';
import { HubRepository } from '../src/db/repository.js';
import type { PaneHealthRow } from '../src/types.js';

function makePane(overrides: Partial<PaneHealthRow>): PaneHealthRow {
  return {
    name: 'worker-a',
    role: 'Developer',
    kind: 'claude',
    runtime: 'orca',
    model: 'Claude Opus',
    paneId: 'orca_session_id:11111111-1111-1111-1111-111111111111',
    status: 'working',
    quietMinutes: 10,
    quietLevel: 'ok',
    interrupted: null,
    currentTaskId: 101,
    currentTaskTitle: 'Implement feature',
    lastEventAt: 1000,
    lastDeliveredAt: null,
    ...overrides,
  };
}

test('card semantics: running-quiet agent stays green (not errored) with explicit no-report label', () => {
  const quietWorking = makePane({
    name: 'core-asr',
    status: 'working',
    quietMinutes: 125,
    quietLevel: 'bad',
    interrupted: null,
  });

  assert.equal(isAgentErrored(quietWorking), false);
  assert.equal(resolveAgentCardTone(quietWorking), 'ok');
  assert.equal(isAgentQuietNoReport(quietWorking), true);
  assert.equal(formatQuietNoReportLabel(quietWorking.quietMinutes, 'zh'), '125 分钟无回报');
  assert.equal(formatQuietNoReportLabel(quietWorking.quietMinutes, 'zh', true), '125m 无回报');
  assert.equal(formatQuietNoReportLabel(quietWorking.quietMinutes, 'en'), '125m no report');
  assert.equal(formatQuietNoReportLabel(quietWorking.quietMinutes, 'en', true), '125m quiet');

  const trulyBlocked = makePane({
    name: 'worker-err',
    status: 'blocked',
    quietMinutes: 15,
    quietLevel: 'bad',
  });
  assert.equal(isAgentErrored(trulyBlocked), true);
  assert.equal(resolveAgentCardTone(trulyBlocked), 'danger');
  assert.equal(isAgentQuietNoReport(trulyBlocked), false);

  const missingPane = makePane({
    name: 'worker-missing',
    status: 'unknown',
    interrupted: 'Pane orca_session_id:dead missing',
    quietLevel: 'bad',
    quietMinutes: 99,
  });
  assert.equal(isAgentErrored(missingPane), true);
  assert.equal(resolveAgentCardTone(missingPane), 'danger');

  const idleFresh = makePane({
    name: 'worker-idle',
    status: 'idle',
    quietMinutes: 5,
    quietLevel: 'ok',
  });
  assert.equal(resolveAgentCardTone(idleFresh), 'neutral');
  assert.equal(isAgentQuietNoReport(idleFresh), false);
});

test('formatSeatModelShort strips host suffix cleanly and preserves Gemini Neon / Grok', () => {
  assert.equal(formatSeatModelShort('Gemini Neon（Orca 会话）'), 'Gemini Neon');
  assert.equal(formatSeatModelShort('Grok 4.7（Orca 会话）'), 'Grok 4.7');
  assert.equal(formatSeatModelShort('Claude Sonnet (Orca)'), 'Claude Sonnet');
  assert.equal(formatSeatModelShort('Codex GPT-6.2-Sol high'), 'GPT-6.2-Sol');
});

test('buildSortedSeatRows ranks active working seats before errored, quiet, and idle seats', () => {
  const rows = buildSortedSeatRows(
    [
      makePane({ name: 'idle-1', status: 'idle', quietLevel: 'ok', quietMinutes: 5 }),
      makePane({ name: 'err-1', status: 'blocked', quietLevel: 'bad', quietMinutes: 20 }),
      makePane({ name: 'work-quiet', status: 'working', quietLevel: 'bad', quietMinutes: 110 }),
    ],
    [],
  );
  assert.deepEqual(
    rows.map((r) => r.pane.name),
    ['work-quiet', 'err-1', 'idle-1'],
  );
});

test('parseMemberRoutingJson parses map & array formats, aliases, orca chat IDs, and agent kinds', () => {
  assert.equal(normalizeAgentKind('grok'), 'grok');
  assert.equal(normalizeAgentKind('antigravity'), 'antigravity');
  assert.equal(inferAgentKind(undefined, 'agy gemini-4-neon', 'Gemini Neon（Orca 会话）'), 'antigravity');
  assert.equal(inferAgentKind(undefined, 'Grok 4.7', 'Grok 4.7（Orca 会话）'), 'grok');
  assert.equal(cleanRoutingModelLabel('Gemini Neon（Orca 会话）'), 'Gemini Neon');

  const entries = parseMemberRoutingJson(
    {
      lead_cn: {
        host: 'orca',
        orca: { kind: 'chat', id: 'adec71ee-0891-4b40-8a07-c0340f1d80b4' },
        target: 'claude',
        model: 'Claude Opus（Orca 会话）',
      },
      deputy: {
        host: 'orca',
        orca: { kind: 'chat', id: '87dba2b7-b471-49b4-aabd-52acf1955fd9' },
        target: 'Grok 4.7',
        model: 'Grok 4.7（Orca 会话）',
        pane: 'orca:deputy',
      },
      'pack-a': {
        host: 'orca',
        orca: { kind: 'chat', id: 'd05fd741-a832-4fe2-a03f-2e1a1ff050cf' },
        target: 'agy gemini-4-neon',
        model: 'Gemini Neon（Orca 会话）',
      },
    },
    { lead_cn: 'controller' },
  );

  const byName = new Map(entries.map((e) => [e.name, e]));
  assert.equal(byName.get('controller')?.pane, 'orca_session_id:adec71ee-0891-4b40-8a07-c0340f1d80b4');
  assert.equal(byName.get('controller')?.kind, 'claude');
  assert.equal(byName.get('controller')?.model, 'Claude Opus');

  assert.equal(byName.get('deputy')?.pane, 'orca_session_id:87dba2b7-b471-49b4-aabd-52acf1955fd9');
  assert.equal(byName.get('deputy')?.kind, 'grok');
  assert.equal(byName.get('deputy')?.model, 'Grok 4.7');

  assert.equal(byName.get('pack-a')?.pane, 'orca_session_id:d05fd741-a832-4fe2-a03f-2e1a1ff050cf');
  assert.equal(byName.get('pack-a')?.kind, 'antigravity');
  assert.equal(byName.get('pack-a')?.model, 'Gemini Neon');

  const arrEntries = parseMemberRoutingJson({
    members: [
      { name: 'dev-1', pane: 'orca_session_id:aaaa-bbbb', kind: 'codex', model: 'GPT-6' },
    ],
  });
  assert.equal(arrEntries.length, 1);
  assert.equal(arrEntries[0]?.session, 'aaaa-bbbb');
  assert.equal(arrEntries[0]?.kind, 'codex');
});

test('HubRepository.syncMemberRoutingFromConfig updates rotated panes/models and clears stale missing snapshots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-routing-sync-'));
  try {
    const repo = HubRepository.open(dir);
    repo.ensureProject({ name: 'demo', runtime: 'orca', lang: 'zh' });
    repo.upsertTeam({
      orchestrator: {
        name: 'controller',
        role: 'Lead Orchestrator',
        kind: 'claude',
        runtime: 'orca',
        model: 'Claude',
        permission: 'auto',
        review: false,
        pane: 'orca_session_id:old-ctrl',
        session: 'old-ctrl',
        createdBy: 'user',
      },
      agents: [
        {
          name: 'deputy',
          role: 'Deputy Watcher',
          kind: 'claude',
          runtime: 'orca',
          model: 'Claude Sonnet',
          permission: 'auto',
          review: false,
          pane: 'orca_session_id:old-dep',
          session: 'old-dep',
          createdBy: 'user',
        },
        {
          name: 'builder',
          role: 'Pack Builder',
          kind: 'codex',
          runtime: 'orca',
          model: 'Codex GPT-6.2',
          permission: 'auto',
          review: false,
          pane: 'orca_session_id:old-bld',
          session: 'old-bld',
          createdBy: 'user',
        },
      ],
    });
    repo.upsertPaneSnapshots([
      {
        name: 'deputy',
        paneId: 'orca_session_id:old-dep',
        runtime: 'orca',
        kind: 'claude',
        status: 'unknown',
        interrupted: 'Pane orca_session_id:old-dep missing',
        since: 1000,
        lastHeartbeatAt: 1000,
      },
    ]);

    const routingFile = join(dir, 'routing.json');
    writeFileSync(
      routingFile,
      JSON.stringify({
        deputy: {
          host: 'orca',
          orca: { kind: 'chat', id: 'new-dep-uuid' },
          target: 'Grok 4.7',
          model: 'Grok 4.7（Orca 会话）',
        },
        builder: {
          host: 'orca',
          orca: { kind: 'chat', id: 'new-bld-uuid' },
          target: 'agy gemini-4-neon',
          model: 'Gemini Neon（Orca 会话）',
        },
      }),
    );
    writeProjectConfig(dir, { memberRoutingFile: routingFile });

    const updated = repo.syncMemberRoutingFromConfig();
    assert.equal(updated, 2);

    const team = repo.getTeam();
    const deputy = team.agents.find((a) => a.name === 'deputy');
    const builder = team.agents.find((a) => a.name === 'builder');
    assert.equal(deputy?.pane, 'orca_session_id:new-dep-uuid');
    assert.equal(deputy?.kind, 'grok');
    assert.equal(deputy?.model, 'Grok 4.7');
    assert.equal(deputy?.role, 'Deputy Watcher');

    assert.equal(builder?.pane, 'orca_session_id:new-bld-uuid');
    assert.equal(builder?.kind, 'antigravity');
    assert.equal(builder?.model, 'Gemini Neon');

    // Stale "missing" snapshot for old-dep was purged immediately on pane rotation
    const snaps = repo.listPaneSnapshots();
    assert.equal(snaps.find((s) => s.name === 'deputy'), undefined);

    // Second call with unchanged file is a no-op
    assert.equal(repo.syncMemberRoutingFromConfig(), 0);

    repo.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
