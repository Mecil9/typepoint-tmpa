import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildProtoDeepHash, buildReviewDeepHash, parseHashRoute } from '../src/core/hashRoute.js';
import { HubRepository } from '../src/db/repository.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';
import { startTmpaServer } from '../src/server/http.js';

function makeTempProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-proto-review-'));
  const repo = HubRepository.init(root, { name: 'proto-test', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
  repo.close();
  return root;
}

test('prototype reviews: register, submit approve/changes with blockNotes, emit events, preserve review on re-upsert', () => {
  const root = makeTempProject();
  try {
    const draftDir = join(root, 'ui-prototype');
    mkdirSync(draftDir, { recursive: true });
    const htmlFile = join(draftDir, 'asr-settings-confirm.html');
    writeFileSync(htmlFile, '<!doctype html><title>ASR Confirm</title><section id="s1"><h2>① 本地模式</h2></section>', 'utf8');

    const repo = HubRepository.open(root);
    try {
      const reg = repo.upsertPrototypeReview({
        id: 'asr-confirm',
        title: '模型设置·语音识别（本地／云端）确认稿',
        author: 'core-design',
        filePath: htmlFile,
        summary: '本地和云端切换确认',
      });
      assert.equal(reg.status, 'pending');
      assert.equal(reg.author, 'core-design');
      assert.ok(reg.previewUrl?.includes('/api/prototype-reviews/asr-confirm/view/asr-settings-confirm.html'));

      // Submit "有意见" with per-block feedback
      const { review: changed, event: ev1 } = repo.submitPrototypeReview({
        id: 'asr-confirm',
        status: 'changes_requested',
        overallNote: '整体清楚，但第 2 块文案要简化',
        blockNotes: [
          { blockId: 's1', blockTitle: '① 本地模式', decision: 'approve', note: '' },
          { blockId: 's2', blockTitle: '② 云端密钥', decision: 'comment', note: '去掉二级弹窗，行内提示即可' },
        ],
        reviewedBy: 'user',
      });
      assert.equal(changed.status, 'changes_requested');
      assert.equal(changed.overallNote, '整体清楚，但第 2 块文案要简化');
      assert.equal(changed.blockNotes.length, 2);
      assert.equal(ev1.kind, 'verify_reject');
      assert.equal(ev1.to, 'core-design');
      assert.match(ev1.text, /原型确认·有意见/);
      assert.match(ev1.text, /去掉二级弹窗/);

      // Re-upsert preserves user decision by default
      const reup = repo.upsertPrototypeReview({
        id: 'asr-confirm',
        title: '模型设置·语音识别（本地／云端）确认稿 v2',
        author: 'core-design',
        filePath: htmlFile,
      });
      assert.equal(reup.status, 'changes_requested');
      assert.equal(reup.overallNote, '整体清楚，但第 2 块文案要简化');

      // Approve ("照建议")
      const { review: approved, event: ev2 } = repo.submitPrototypeReview({
        id: 'asr-confirm',
        status: 'approved',
        overallNote: 'v2 照建议',
      });
      assert.equal(approved.status, 'approved');
      assert.equal(ev2.kind, 'verify_pass');
      assert.match(ev2.text, /原型确认·已确认·照建议/);
      assert.match(ev2.text, /asr-settings-confirm\.html/);

      // Lookup by filename or id
      const foundByFile = repo.findPrototypeReviewByIdOrFile('asr-settings-confirm.html');
      assert.equal(foundByFile?.id, 'asr-confirm');

      // Verify zero tasks were auto-dispatched
      assert.equal(repo.getTasks().tasks.length, 0);
    } finally {
      repo.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('prototype reviews HTTP API: serves HTML + sibling assets, blocks traversal/escape, persists review & SSE state', async () => {
  const root = makeTempProject();
  const outside = mkdtempSync(join(tmpdir(), 'tmpa-proto-outside-'));
  try {
    const draftDir = join(root, 'deliveries', 'core-design');
    const assetDir = join(draftDir, 'shots');
    mkdirSync(assetDir, { recursive: true });
    const htmlFile = join(draftDir, 'voice-confirm.html');
    writeFileSync(
      htmlFile,
      '<!doctype html><html><head><title>Voice Confirm</title></head><body><img src="shots/a.png"><section id="s1"><h2>① 区块一</h2></section></body></html>',
      'utf8',
    );
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    writeFileSync(join(assetDir, 'a.png'), pngBytes);

    // Create an out-of-root secret and a symlink pointing outside draftDir
    const secretFile = join(outside, 'secret.html');
    writeFileSync(secretFile, 'SECRET', 'utf8');
    symlinkSync(secretFile, join(draftDir, 'escape.html'));

    const server = await startTmpaServer(root, { port: 0 });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const tokRes = await fetch(`${base}/api/token`);
      const { token } = (await tokRes.json()) as { token: string };
      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': token };

      // 1. Register via POST /api/prototype-reviews
      const regRes = await fetch(`${base}/api/prototype-reviews`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: 'voice-confirm',
          title: '模型设置·语音识别（本地／云端）确认稿',
          author: 'core-design',
          filePath: htmlFile,
        }),
      });
      assert.equal(regRes.status, 200);
      const regJson = (await regRes.json()) as { ok: boolean; review: { previewUrl: string } };
      assert.equal(regJson.ok, true);

      // 2. Serve HTML + sibling PNG cleanly
      const htmlRes = await fetch(`${base}${regJson.review.previewUrl}`);
      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/);
      assert.match(await htmlRes.text(), /Voice Confirm/);

      const imgRes = await fetch(`${base}/api/prototype-reviews/voice-confirm/view/shots/a.png`);
      assert.equal(imgRes.status, 200);
      assert.equal(imgRes.headers.get('content-type'), 'image/png');

      // 3. Reject path traversal and symlink escaping draftDir
      const esc1 = await fetch(`${base}/api/prototype-reviews/voice-confirm/view/..%2F..%2Fsecret.html`);
      assert.equal(esc1.status, 404);
      const esc2 = await fetch(`${base}/api/prototype-reviews/voice-confirm/view/escape.html`);
      assert.equal(esc2.status, 404);

      // 4. Submit review via HTTP and check /api/state
      const revRes = await fetch(`${base}/api/prototype-reviews/review`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: 'voice-confirm',
          status: 'approved',
          overallNote: '照建议执行',
          blockNotes: [{ blockId: 's1', blockTitle: '① 区块一', decision: 'approve', note: '' }],
        }),
      });
      assert.equal(revRes.status, 200);

      const stateRes = await fetch(`${base}/api/state`);
      const stateJson = (await stateRes.json()) as {
        prototypeReviews: Array<{ id: string; status: string; overallNote: string }>;
        events: Array<{ text: string; kind: string }>;
      };
      assert.equal(stateJson.prototypeReviews.length, 1);
      assert.equal(stateJson.prototypeReviews[0].status, 'approved');
      assert.equal(stateJson.prototypeReviews[0].overallNote, '照建议执行');
      assert.ok(stateJson.events.some((e) => e.kind === 'verify_pass' && e.text.includes('原型确认·已确认·照建议')));
    } finally {
      await server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('prototype reviews MCP tools: tmpa_prototype_register and tmpa_prototype_list', async () => {
  const root = makeTempProject();
  try {
    const htmlFile = join(root, 'confirm.html');
    writeFileSync(htmlFile, '<!doctype html><title>MCP Confirm</title>', 'utf8');
    const handler = new TmpaMcpHandler({ cwd: root });

    const reg = (await handler.callTool('tmpa_prototype_register', {
      root,
      id: 'mcp-1',
      title: 'MCP 登记确认稿',
      author: 'core-design',
      filePath: htmlFile,
    })) as { review: { id: string } };
    assert.equal(reg.review.id, 'mcp-1');

    const listed = (await handler.callTool('tmpa_prototype_list', { root, status: 'pending' })) as {
      items: Array<{ id: string }>;
    };
    assert.equal(listed.items.length, 1);

    const fetched = (await handler.callTool('tmpa_prototype_get', { root, idOrFile: 'confirm.html' })) as {
      review: { id: string; title: string } | null;
    };
    assert.equal(fetched.review?.id, 'mcp-1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('hash deep links: parse and build #/pages/proto/<file> and #/pages/review/<id>', () => {
  assert.deepEqual(parseHashRoute('#/pages/proto/assistant-node5-confirm.html'), {
    tab: 'pages',
    protoFile: 'assistant-node5-confirm.html',
  });
  assert.deepEqual(parseHashRoute('#/pages/proto/sub/%E7%A1%AE%E8%AE%A4%E7%A8%BF.html'), {
    tab: 'pages',
    protoFile: 'sub/确认稿.html',
  });
  assert.deepEqual(parseHashRoute('#/pages/review/asr-confirm'), {
    tab: 'pages',
    reviewId: 'asr-confirm',
  });
  assert.deepEqual(parseHashRoute('#/git'), { tab: 'git' });
  assert.equal(parseHashRoute('#/unknown-tab'), null);
  assert.equal(buildProtoDeepHash('assistant-node5-confirm.html'), '#/pages/proto/assistant-node5-confirm.html');
  assert.equal(buildReviewDeepHash('asr-confirm'), '#/pages/review/asr-confirm');
});

test('upsertPrototypeReview is truly idempotent and preserves updatedAt when metadata is unchanged', async () => {
  const root = makeTempProject();
  try {
    const htmlFile = join(root, 'lasr-confirm.html');
    writeFileSync(htmlFile, '<!doctype html><title>LASR</title>', 'utf8');
    const repo = HubRepository.open(root);
    const first = repo.upsertPrototypeReview({
      id: 'proto:lasr-confirm',
      title: 'LASR Confirm',
      author: 'core-design',
      filePath: htmlFile,
      deliveredAt: 1796800000,
    });
    await new Promise((r) => setTimeout(r, 120));
    const second = repo.upsertPrototypeReview({
      id: 'proto:lasr-confirm',
      title: 'LASR Confirm',
      author: 'core-design',
      filePath: htmlFile,
      deliveredAt: 1796800000,
    });
    assert.equal(second.updatedAt, first.updatedAt);
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
