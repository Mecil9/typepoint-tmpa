import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { runCli } from '../src/cli.js';
import { HubRepository, RepositoryError } from '../src/db/repository.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-iss-kb-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Bug/Issue lifecycle -> 3-part resolution -> automatic Knowledge Base promotion', () => {
  it('enforces rootCause + resolution + effect on resolveIssue, writes docs/kb/<id>.md, and links KB doc', () => {
    const dir = makeTempDir();
    const repo = HubRepository.init(dir, { name: 'iss-kb-repo', lang: 'zh', runtime: 'mcp' });
    try {
      repo.upsertTeam({
        orchestrator: {
          name: 'lead',
          role: 'Orchestrator',
          kind: 'gemini',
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
            name: 'fw-bsp',
            role: 'Firmware BSP',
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
      const task = repo.addTask('Bring up ESP32 PSRAM');

      const iss = repo.upsertIssue({
        title: 'PSRAM 初始化在 ESP32-S3R2 上失败 (SPI Mode mismatch)',
        severity: 'blocker',
        group: 'Firmware BSP',
        owner: 'fw-bsp',
        milestone: 'm1',
        taskId: task.id,
        foundAt: 'firmware/main/app_main.c:42',
        refs: ['firmware/sdkconfig.defaults'],
      });
      assert.equal(iss.id, 'ISS-001');
      assert.equal(iss.closed, false);

      // Missing effect/resolution/rootCause must fail deterministically
      assert.throws(
        () =>
          repo.resolveIssue({
            id: iss.id,
            rootCause: 'Octal PSRAM config used on Quad chip',
            resolution: 'Switch to CONFIG_SPIRAM_MODE_QUAD=y',
            effect: '   ',
          }),
        (err: unknown) => err instanceof RepositoryError && err.code === 'invalid_issue_resolution',
      );

      // Complete 3-part resolution promotes to docs/kb/ISS-001.md + kb_docs + event log
      const resolved = repo.resolveIssue({
        id: iss.id,
        rootCause: 'ESP32-S3R2 内置 2MB Quad PSRAM，默认 Octal 配置导致初始化报 0x102',
        resolution: '将 sdkconfig 改为 CONFIG_SPIRAM_MODE_QUAD=y',
        effect: '实机烧录串口日志显示 PSRAM 2048KB 自检通过，OV2640 连续抓拍 20 张零重启',
        refs: ['firmware/main/camera.c'],
        tags: ['esp32-s3', 'psram'],
      });

      assert.equal(resolved.issue.closed, true);
      assert.equal(resolved.issue.status, 'closed');
      assert.equal(resolved.issue.kbDocId, 'KB-ISS-001');
      assert.match(resolved.issue.effect ?? '', /PSRAM 2048KB/);
      assert.equal(resolved.kbFile, 'docs/kb/ISS-001.md');
      assert.ok(existsSync(join(dir, 'docs', 'kb', 'ISS-001.md')));

      const md = readFileSync(join(dir, 'docs', 'kb', 'ISS-001.md'), 'utf8');
      assert.match(md, /根本原因/);
      assert.match(md, /解决方案/);
      assert.match(md, /验证效果/);
      assert.match(md, /2048KB/);

      const kbList = repo.listKbDocs();
      assert.equal(kbList.length, 1);
      assert.equal(kbList[0].id, 'KB-ISS-001');
      assert.equal(kbList[0].kind, 'analysis');
      assert.ok(kbList[0].tags.includes('bug-postmortem'));
      assert.ok(kbList[0].tags.includes('esp32-s3'));
      assert.ok(kbList[0].refs.includes('firmware/main/camera.c'));

      const events = repo.readEvents(0, 20).items;
      assert.ok(events.some((e) => e.text.includes('[issue:resolved] ISS-001') && e.task === task.id));
    } finally {
      repo.close();
    }
  });

  it('supports tmpa_issue_upsert, tmpa_issue_resolve, tmpa_kb_list via MCP and CLI issue/kb commands', async () => {
    const dir = makeTempDir('tmpa-iss-mcp-cli-');
    HubRepository.init(dir, { name: 'iss-mcp-cli', lang: 'zh', runtime: 'mcp' }).close();

    const mcp = new TmpaMcpHandler({ cwd: dir, env: { PATH: '' } });
    const added = (await mcp.callTool('tmpa_issue_upsert', {
      root: dir,
      title: 'RGB LED GPIO38 红绿反色',
      severity: 'high',
      group: 'Hardware',
      foundAt: 'firmware/components/board_bsp/led.c',
    })) as { issue: { id: string } };
    assert.equal(added.issue.id, 'ISS-001');

    const resolvedMcp = (await mcp.callTool('tmpa_issue_resolve', {
      root: dir,
      id: 'ISS-001',
      rootCause: 'WS2812 写入顺序误用 GRB 字节序',
      resolution: '改为 RGB 字节序输出',
      effect: '硬件实测待机常亮绿色、预警常亮红色，颜色 100% 匹配文档',
      tags: ['gpio38', 'ws2812'],
    })) as { issue: { kbDocId: string; closed: boolean }; kbDoc: { id: string } };
    assert.equal(resolvedMcp.issue.closed, true);
    assert.equal(resolvedMcp.issue.kbDocId, 'KB-ISS-001');
    assert.equal(resolvedMcp.kbDoc.id, 'KB-ISS-001');

    const kbSearch = (await mcp.callTool('tmpa_kb_list', {
      root: dir,
      query: 'WS2812',
    })) as { docs: Array<{ id: string }> };
    assert.equal(kbSearch.docs.length, 1);
    assert.equal(kbSearch.docs[0].id, 'KB-ISS-001');

    // CLI add + resolve ISS-002 + kb list
    assert.equal(
      await runCli(['issue', 'add', 'SSE reconnect drops cold snapshot', '--severity', 'medium', '--group', 'Server'], { cwd: dir }),
      0,
    );
    assert.equal(
      await runCli(
        [
          'issue',
          'resolve',
          'ISS-002',
          '--root-cause',
          'Reconnect omitted initial state frame',
          '--resolution',
          'Emit full buildFullPayload on reconnect',
          '--effect',
          '100% state recovery verified by server-sse.test.ts',
        ],
        { cwd: dir },
      ),
      0,
    );

    const openList = (await mcp.callTool('tmpa_issue_list', { root: dir, closed: false })) as { items: unknown[] };
    const closedList = (await mcp.callTool('tmpa_issue_list', { root: dir, closed: true })) as { items: Array<{ id: string; kbDocId: string }> };
    assert.equal(openList.items.length, 0);
    assert.equal(closedList.items.length, 2);
    assert.equal(closedList.items[1].id, 'ISS-002');
    assert.equal(closedList.items[1].kbDocId, 'KB-ISS-002');
  });
});
