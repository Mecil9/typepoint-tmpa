import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HubRepository } from '../src/db/repository.js';
import { dispatchNotification } from '../src/notify/sink.js';
import { selectRuntime } from '../src/runtime/adapter.js';
import { agentLaunchArgs, detectInstalledAgents } from '../src/runtime/agents.js';
import { HerdrAdapter } from '../src/runtime/herdr.js';
import { applyTeamProposal, attachMemberPane, continueSession, removeTeamMember } from '../src/runtime/orchestrator.js';
import { inferTmuxPaneStatus, TmuxAdapter } from '../src/runtime/tmux.js';
import type { TeamState } from '../src/types.js';

function makeFakeBinDir(): { dir: string; logFile: string } {
  const dir = mkdtempSync(join(tmpdir(), 'tmpa-rt-'));
  const binDir = join(dir, 'bin');
  const logFile = join(dir, 'calls.log');
  writeFileSync(logFile, '', 'utf8');
  // Create bin dir via recursive mkdir in caller or here:
  return { dir, logFile };
}

describe('runtime adapters & notifications', () => {
  it('validates agent launch args and PATH detection', () => {
    assert.deepEqual(agentLaunchArgs({ kind: 'claude', model: 'opus', permission: 'auto' }), [
      '--model',
      'opus',
      '--permission-mode',
      'auto',
    ]);
    assert.throws(() => agentLaunchArgs({ kind: 'pi', model: null, permission: 'auto' }), /Unsupported/);

    const base = makeFakeBinDir();
    try {
      const fakeClaude = join(base.dir, 'claude');
      writeFileSync(fakeClaude, '#!/bin/sh\necho ok\n', { mode: 0o755 });
      const detected = detectInstalledAgents({ PATH: base.dir });
      assert.equal(detected.find((d) => d.kind === 'claude')?.found, true);
      assert.equal(detected.find((d) => d.kind === 'codex')?.found, false);
    } finally {
      rmSync(base.dir, { recursive: true, force: true });
    }
  });

  it('infers tmux pane status accurately', () => {
    assert.equal(inferTmuxPaneStatus('claude', 'Do you trust this folder?\n[y/N]'), 'blocked');
    assert.equal(inferTmuxPaneStatus('codex', '⠋ Running tests...'), 'working');
    assert.equal(inferTmuxPaneStatus('claude', 'Ready\n> '), 'idle');
  });

  it('drives fake tmux and fake herdr, respects ownership on remove, and delivers webhook notification', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-orch-'));
    try {
      const logFile = join(dir, 'calls.log');
      writeFileSync(logFile, '', 'utf8');

      // Fake tmux executable
      const fakeTmux = join(dir, 'tmux');
      writeFileSync(
        fakeTmux,
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, 'tmux ' + args.join(' ') + '\\n');
const cmd = args[0];
if (cmd === 'split-window' || cmd === 'new-window') {
  process.stdout.write('%42\\n');
} else if (cmd === 'list-panes') {
  process.stdout.write('%1\\tlead\\tclaude\\t/tmp\\n%42\\tfe\\tcodex\\t/tmp\\n%99\\tuser_pane\\tbash\\t/tmp\\n');
} else if (cmd === 'display-message') {
  process.stdout.write('codex\\n');
} else if (cmd === 'capture-pane') {
  process.stdout.write('Ready\\n> \\n');
}
`,
        { mode: 0o755 },
      );

      // Fake herdr executable
      const fakeHerdr = join(dir, 'herdr');
      writeFileSync(
        fakeHerdr,
        `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, 'herdr ' + args.join(' ') + '\\n');
if (args[0] === 'agent' && args[1] === 'list') {
  process.stdout.write(JSON.stringify({ result: { agents: [{ name: 'fe', pane_id: 'p1', agent: 'codex', agent_status: 'idle' }] } }));
} else if (args[0] === 'pane' && args[1] === 'split') {
  process.stdout.write(JSON.stringify({ result: { pane: { pane_id: 'p2' } } }));
} else if (args[0] === 'agent' && args[1] === 'get') {
  process.stdout.write(JSON.stringify({ result: { agent: { agent_status: 'idle' } } }));
} else {
  process.stdout.write(JSON.stringify({ result: {} }));
}
`,
        { mode: 0o755 },
      );
      chmodSync(fakeTmux, 0o755);
      chmodSync(fakeHerdr, 0o755);

      const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, TMUX: '/tmp/tmux-100,1,0', TMUX_PANE: '%1' };
      const selected = selectRuntime('mcp', env);
      assert.equal(selected?.kind, 'tmux');

      const herdr = new HerdrAdapter();
      const herdrPanes = await herdr.listPanes(env);
      assert.equal(herdrPanes[0].paneId, 'p1');

      const repo = HubRepository.init(dir, { name: 'orch-test', runtime: 'tmux' });
      const proposal: TeamState = {
        orchestrator: {
          name: 'lead',
          role: 'Orchestrator',
          kind: 'claude',
          runtime: 'tmux',
          model: null,
          permission: 'default',
          review: false,
          pane: '%1',
          session: null,
          createdBy: 'user',
        },
        agents: [
          {
            name: 'fe',
            role: 'developer',
            kind: 'codex',
            runtime: 'tmux',
            model: 'gpt-5-codex',
            permission: 'default',
            review: false,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
          {
            name: 'rv',
            role: 'reviewer',
            kind: 'deepseek',
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: true,
            pane: null,
            session: null,
            createdBy: 'user',
          },
        ],
      };

      const dry = await applyTeamProposal(repo, proposal, { adapter: new TmuxAdapter(), env, dryRun: true });
      assert.equal(dry.actions.find((a) => a.member === 'fe')?.action, 'create_pane');
      assert.equal(repo.getTeam().orchestrator, null);

      const applied = await applyTeamProposal(repo, proposal, { adapter: new TmuxAdapter(), env, dryRun: false });
      assert.equal(applied.team.orchestrator?.name, 'lead');
      const fe = applied.team.agents.find((a) => a.name === 'fe')!;
      assert.equal(fe.pane, '%42');
      assert.equal(fe.createdBy, 'tmpa');

      const resumed = await continueSession(repo, { adapter: new TmuxAdapter(), env });
      assert.equal(resumed.members.length, 3);

      // Attach a user-owned pane to rv -> removing rv should NOT kill %99
      attachMemberPane(repo, 'rv', '%99');
      const remRv = await removeTeamMember(repo, 'rv', { adapter: new TmuxAdapter(), env });
      assert.equal(remRv.closedPane, null);

      // Removing tmpa-owned fe SHOULD kill %42
      const remFe = await removeTeamMember(repo, 'fe', { adapter: new TmuxAdapter(), env });
      assert.equal(remFe.closedPane, '%42');
      const log = readFileSync(logFile, 'utf8');
      assert.match(log, /tmux kill-pane -t %42/);
      assert.doesNotMatch(log, /tmux kill-pane -t %99/);

      // Webhook notification delivery test
      const received: unknown[] = [];
      const srv = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.writeHead(200);
          res.end('ok');
        });
      });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const addr = srv.address() as { port: number };
      try {
        const report = await dispatchNotification(
          {
            source: 'typepoint-tmpa',
            kind: 'verify',
            project: 'orch-test',
            taskId: 1,
            verifyId: 1,
            title: 'Verify Task #1',
            summary: 'Ready for review',
            urgency: 'high',
            replyEndpoint: 'http://127.0.0.1:8770/api/verify',
            ts: 1000,
          },
          { runtime: true, desktop: false, webhookUrl: `http://127.0.0.1:${addr.port}/hook` },
          { adapter: new TmuxAdapter(), env },
        );
        assert.ok(report.delivered.includes('webhook'));
        assert.equal(received.length, 1);
      } finally {
        srv.close();
      }
      repo.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
