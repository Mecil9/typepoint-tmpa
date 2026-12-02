import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { detectGrillIntent } from '../src/core/grill.js';
import { HubRepository } from '../src/db/repository.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';
import { startTmpaServer } from '../src/server/http.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-inbox-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WP-5 bidirectional Web control loop (orchestratorInbox + grill-me)', () => {
  it('detects new requirement and requirement change intents with escape hatch', () => {
    const newZh = detectGrillIntent('新需求：我想做一个离线语音同步模块', { hasExistingPlan: false, lang: 'zh' });
    assert.ok(newZh);
    assert.equal(newZh.mode, 'new_requirement');
    assert.ok(newZh.options.length >= 2);

    const changeEn = detectGrillIntent('We need to change scope for authentication tokens', {
      hasExistingPlan: true,
      lang: 'en',
    });
    assert.ok(changeEn);
    assert.equal(changeEn.mode, 'requirement_change');

    const skipped = detectGrillIntent('新需求：加一个按钮 --skip-grill', { hasExistingPlan: false, lang: 'zh' });
    assert.equal(skipped, null);

    const normalChat = detectGrillIntent('Check build logs for task #2', { hasExistingPlan: true, lang: 'en' });
    assert.equal(normalChat, null);
  });

  it('persists POST /api/chat into orchestratorInbox, streams SSE inbox, and handles MCP pull/reply', async () => {
    const dir = makeTempDir();
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    const repo = HubRepository.init(dir, { name: 'inbox-flow', lang: 'zh', verifyMode: 'human' });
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
      let sseBuf = '';
      while (!sseBuf.includes('event: state')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }

      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };
      const chatRes = await fetch(`${srv.url}/api/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          who: 'user',
          to: 'lead',
          source: 'chat',
          text: '新需求：我要实现一个项目同步导出模块',
        }),
      });
      assert.equal(chatRes.status, 200);
      const chatJson = (await chatRes.json()) as {
        ok: boolean;
        inboxItem: { id: number; status: string; grillCard: { mode: string } | null };
      };
      assert.equal(chatJson.ok, true);
      assert.equal(chatJson.inboxItem.status, 'pending');
      assert.equal(chatJson.inboxItem.grillCard?.mode, 'new_requirement');

      while (!sseBuf.includes('event: inbox')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }
      assert.match(sseBuf, /event: inbox/);

      // Host orchestrator pulls pending inbox via MCP with claim=true -> processing
      const mcp = new TmpaMcpHandler({ cwd: dir, env: { PATH: '' } });
      const pulled = (await mcp.callTool('tmpa_inbox_pull', {
        root: dir,
        claim: true,
        claimBy: 'lead',
      })) as { items: Array<{ id: number; status: string }> };
      assert.equal(pulled.items.length, 1);
      assert.equal(pulled.items[0].id, chatJson.inboxItem.id);
      assert.equal(pulled.items[0].status, 'processing');

      // Orchestrator replies via MCP with follow-up grillCard
      const replied = (await mcp.callTool('tmpa_inbox_reply', {
        root: dir,
        id: chatJson.inboxItem.id,
        replyText: '收到需求，我们先对齐目标输出格式？',
        repliedBy: 'lead',
        grillCard: {
          mode: 'new_requirement',
          question: '导出模块默认优先输出哪类格式？',
          options: ['Markdown + JSON 双格式 (推荐)', '仅 JSON'],
          recommended: 'Markdown + JSON 双格式 (推荐)',
        },
      })) as { item: { status: string; replyText: string }; chatMessage: { who: string; text: string } };
      assert.equal(replied.item.status, 'replied');
      assert.equal(replied.chatMessage.who, 'lead');

      const listInboxRes = await fetch(`${srv.url}/api/inbox`);
      const listInboxJson = (await listInboxRes.json()) as { items: Array<{ id: number; status: string; replyText: string }> };
      assert.equal(listInboxJson.items.length, 1);
      assert.equal(listInboxJson.items[0].status, 'replied');

      const listChatRes = await fetch(`${srv.url}/api/chat`);
      const listChatJson = (await listChatRes.json()) as { messages: Array<{ who: string; text: string }> };
      assert.equal(listChatJson.messages.length, 2);
      assert.equal(listChatJson.messages[1].who, 'lead');

      abort.abort();
    } finally {
      await srv.close();
    }
  });

  it('enqueues verify_reject into orchestratorInbox and enforces token auth on POST /api/inbox/reply', async () => {
    const dir = makeTempDir();
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    const repo = HubRepository.init(dir, { name: 'verify-inbox', verifyMode: 'human' });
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
          name: 'fe',
          role: 'Developer',
          kind: 'codex',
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
    const t = repo.addTask('Reviewable UI');
    repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: t.id, text: 'Go' });
    repo.recordEvent({ who: 'fe', kind: 'start', task: t.id, text: 'Start' });
    repo.recordEvent({ who: 'fe', kind: 'deliver', task: t.id, text: 'Done' });
    const acc = repo.recordEvent({ who: 'lead', kind: 'accept', task: t.id, text: 'Accept' });
    const verifyId = acc.verifyItem!.id;
    repo.close();

    const srv = await startTmpaServer(dir, {
      port: 0,
      webDir,
      watchdogIntervalMs: 0,
      deputyIntervalMs: 0,
    });

    try {
      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };
      const rejRes = await fetch(`${srv.url}/api/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: verifyId, decision: 'reject', note: 'Missing edge case handling' }),
      });
      assert.equal(rejRes.status, 200);

      const inboxRes = await fetch(`${srv.url}/api/inbox?status=pending`);
      const inboxJson = (await inboxRes.json()) as {
        items: Array<{ id: number; source: string; text: string; contextRef: string | null }>;
      };
      assert.equal(inboxJson.items.length, 1);
      assert.equal(inboxJson.items[0].source, 'verify_reject');
      assert.equal(inboxJson.items[0].contextRef, `verify:${verifyId}`);
      assert.match(inboxJson.items[0].text, /Missing edge case handling/);

      // Missing/bad token rejected on POST /api/inbox/reply
      const unauth = await fetch(`${srv.url}/api/inbox/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-TMPA-Token': 'bad-token' },
        body: JSON.stringify({ id: inboxJson.items[0].id, replyText: 'Fixed' }),
      });
      assert.equal(unauth.status, 403);

      const okReply = await fetch(`${srv.url}/api/inbox/reply`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: inboxJson.items[0].id, replyText: '已收到打回原因并重新派单' }),
      });
      assert.equal(okReply.status, 200);
    } finally {
      await srv.close();
    }
  });

  it('auto-replies to POST /api/chat (autoReply=true) via local headless CLI when MCP orchestrator has no pane', async () => {
    const dir = makeTempDir('tmpa-inbox-auto-');
    const webDir = join(dir, 'web');
    const binDir = join(dir, 'bin');
    mkdirSync(webDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    const fakeClaude = join(binDir, 'claude');
    writeFileSync(
      fakeClaude,
      `#!/usr/bin/env node
const prompt = process.argv.at(-3) || process.argv.at(-1) || '';
process.stdout.write('已收到中控消息并执行检查，当前流水线正常：' + (prompt.includes('Inbox #') ? 'OK' : 'MISSING') + '\\n');
process.exit(0);
`,
      { mode: 0o755 },
    );
    chmodSync(fakeClaude, 0o755);

    const repo = HubRepository.init(dir, { name: 'auto-inbox', lang: 'zh', runtime: 'headless', verifyMode: 'human' });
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
      agents: [],
    });
    repo.close();

    const fakeEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
    };

    const srv = await startTmpaServer(dir, {
      port: 0,
      webDir,
      env: fakeEnv,
      watchdogIntervalMs: 0,
      deputyIntervalMs: 0,
    });

    try {
      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };
      const chatRes = await fetch(`${srv.url}/api/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          who: 'user',
          to: 'lead',
          source: 'chat',
          text: '请检查当前任务状态',
          autoReply: true,
        }),
      });
      assert.equal(chatRes.status, 200);
      const chatJson = (await chatRes.json()) as {
        ok: boolean;
        autoReplyStatus?: string;
        inboxItem?: { id: number };
      };
      assert.equal(chatJson.ok, true);
      assert.equal(chatJson.autoReplyStatus, 'started');

      // Poll until headless auto-responder completes and updates inbox & chat
      let repliedItem: { status: string; replyText: string | null } | undefined;
      for (let i = 0; i < 60; i += 1) {
        const res = await fetch(`${srv.url}/api/inbox`);
        const json = (await res.json()) as { items: Array<{ id: number; status: string; replyText: string | null }> };
        repliedItem = json.items.find((x) => x.id === chatJson.inboxItem?.id);
        if (repliedItem?.status === 'replied') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(repliedItem?.status, 'replied');
      assert.match(repliedItem?.replyText ?? '', /已收到中控消息并执行检查/);

      const chatsRes = await fetch(`${srv.url}/api/chat`);
      const chatsJson = (await chatsRes.json()) as { messages: Array<{ who: string; text: string }> };
      assert.equal(chatsJson.messages.length, 2);
      assert.equal(chatsJson.messages[1].who, 'lead');
      assert.match(chatsJson.messages[1].text, /已收到中控消息并执行检查/);
    } finally {
      await srv.close();
    }
  });
});
