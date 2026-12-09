import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  computeTokenSharePct,
  formatExactTokenCount,
  formatLargeTokenCount,
  REPORT_CATEGORIES,
  sumTokenBucketBigInt,
} from '../src/core/reportMetrics.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';
import type { ReportRecord } from '../src/types.js';

test('D16: BigInt token metrics handle 100B+, 1T+, and beyond MAX_SAFE_INTEGER without overflow', () => {
  assert.equal(REPORT_CATEGORIES.length, 5);
  assert.deepEqual(
    REPORT_CATEGORIES.map((c) => c.id),
    ['daily', 'weekly', 'monthly', 'progress', 'event_daily'],
  );

  // 186.42B (千亿级)
  const bucket100B = {
    name: 'claude-opus',
    sessions: 412,
    input: 12_400_000_000,
    cacheRead: 168_900_500_123,
    cacheWrite: 3_120_000_000,
    output: 2_000_000_000,
  };
  const sum = sumTokenBucketBigInt(bucket100B);
  assert.equal(sum, 186_420_500_123n);
  assert.equal(formatLargeTokenCount(sum), '186.42B');
  assert.ok(formatExactTokenCount(sum, 'zh').includes('186,420,500,123'));
  assert.ok(formatExactTokenCount(sum, 'zh').includes('1864.21 亿'));

  // Trillion + beyond Number.MAX_SAFE_INTEGER (BigInt exact)
  assert.equal(formatLargeTokenCount(2_345_678_901_234n), '2.35T');
  assert.equal(formatLargeTokenCount(99_007_199_254_740_999n), '99.01P');
  assert.equal(computeTokenSharePct(168_900_500_123n, sum), 90.6);
});

test('D16: recordTokenDelta splits token usage by day, model, tool, and member', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-d16-tok-'));
  try {
    const repo = HubRepository.init(dir, { name: 'TokTest', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
    repo.recordTokenDelta({
      agent: 'core-web',
      tool: 'claude',
      model: 'claude-opus-4',
      day: '2026-12-08',
      input: 50_000_000_000,
      cacheRead: 120_000_000_000,
      output: 5_000_000_000,
      sessions: 12,
    });
    const updated = repo.recordTokenDelta({
      agent: 'win-ui',
      tool: 'codex',
      model: 'gpt-5.4',
      day: '2026-12-09',
      input: 30_000_000_000,
      cacheRead: 40_000_000_000,
      output: 3_000_000_000,
      sessions: 8,
    });

    assert.equal(sumTokenBucketBigInt(updated.total), 248_000_000_000n);
    assert.equal(updated.byDay?.length, 2);
    assert.equal(updated.byDay?.[0].name, '2026-12-08');
    assert.equal(updated.byDay?.[1].name, '2026-12-09');
    assert.equal(updated.byModel?.length, 2);
    assert.equal(updated.byModel?.[0].name, 'claude-opus-4');
    assert.equal(updated.byAgent.length, 2);
    assert.equal(updated.byAgent[0].name, 'core-web');
    repo.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D20: /api/state excludes report bodies, /api/reports paginates metadata-only, and /api/reports/:id loads body on demand', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-d20-http-'));
  const kinds: ReportRecord['kind'][] = ['daily', 'weekly', 'monthly', 'progress', 'event_daily'];
  const bigBody = `# Report Body\n\n${'Detailed markdown line for pagination verification.\n'.repeat(180)}`;

  const seedReports: ReportRecord[] = [];
  for (let i = 0; i < 35; i += 1) {
    const kind = kinds[i % kinds.length];
    seedReports.push({
      id: `rep-${String(i + 1).padStart(3, '0')}`,
      kind,
      title: `${kind.toUpperCase()} Report #${i + 1}`,
      period: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
      bodyMd: `${bigBody}\nUNIQUE_MARKER_${i + 1}`,
      createdAt: 1700000000 + i * 60,
    });
  }

  const repo = HubRepository.init(dir, { name: 'RepTest', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
  repo.upsertReports(seedReports);
  repo.close();

  const srv = await startTmpaServer(dir, { port: 0, deputyIntervalMs: 0, watchdogIntervalMs: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    // 1. /api/state MUST NOT stuff the reports table or report bodies into payload
    const stateRes = await fetch(`${baseUrl}/api/state`);
    const stateText = await stateRes.text();
    assert.ok(!stateText.includes('UNIQUE_MARKER_'), '/api/state must never contain report body markdown');
    const state = JSON.parse(stateText);
    assert.deepEqual(state.reports, []);
    assert.equal(state.reportsMeta.total, 35);
    assert.equal(state.reportsMeta.countsByKind.daily, 7);
    assert.equal(state.reportsMeta.countsByKind.event_daily, 7);

    // 2. /api/reports paginates metadata-only (no bodyMd field)
    const page1 = await (await fetch(`${baseUrl}/api/reports?page=1&limit=10`)).json();
    assert.equal(page1.total, 35);
    assert.equal(page1.totalPages, 4);
    assert.equal(page1.items.length, 10);
    assert.equal(page1.items[0].bodyMd, undefined);
    assert.ok(page1.items[0].bodyBytes > 5000);

    // 3. Category filter works for all 5 categories
    const progPage = await (await fetch(`${baseUrl}/api/reports?kind=progress&page=1&limit=20`)).json();
    assert.equal(progPage.total, 7);
    assert.ok(progPage.items.every((r: { kind: string }) => r.kind === 'progress'));

    // 4. On-demand body fetch via /api/reports/:id returns full markdown
    const detail = await (await fetch(`${baseUrl}/api/reports/rep-015`)).json();
    assert.equal(detail.id, 'rep-015');
    assert.ok(detail.bodyMd.includes('UNIQUE_MARKER_15'));

    // 5. Missing report returns 404
    const missing = await fetch(`${baseUrl}/api/reports/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
