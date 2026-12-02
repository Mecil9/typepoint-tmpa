import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MCP_TOOLS, TmpaMcpHandler } from '../src/mcp/server.js';

describe('TmpaMcpHandler (JSON-RPC 2.0)', () => {
  it('handles initialize, tools/list, and end-to-end tool workflow via MCP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-mcp-'));
    try {
      const handler = new TmpaMcpHandler({ cwd: dir, env: { PATH: '' } });

      const initResp = await handler.handleRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {},
      });
      assert.ok(initResp && 'result' in initResp);

      const listResp = (await handler.handleRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      })) as { result: { tools: typeof MCP_TOOLS } };
      assert.equal(listResp.result.tools.length, MCP_TOOLS.length);

      // Notification returns null
      const notif = await handler.handleRequest({ jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.equal(notif, null);

      const call = async (name: string, args: Record<string, unknown>) => {
        const resp = (await handler.handleRequest({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name, arguments: args },
        })) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        assert.notEqual(resp.result.isError, true, resp.result.content[0].text);
        return JSON.parse(resp.result.content[0].text);
      };

      const inited = await call('tmpa_init', { root: dir, name: 'mcp-proj', verifyMode: 'human' });
      assert.equal(inited.ok, true);

      await call('tmpa_plan_set', {
        root: dir,
        goal: 'Test MCP',
        milestones: [{ id: 'm1', title: 'M1' }],
        items: [{ id: 'f1', title: 'Feature 1', priority: 'P0', milestone: 'm1' }],
      });

      await call('tmpa_team_apply', {
        root: dir,
        proposal: {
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
              role: 'developer',
              kind: 'codex',
              runtime: 'mcp',
              model: null,
              permission: 'default',
              review: false,
              pane: null,
              session: null,
              createdBy: 'user',
            },
          ],
        },
      });

      const task = await call('tmpa_task_add', { root: dir, title: 'Build MCP view', planItemId: 'f1', milestoneId: 'm1', priority: 'P0' });
      assert.equal(task.id, 1);

      const dispatchRes = await call('tmpa_dispatch', { root: dir, taskId: 1, to: 'fe', message: 'Implement view' });
      assert.ok(Array.isArray(dispatchRes.workflowGateWarnings) && dispatchRes.workflowGateWarnings.some((w: string) => w.startsWith('prd_ready:')));
      await call('tmpa_event', { root: dir, kind: 'start', who: 'fe', task: 1, text: 'started' });
      await call('tmpa_event', { root: dir, kind: 'deliver', who: 'fe', task: 1, text: 'delivered', inputTokens: 800, outputTokens: 200 });
      await call('tmpa_event', { root: dir, kind: 'accept', who: 'lead', task: 1, text: 'accepted' });

      const ask = await call('tmpa_ask_human', { root: dir, title: 'Ship v0.1?', summary: 'Ready to tag', urgency: 'high' });
      assert.equal(ask.item.status, 'pending');

      const status = await call('tmpa_status', { root: dir });
      assert.equal(status.pendingVerify.length, 2);
      assert.equal(status.tokenUsage.total.input, 800);
      assert.equal(status.tokenUsage.total.output, 200);
      assert.equal(status.tokenUsage.byAgent[0].name, 'fe');

      await call('tmpa_verify_submit', { root: dir, id: status.pendingVerify[0].id, decision: 'pass', note: 'LGTM' });
      await call('tmpa_chat', { root: dir, action: 'send', who: 'user', to: 'lead', text: 'Great job' });
      const chat = await call('tmpa_chat', { root: dir, action: 'list' });
      assert.equal(chat.messages.length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
