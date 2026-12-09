import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { HubRepository } from '../src/db/repository.js';
import { applyImportBundle, validateBundle } from '../src/io/import.js';

test('D19: typepoint-legacy convert-to-bundle produces valid ImportBundleV1 across plan, tasks, pageProgress, reports, tokens, and field cards', async () => {
  const srcRoot = mkdtempSync(join(tmpdir(), 'tmpa-d19-src-'));
  const dstRoot = mkdtempSync(join(tmpdir(), 'tmpa-d19-dst-'));
  try {
    mkdirSync(join(srcRoot, '规划', 'tools'), { recursive: true });
    mkdirSync(join(srcRoot, '规划', '图'), { recursive: true });
    mkdirSync(join(srcRoot, 'ui-prototype'), { recursive: true });
    mkdirSync(join(srcRoot, '报告', '日报'), { recursive: true });

    writeFileSync(
      join(srcRoot, '规划', 'tools', 'agent-aliases.json'),
      JSON.stringify({ '旧→新': { 'app-ui': 'core-web' } }),
      'utf8',
    );
    writeFileSync(
      join(srcRoot, '规划', '功能点计划.json'),
      JSON.stringify({
        总览: { node: 'n5', now: 'Node 5 active' },
        nodes: [
          {
            id: 'n5',
            name: '节点五',
            sub: '更新和高级功能',
            sectors: [
              {
                name: '网页',
                rows: [
                  { id: 'UIW-001', t: 'Done item | P1', st: 'done' },
                  { id: 'UIW-009', t: 'Assistant page | P0', st: 'doing' },
                  { id: 'UIW-010', t: 'Unclaimed doing item | P2', st: 'doing' },
                ],
              },
            ],
          },
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(srcRoot, '规划', 'D97-页面进度.json'),
      JSON.stringify({
        pages: [
          {
            id: 'model',
            name: '模型设置',
            round: 1,
            order: 1,
            step: '节点一',
            owner: 'app-ui',
            partners: [{ pane: 'app-ui', role: 'UI' }],
            status: '开发中',
            testable: '12-10',
            note: '',
          },
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(srcRoot, '事件.jsonl'),
      `${JSON.stringify({ ts: 1765200000, who: 'claude', kind: 'dispatch', to: 'core-web', text: '通知 core-web：做 UIW-009' })}\n`,
      'utf8',
    );
    writeFileSync(join(srcRoot, '报告', '日报', '2026-12-09.md'), '# 日报\n正常推进。', 'utf8');
    writeFileSync(
      join(srcRoot, 'token用量.json'),
      JSON.stringify({
        total: { input: 100, cache_read: 900, cache_write: 50, output: 20, sessions: 2 },
        by_tool: { claude: { input: 100, cache_read: 900, cache_write: 50, output: 20, sessions: 2 } },
        by_agent: {},
      }),
      'utf8',
    );
    writeFileSync(
      join(srcRoot, '现场.json'),
      JSON.stringify({
        now: [{ id: 'c1', title: 'Smoke Test', version: '0.6.7', status: '待测', steps: ['Open app -> Works'] }],
      }),
      'utf8',
    );

    const mod = (await import(
      pathToFileURL(resolve('examples/importers/typepoint-legacy/convert-to-bundle.mjs')).href
    )) as {
      buildTypePointBundle: (opts: { srcDir: string; repoRoot: string }) => Promise<Record<string, unknown>>;
    };
    const bundle = (await mod.buildTypePointBundle({ srcDir: srcRoot, repoRoot: srcRoot })) as unknown as import('../src/types.js').ImportBundleV1 & {
      plan: { milestones: unknown[]; items: unknown[] };
      tasks: Array<{ externalId: string; step: string; assignee: string | null }>;
      pageProgress: Array<{ owner: string; status: string }>;
      reports: unknown[];
      fieldTestCards: unknown[];
    };
    validateBundle(bundle);

    assert.equal(bundle.currentMilestone, 'n5');
    assert.equal(bundle.plan.milestones.length, 1);
    assert.equal(bundle.plan.items.length, 3);
    // D22: UIW-009 proven working via dispatch event to core-web; UIW-010 has no proof -> queued!
    const t9 = bundle.tasks.find((t: { externalId: string }) => t.externalId === 'feat:UIW-009');
    const t10 = bundle.tasks.find((t: { externalId: string }) => t.externalId === 'feat:UIW-010');
    assert.equal(t9?.step, 'working');
    assert.equal(t9?.assignee, 'core-web');
    assert.equal(t10?.step, 'queued');
    assert.equal(t10?.assignee, null);

    // D97 alias normalized app-ui -> core-web and 开发中 -> dev
    assert.equal(bundle.pageProgress[0].owner, 'core-web');
    assert.equal(bundle.pageProgress[0].status, 'dev');
    assert.equal(bundle.reports.length, 1);
    assert.equal(bundle.fieldTestCards.length, 1);

    const repo = HubRepository.init(dstRoot, { name: 'd19-test', lang: 'zh', runtime: 'mcp' });
    const summary = applyImportBundle(repo, bundle);
    assert.equal(summary.milestonesAdded, 1);
    assert.equal(summary.itemsAdded, 3);
    assert.equal(summary.tasksAdded, 2);
    assert.equal(summary.reportsUpserted, 1);
    assert.equal(summary.pageProgressUpserted, 1);
    assert.equal(summary.fieldTestCardsUpserted, 1);
    assert.equal(repo.getPlan().currentMilestone, 'n5');
    repo.close();
  } finally {
    rmSync(srcRoot, { recursive: true, force: true });
    rmSync(dstRoot, { recursive: true, force: true });
  }
});
