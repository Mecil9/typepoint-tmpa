import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HubRepository } from '../src/db/repository.js';

test('typepoint-legacy reports + token importer imports 5 categories, skips .data/ and 自用/, and runs incrementally', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tmpa-tp-rep-'));
  try {
    const srcDir = join(base, 'reviews-v3');
    const dstDir = join(base, 'workspace');

    mkdirSync(join(srcDir, '报告', '日报'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '周报'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '月报'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '项目进度'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '事件日报', '.data'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '自用'), { recursive: true });
    mkdirSync(join(srcDir, '报告', '.周报草稿'), { recursive: true });

    writeFileSync(join(srcDir, '报告', '日报', '2026-12-09.md'), '# 日报 2026-12-09\n\n内容 A\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '周报', '2026-W50.md'), '# 周报 W50\n\n内容 B\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '月报', '2026-12.md'), '# 月报 2026-12\n\n内容 C\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '项目进度', '2026-12-09.md'), '# 进度 12-09\n\n内容 D\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '事件日报', '2026-12-09.md'), '# 事件日报 12-09\n\n内容 E\n', 'utf8');
    // Must be skipped:
    writeFileSync(join(srcDir, '报告', '事件日报', '.data', 'raw.md'), '# raw\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '自用', 'private.md'), '# private\n', 'utf8');
    writeFileSync(join(srcDir, '报告', '.周报草稿', 'draft.md'), '# draft\n', 'utf8');

    writeFileSync(
      join(srcDir, 'token用量.json'),
      JSON.stringify({
        generated_at: 1796808239,
        total: {
          sessions: 565,
          input: 800_168_472,
          cache_read: 112_698_251_581,
          cache_write: 615_882_554,
          output: 288_169_328,
        },
        by_tool: [
          { name: 'claude', sessions: 250, input: 310_709, cache_read: 51_688_388_702, cache_write: 569_287_408, output: 118_793_474 },
        ],
        by_agent: [
          { name: 'claude', sessions: 1, input: 91_723, cache_read: 16_886_275_854, cache_write: 200_202_049, output: 21_867_983 },
        ],
      }),
      'utf8',
    );

    const initRepo = HubRepository.init(dstDir, { name: 'TP', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
    initRepo.close();

    // @ts-ignore - ESM example script outside tsconfig rootDir
    const mod = await import('../../examples/importers/typepoint-legacy/import-reports-tokens.mjs');
    const r1 = await mod.runImportReportsAndTokens({ srcDir, dstDir });
    assert.equal(r1.totalReports, 5);
    assert.equal(r1.writtenReports, 5);
    assert.equal(r1.skippedReports, 0);
    assert.equal(r1.writtenToken, true);
    assert.equal(r1.tokenTotal, '114402471935');
    assert.equal(r1.tokenTotalYi, '1144.02');

    // Second run with no changes must skip every file and skip token write
    const r2 = await mod.runImportReportsAndTokens({ srcDir, dstDir });
    assert.equal(r2.totalReports, 5);
    assert.equal(r2.writtenReports, 0);
    assert.equal(r2.skippedReports, 5);
    assert.equal(r2.writtenToken, false);

    // Modifying one report updates ONLY that report incrementally
    writeFileSync(join(srcDir, '报告', '日报', '2026-12-09.md'), '# 日报 2026-12-09\n\n更新后的内容\n', 'utf8');
    const r3 = await mod.runImportReportsAndTokens({ srcDir, dstDir });
    assert.equal(r3.writtenReports, 1);
    assert.equal(r3.skippedReports, 4);

    const checkRepo = HubRepository.open(dstDir);
    const rep = checkRepo.getReport('daily:2026-12-09');
    assert.ok(rep?.bodyMd.includes('更新后的内容'));
    const tok = checkRepo.getTokenUsage();
    assert.equal(tok?.total.sessions, 565);
    assert.equal(tok?.total.cacheRead, 112_698_251_581);
    checkRepo.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
