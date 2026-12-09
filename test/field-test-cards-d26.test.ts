import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseFieldTestCardMarkdown } from '../src/core/fieldTestCards.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';

const SAMPLE_MD = `# 点问 0.6.7（168）用户测试步骤卡

在这台 Mac 完成两组测试。每组遇到异常时，记下时间和看到的结果。

## 08 号板 · 自动回连和麦克风权限

1. 唤醒 08 号板，打开「我的点问」→ 应看到 \`TypePoint-0008\` 自动显示为已连接。
2. 用 08 的点问主键单击开始听写｜判过：这句话上屏且不弹系统麦克风权限卡。

## 主窗口 · 首启状态和缩放

1. 从点问菜单打开主窗口，拖动边角先缩小再放大。
`;

test('D26: parses standard # / ## / numbered-step Markdown test card with version, groups, and action->expected split', () => {
  const card = parseFieldTestCardMarkdown(SAMPLE_MD, { id: 'card-067', refPath: 'docs/test-cards/0.6.7.md' });
  assert.equal(card.title, '点问 0.6.7（168）用户测试步骤卡');
  assert.equal(card.version, '0.6.7（168）');
  assert.ok(card.intro?.includes('在这台 Mac 完成两组测试'));
  assert.equal(card.steps.length, 3);
  assert.equal(card.steps[0].group, '08 号板 · 自动回连和麦克风权限');
  assert.ok(card.steps[0].action.includes('唤醒 08 号板'));
  assert.ok(card.steps[0].expected?.includes('TypePoint-0008'));
  assert.ok(card.steps[1].expected?.includes('不弹系统麦克风权限卡'));
  assert.equal(card.steps[2].group, '主窗口 · 首启状态和缩放');
  assert.equal(card.steps[2].expected, null);
});

test('D26: persists step checks & pass/fail results across re-imports, emits events, and syncs docs/test-cards/*.md', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-d26-http-'));
  try {
    const repo = HubRepository.init(dir, { name: 'FieldCardTest', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
    repo.close();

    // Put a Markdown card into the convention directory `docs/test-cards/`
    mkdirSync(join(dir, 'docs', 'test-cards'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'test-cards', 'mac-067.md'), SAMPLE_MD, 'utf8');

    const srv = await startTmpaServer(dir, { port: 0, deputyIntervalMs: 0, watchdogIntervalMs: 0 });
    try {
      const baseUrl = `http://127.0.0.1:${srv.port}`;
      const tokenRes = await (await fetch(`${baseUrl}/api/token`)).json();
      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': tokenRes.token };

      // 1. /api/state automatically syncs docs/test-cards/*.md and exposes fieldTestCards
      const st1 = await (await fetch(`${baseUrl}/api/state`)).json();
      assert.equal(st1.fieldTestCards.length, 1);
      const card = st1.fieldTestCards[0];
      assert.equal(card.id, 'md:test-cards:mac-067');
      assert.equal(card.steps.length, 3);
      assert.equal(card.steps[0].checked, false);

      // 2. Toggle step 0 -> persists in SQLite AND writes an event
      const stepRes = await (
        await fetch(`${baseUrl}/api/field-tests/step`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: card.id, stepIndex: 0, checked: true }),
        })
      ).json();
      assert.equal(stepRes.ok, true);
      assert.equal(stepRes.card.steps[0].checked, true);
      assert.ok(stepRes.event.text.includes('[实测勾选]'));

      // 3. Re-fetching /api/state (which re-scans docs/test-cards) MUST preserve user checkmark!
      const st2 = await (await fetch(`${baseUrl}/api/state`)).json();
      assert.equal(st2.fieldTestCards[0].steps[0].checked, true);

      // 4. Submit final verdict ("failed" with one-line note) -> persists + emits verify_reject event
      const verdictRes = await (
        await fetch(`${baseUrl}/api/field-tests/result`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ id: card.id, decision: 'failed', note: '13号板第二句偶发漏字' }),
        })
      ).json();
      assert.equal(verdictRes.ok, true);
      assert.equal(verdictRes.card.status, 'failed');
      assert.equal(verdictRes.card.resultNote, '13号板第二句偶发漏字');
      assert.equal(verdictRes.event.kind, 'verify_reject');
      assert.ok(verdictRes.event.text.includes('13号板第二句偶发漏字'));

      // 5. Re-fetching /api/state preserves submitted verdict too
      const st3 = await (await fetch(`${baseUrl}/api/state`)).json();
      assert.equal(st3.fieldTestCards[0].status, 'failed');
      assert.ok(st3.events.some((e: { kind: string; text: string }) => e.kind === 'verify_reject' && e.text.includes('13号板第二句偶发漏字')));
    } finally {
      await srv.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D26: typepoint-legacy field cards importer filters hidden/paused cards and imports active now[] + md cards incrementally', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tmpa-d26-imp-'));
  try {
    const srcDir = join(base, 'reviews-v3');
    const dstDir = join(base, 'workspace');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, '现场.json'),
      JSON.stringify({
        now: [
          { id: 'c-hidden', title: 'Hidden Card', status: '暂停', hidden: true, steps: ['step 1'] },
          {
            id: 'c-win',
            title: 'Windows 检查更新',
            device: 'YGG Windows ≥130',
            status: '待测',
            steps: ['点检查更新｜判过：显示 3.9.59'],
            pass: '显示 3.9.59',
            stop: '不点升级',
          },
        ],
      }),
      'utf8',
    );
    const mdPath = join(base, 'Mac0.6.7-b168', '用户测试步骤卡.md');
    mkdirSync(join(base, 'Mac0.6.7-b168'), { recursive: true });
    writeFileSync(mdPath, SAMPLE_MD, 'utf8');

    const repo = HubRepository.init(dstDir, { name: 'TPField', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
    repo.close();

    // @ts-ignore - ESM example script outside tsconfig rootDir
    const mod = await import('../../examples/importers/typepoint-legacy/import-field-cards.mjs');
    const r1 = await mod.runImportFieldCards({ srcDir, dstDir, mdFiles: [mdPath] });
    assert.equal(r1.writtenCards, 2);
    assert.equal(r1.pendingInDb, 2);

    // Second run with no file changes writes 0
    const r2 = await mod.runImportFieldCards({ srcDir, dstDir, mdFiles: [mdPath] });
    assert.equal(r2.writtenCards, 0);
    assert.equal(r2.pendingInDb, 2);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
