import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { runCli } from '../src/cli.js';
import { formatDoctorReport, runDoctor } from '../src/core/doctor.js';
import { HubRepository } from '../src/db/repository.js';
import { RuntimeError, selectRuntime } from '../src/runtime/adapter.js';
import {
  mapOrcaAgentState,
  OrcaAdapter,
  parsePendingSlot,
  formatPendingSlot,
} from '../src/runtime/orca.js';
import { applyTeamProposal, continueSession, removeTeamMember } from '../src/runtime/orchestrator.js';
import type { Agent, TeamState } from '../src/types.js';

/*
 * A stateful stand-in for the `orca` CLI. It speaks the same --json envelopes as Orca 1.4
 * ({ ok, result } on success, { ok: false, error } + exit 1 on failure) and records every argv.
 * The function body is serialised into a standalone CommonJS script, so it must stay self-contained.
 */
function fakeOrcaMain(stateFile: string, logFile: string): void {
  const fs = require('node:fs');
  const argv: string[] = process.argv.slice(2);
  fs.appendFileSync(logFile, JSON.stringify(argv) + '\n');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  const ok = (result: unknown) => {
    process.stdout.write(JSON.stringify({ id: 'fake', ok: true, result }));
    process.exit(0);
  };
  const fail = (code: string, message?: string) => {
    process.stdout.write(
      JSON.stringify({ id: 'fake', ok: false, error: { code, message: message ?? code, data: { nextSteps: [`fake ${code}`] } } }),
    );
    process.exit(1);
  };
  if (process.env.FAKE_ORCA_GARBAGE === '1') {
    process.stdout.write('not json at all');
    process.exit(0);
  }
  const flag = (name: string): string | null => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const has = (name: string) => argv.includes(`--${name}`);
  const cmd = `${argv[0]} ${argv[1]}`;
  const wtFromSelector = (sel: string | null): string | null => (sel && sel.startsWith('id:') ? sel.slice(3) : null);

  switch (cmd) {
    case 'worktree show': {
      const sel = flag('worktree') ?? '';
      const path = sel.startsWith('path:') ? sel.slice(5) : null;
      const id = path ? state.workspaces[path] : null;
      if (!id) return fail('selector_not_found');
      return ok({ worktree: { id, path } });
    }
    case 'repo add': {
      const path = flag('path');
      state.repoSeq = (state.repoSeq ?? 0) + 1;
      const repoId = `repo-${state.repoSeq}`;
      state.workspaces[path as string] = flag('kind') === 'folder' ? `folder:${repoId}` : `${repoId}::${path}`;
      save();
      return ok({ repo: { id: repoId, path, kind: flag('kind') } });
    }
    case 'agent installed':
      return ok({ agents: state.installed.map((id: string) => ({ id, name: id, default: false })) });
    case 'agent launch': {
      const agent = flag('agent') as string;
      const worktreeId = wtFromSelector(flag('worktree'));
      if (!worktreeId) return fail('selector_not_found');
      state.seq = (state.seq ?? 0) + 1;
      const n = state.seq;
      const handle = `term_${n}`;
      const path = worktreeId.includes('::') ? worktreeId.split('::')[1] : '/folder';
      state.terminals.push({
        handle,
        tabId: `tab-${n}`,
        leafId: `leaf-${n}`,
        worktreeId,
        worktreePath: path,
        title: agent,
        connected: true,
        agentIdentity: agent,
      });
      state.agents.push({
        orcaSessionId: null,
        kind: 'terminal',
        agent,
        state: (state.launchStateByAgent ?? {})[agent] ?? 'done',
        worktreeId,
        paneKey: `tab-${n}:leaf-${n}`,
      });
      save();
      const result: Record<string, unknown> = {
        outcome: { kind: 'terminal', handle, paneKey: `tab-${n}:leaf-${n}` },
        worktreeId,
        receipt: { mode: 'terminal', reason: 'requested' },
        operationId: `op-${n}`,
      };
      if (has('prompt')) {
        const outcomes = state.promptOutcomeByAgent ?? {};
        const outcome = agent in outcomes ? outcomes[agent] : 'journaled';
        if (outcome) result.prompt = { outcome };
      }
      return ok(result);
    }
    case 'terminal show': {
      const t = state.terminals.find((x: { handle: string }) => x.handle === flag('terminal'));
      if (!t) return fail('terminal_not_found', 'terminal_not_found');
      return ok({ terminal: t });
    }
    case 'terminal list':
      return ok({ terminals: state.terminals, totalCount: state.terminals.length, truncated: false });
    case 'agent list': {
      const wt = wtFromSelector(flag('worktree'));
      return ok({ agents: state.agents.filter((a: { worktreeId?: string }) => !wt || a.worktreeId === wt), truncated: false });
    }
    case 'agent show': {
      const id = String(argv[2]).replace('orca_session_id:', '');
      const a = state.agents.find((x: { orcaSessionId: string | null }) => x.orcaSessionId === id);
      if (!a) return fail('agent_not_found');
      return ok({ agent: a });
    }
    case 'orchestration send': {
      const to = flag('to');
      if (!state.terminals.some((x: { handle: string }) => x.handle === to)) return fail('recipient_not_found');
      return ok({ messageId: `msg_${argv.length}`, warnings: [] });
    }
    case 'agent send':
      return ok({ requestId: 'req-1', accepted: true });
    case 'terminal rename': {
      const t = state.terminals.find((x: { handle: string }) => x.handle === flag('terminal'));
      if (!t) return fail('terminal_not_found');
      t.title = flag('title');
      save();
      return ok({ rename: { handle: t.handle, title: t.title } });
    }
    case 'chat rename':
      return ok({ renamed: true });
    case 'terminal close': {
      const h = flag('terminal');
      const t = state.terminals.find((x: { handle: string }) => x.handle === h);
      if (!t) return fail('terminal_not_found');
      state.terminals = state.terminals.filter((x: { handle: string }) => x.handle !== h);
      state.agents = state.agents.filter((a: { paneKey?: string }) => a.paneKey !== `${t.tabId}:${t.leafId}`);
      save();
      return ok({ close: { handle: h, ptyKilled: true } });
    }
    case 'worktree set':
      state.comments.push({ worktree: flag('worktree'), comment: flag('comment'), unread: has('unread') });
      save();
      return ok({ worktree: { id: wtFromSelector(flag('worktree')) } });
    default:
      return fail('unknown_command', `fake orca does not implement: ${cmd}`);
  }
}

interface FakeOrca {
  root: string;
  bin: string;
  stateFile: string;
  logFile: string;
  env: NodeJS.ProcessEnv;
  calls(): string[][];
  state(): Record<string, any>;
  patch(mutator: (s: Record<string, any>) => void): void;
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeFakeOrca(initial: Record<string, unknown> = {}): FakeOrca {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tmpa-orca-')));
  tempDirs.push(root);
  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const stateFile = join(root, 'orca-state.json');
  const logFile = join(root, 'orca-calls.jsonl');
  writeFileSync(
    stateFile,
    JSON.stringify({
      workspaces: {},
      installed: ['claude', 'codex', 'pi', 'opencode'],
      terminals: [],
      agents: [],
      comments: [],
      ...initial,
    }),
  );
  writeFileSync(logFile, '');
  const bin = join(binDir, 'orca');
  writeFileSync(
    bin,
    `#!/usr/bin/env node\n(${fakeOrcaMain.toString()})(${JSON.stringify(stateFile)}, ${JSON.stringify(logFile)});\n`,
    { mode: 0o755 },
  );
  const env: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: root,
    TMPA_ORCA_BIN: bin,
  };
  return {
    root,
    bin,
    stateFile,
    logFile,
    env,
    calls: () =>
      readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string[]),
    state: () => JSON.parse(readFileSync(stateFile, 'utf8')),
    patch: (mutator) => {
      const s = JSON.parse(readFileSync(stateFile, 'utf8'));
      mutator(s);
      writeFileSync(stateFile, JSON.stringify(s));
    },
  };
}

function makeGitRepo(parent: string, name = 'proj'): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git(['init', '-q']);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init']);
  return realpathSync(dir);
}

function member(name: string, kind: Agent['kind'], overrides: Partial<Agent> = {}): Agent {
  return {
    name,
    role: 'Developer',
    kind,
    runtime: 'orca',
    model: null,
    permission: 'default',
    review: false,
    pane: null,
    session: null,
    createdBy: 'tmpa',
    ...overrides,
  };
}

const lead: Agent = {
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
};

describe('Orca runtime adapter (orca CLI --json)', () => {
  it('detects the orca CLI and the Orca session from the environment', () => {
    const fake = makeFakeOrca();
    const adapter = new OrcaAdapter();
    assert.equal(adapter.isAvailable(fake.env), true);
    assert.equal(adapter.isAvailable({ PATH: '/usr/bin:/bin' }), false);
    assert.equal(adapter.isAvailable({ PATH: '/usr/bin:/bin', TMPA_ORCA_BIN: join(fake.root, 'missing-orca') }), false);
    assert.equal(adapter.isAvailable({ PATH: '/usr/bin:/bin', ORCA_CLI_COMMAND: fake.bin }), true);

    assert.equal(adapter.inSession({}), false);
    assert.equal(adapter.inSession({ ORCA_TERMINAL_HANDLE: 'term_me' }), true);
    assert.equal(adapter.currentPane({ ORCA_TERMINAL_HANDLE: 'term_me' }), 'term_me');
    assert.equal(adapter.currentPane({ ORCA_AGENT_SESSION_ID: 'abc' }), 'orca_session_id:abc');
    assert.equal(adapter.currentPane({}), null);

    assert.ok(selectRuntime('orca', fake.env) instanceof OrcaAdapter);
    assert.equal(selectRuntime('orca', { PATH: '/usr/bin:/bin' }), null);

    assert.equal(mapOrcaAgentState('working'), 'working');
    assert.equal(mapOrcaAgentState('waiting'), 'blocked');
    assert.equal(mapOrcaAgentState('blocked'), 'blocked');
    assert.equal(mapOrcaAgentState('done'), 'idle');
    assert.equal(mapOrcaAgentState(undefined), 'unknown');
    const slot = formatPendingSlot('repo-1::/a/b');
    assert.equal(parsePendingSlot(slot), 'repo-1::/a/b');
    assert.equal(parsePendingSlot('term_1'), null);
  });

  it('registers the workspace, launches a terminal agent, and maps every pane operation onto orca commands', async () => {
    const fake = makeFakeOrca({
      agents: [{ orcaSessionId: 'chat-9', kind: 'chat', agent: 'claude', state: 'working', title: 'Lead chat' }],
    });
    const proj = makeGitRepo(fake.root);
    const env = fake.env;
    const adapter = new OrcaAdapter();

    // splitPane: unknown path -> `repo add --kind git` -> pending slot bound to the new workspace
    const slot = await adapter.splitPane('', 'right', join(proj), env);
    assert.equal(parsePendingSlot(slot), `repo-1::${proj}`);
    const slot2 = await adapter.splitPane('', 'down', proj, env);
    assert.notEqual(slot2, slot);
    const repoAdds = fake.calls().filter((c) => c[0] === 'repo' && c[1] === 'add');
    assert.equal(repoAdds.length, 1, 'workspace is resolved once and cached');
    assert.deepEqual(repoAdds[0].slice(0, 6), ['repo', 'add', '--path', proj, '--kind', 'git']);
    assert.ok(fake.calls().every((c) => c.at(-1) === '--json'), 'every orca call requests --json');

    // Pending slots cannot be messaged/renamed yet, and closing them is a no-op.
    await assert.rejects(() => adapter.sendPrompt(slot2, 'hi', env), (e: unknown) => e instanceof RuntimeError && e.code === 'agent_not_started');
    await assert.rejects(() => adapter.renamePane(slot2, 'x', env), (e: unknown) => e instanceof RuntimeError && e.code === 'agent_not_started');
    assert.equal(await adapter.getStatus(slot2, env), 'unknown');
    const before = fake.calls().length;
    await adapter.closePane(slot2, env);
    assert.equal(fake.calls().length, before);

    // startAgent -> agent launch (terminal surface, model + launch prompt), unsupported flags reported
    const launched = await adapter.startAgent('fe', 'codex', slot, ['--model', 'gpt-x', '--approve-for-me'], env, {
      initialPrompt: 'You are fe.',
    });
    assert.equal(launched.paneId, 'term_1');
    assert.equal(launched.promptDelivered, true);
    assert.ok(launched.warnings?.some((w) => w.includes('--approve-for-me')));
    const launch = fake.calls().find((c) => c[0] === 'agent' && c[1] === 'launch')!;
    assert.deepEqual(launch, [
      'agent', 'launch', '--agent', 'codex', '--worktree', `id:repo-1::${proj}`, '--surface', 'terminal',
      '--model', 'gpt-x', '--prompt', 'You are fe.', '--json',
    ]);

    // Agents Orca cannot launch fail loudly; existing panes cannot host a new launch.
    await assert.rejects(
      () => adapter.startAgent('ds', 'deepseek', slot2, [], env),
      (e: unknown) => e instanceof RuntimeError && e.code === 'agent_not_installed' && /dsh/.test(e.message),
    );
    await assert.rejects(() => adapter.startAgent('x', 'codex', 'term_1', [], env), (e: unknown) => e instanceof RuntimeError && e.code === 'unsupported');

    // getStatus joins terminal show with the agent row (paneKey)
    assert.equal(await adapter.getStatus('term_1', env), 'idle');
    fake.patch((s) => (s.agents.find((a: any) => a.paneKey === 'tab-1:leaf-1').state = 'working'));
    assert.equal(await adapter.getStatus('term_1', env), 'working');
    fake.patch((s) => (s.agents.find((a: any) => a.paneKey === 'tab-1:leaf-1').state = 'waiting'));
    assert.equal(await adapter.getStatus('term_1', env), 'blocked');
    fake.patch((s) => {
      s.agents.find((a: any) => a.paneKey === 'tab-1:leaf-1').state = 'done';
      s.terminals[0].agentWait = { source: 'prompt-text', reason: 'agent-startup-menu-prompt' };
    });
    assert.equal(await adapter.getStatus('term_1', env), 'blocked');
    fake.patch((s) => delete s.terminals[0].agentWait);
    assert.equal(await adapter.getStatus('orca_session_id:chat-9', env), 'working');

    // sendPrompt: terminals get Orca mail, chats get `agent send`
    await adapter.sendPrompt('term_1', 'Task #3: build it\nmore detail', env);
    const send = fake.calls().find((c) => c[0] === 'orchestration' && c[1] === 'send')!;
    assert.deepEqual(send, [
      'orchestration', 'send', '--to', 'term_1', '--type', 'dispatch', '--subject', 'tmpa: Task #3: build it',
      '--body', 'Task #3: build it\nmore detail', '--json',
    ]);
    await adapter.sendPrompt('orca_session_id:chat-9', 'hello chat', env);
    assert.deepEqual(fake.calls().find((c) => c[0] === 'agent' && c[1] === 'send'), [
      'agent', 'send', 'orca_session_id:chat-9', 'hello chat', '--json',
    ]);

    // listPanes: terminals plus chat sessions
    const panes = await adapter.listPanes(env);
    assert.deepEqual(
      panes.map((p) => [p.paneId, p.status, p.agent]),
      [
        ['term_1', 'idle', 'codex'],
        ['orca_session_id:chat-9', 'working', 'claude'],
      ],
    );
    assert.equal(panes[0].cwd, proj);

    // rename / notify / close
    await adapter.renamePane('term_1', 'fe · codex', env);
    assert.equal(fake.state().terminals[0].title, 'fe · codex');
    await adapter.renamePane('orca_session_id:chat-9', 'Lead', env);
    assert.deepEqual(fake.calls().find((c) => c[0] === 'chat'), ['chat', 'rename', '--session', 'chat-9', '--name', 'Lead', '--json']);
    await adapter.notify('TYPEPOINT-TMPA', 'Task #3 needs\nreview', env);
    assert.deepEqual(fake.state().comments, [
      { worktree: `id:repo-1::${proj}`, comment: 'TYPEPOINT-TMPA: Task #3 needs review', unread: true },
    ]);
    await assert.rejects(() => adapter.closePane('orca_session_id:chat-9', env), (e: unknown) => e instanceof RuntimeError && e.code === 'unsupported');
    await adapter.closePane('term_1', env);
    assert.equal(fake.state().terminals.length, 0);
    await assert.rejects(() => adapter.getStatus('term_1', env), (e: unknown) => e instanceof RuntimeError && e.code === 'terminal_not_found');
  });

  it('surfaces CLI failures honestly (missing binary, invalid JSON, error envelopes)', async () => {
    const fake = makeFakeOrca();
    const adapter = new OrcaAdapter();
    await assert.rejects(
      () => adapter.listPanes({ PATH: '/usr/bin:/bin' }),
      (e: unknown) => e instanceof RuntimeError && e.code === 'not_found',
    );
    await assert.rejects(
      () => adapter.listPanes({ ...fake.env, FAKE_ORCA_GARBAGE: '1' }),
      (e: unknown) => e instanceof RuntimeError && e.code === 'invalid_json',
    );
    await assert.rejects(
      () => adapter.sendPrompt('term_404', 'x', fake.env),
      (e: unknown) => e instanceof RuntimeError && e.code === 'recipient_not_found' && /fake recipient_not_found/.test(e.message),
    );
    // notify without any registered workspace must not pretend to succeed
    await assert.rejects(
      () => new OrcaAdapter().notify('t', 'b', fake.env),
      (e: unknown) => e instanceof RuntimeError && e.code === 'workspace_not_found',
    );
  });

  it('applies a team, dispatches via CLI, continues, and removes only tmpa-owned Orca panes', async () => {
    const fake = makeFakeOrca({
      launchStateByAgent: { claude: 'waiting' },
      promptOutcomeByAgent: { claude: null },
      // A pane somebody else opened in Orca; tmpa must never close it.
      terminals: [
        {
          handle: 'term_user',
          tabId: 'tab-u',
          leafId: 'leaf-u',
          worktreeId: 'other::/elsewhere',
          worktreePath: '/elsewhere',
          title: 'user shell',
          connected: true,
        },
      ],
    });
    const proj = makeGitRepo(fake.root);
    const env = fake.env;

    assert.equal(await runCli(['init', '--name', 'orca-proj', '--runtime', 'orca', '--verify', 'none'], { cwd: proj, env }), 0);
    const repo = HubRepository.open(proj);
    try {
      assert.equal(repo.getProject().runtime, 'orca');
      const proposal: TeamState = {
        orchestrator: lead,
        agents: [
          member('fe', 'codex', { permission: 'auto' }),
          member('rv', 'claude', { review: true }),
          member('qa', 'pi'),
        ],
      };

      const dry = await applyTeamProposal(repo, proposal, { env, dryRun: true, cwd: proj });
      assert.deepEqual(dry.actions.map((a) => a.action), ['create_pane', 'create_pane', 'create_pane']);
      assert.equal(fake.calls().length, 0, 'dry run never touches Orca');

      const applied = await applyTeamProposal(repo, proposal, { env, cwd: proj });
      const fe = applied.team.agents.find((a) => a.name === 'fe')!;
      const rv = applied.team.agents.find((a) => a.name === 'rv')!;
      assert.equal(fe.pane, 'term_1');
      assert.equal(fe.createdBy, 'tmpa');
      assert.equal(fe.setup, undefined, 'brief delivered with the launch prompt');
      assert.equal(rv.pane, 'term_2');
      assert.equal(rv.setup, 'brief', 'blocked agent without a confirmed prompt keeps the brief pending');
      assert.ok(applied.warnings.some((w) => w.startsWith('fe:') && w.includes('--approve-for-me')));
      assert.ok(applied.warnings.some((w) => w.includes('term_2') && /blocked/.test(w)));
      assert.ok(!applied.warnings.some((w) => /reserved/.test(w)));

      const launches = fake.calls().filter((c) => c[0] === 'agent' && c[1] === 'launch');
      assert.equal(launches.length, 3);
      assert.match(launches[0][launches[0].indexOf('--prompt') + 1], /fe/);
      // fe got its brief via --prompt, so no extra Orca mail was sent during apply
      assert.equal(fake.calls().filter((c) => c[0] === 'orchestration').length, 0);
      assert.deepEqual(
        fake.state().terminals.map((t: any) => [t.handle, t.title]),
        [
          ['term_user', 'user shell'],
          ['term_1', 'fe · codex'],
          ['term_2', 'rv · claude'],
          ['term_3', 'qa · pi'],
        ],
      );
      assert.equal(repo.getTeam().agents.find((a) => a.name === 'fe')!.pane, 'term_1');

      // CLI dispatch wakes the worker through Orca mail
      repo.addTask('Build the header');
      assert.equal(await runCli(['dispatch', 'fe', '1', 'Build the header'], { cwd: proj, env }), 0);
      const mail = fake.calls().filter((c) => c[0] === 'orchestration' && c[1] === 'send');
      assert.equal(mail.length, 1);
      assert.equal(mail[0][mail[0].indexOf('--to') + 1], 'term_1');
      assert.match(mail[0][mail[0].indexOf('--body') + 1], /^Task #1: Build the header\./);
      repo.addTask('Write tests');
      assert.equal(await runCli(['dispatch', 'qa', '2', 'Write tests', '--no-prompt'], { cwd: proj, env }), 0);
      assert.equal(fake.calls().filter((c) => c[0] === 'orchestration').length, 1, '--no-prompt skips the pane wake');

      // continueSession reads live Orca panes; once rv is unblocked its pending brief is delivered
      fake.patch((s) => (s.agents.find((a: any) => a.paneKey === 'tab-2:leaf-2').state = 'done'));
      const summary = await continueSession(repo, { env });
      assert.equal(summary.runtime, 'orca');
      const rvSummary = summary.members.find((m) => m.name === 'rv')!;
      assert.equal(rvSummary.status, 'idle');
      assert.equal(rvSummary.recoveredBrief, true);
      assert.equal(summary.members.find((m) => m.name === 'fe')!.status, 'idle');
      assert.equal(repo.getTeam().agents.find((a) => a.name === 'rv')!.setup, undefined);

      // remove: closes only the tmpa-created pane of that member
      await assert.rejects(() => removeTeamMember(repo, 'fe', { env }), /active open task/);
      const removed = await removeTeamMember(repo, 'rv', { env });
      assert.equal(removed.closedPane, 'term_2');
      const closes = fake.calls().filter((c) => c[0] === 'terminal' && c[1] === 'close');
      assert.deepEqual(closes, [['terminal', 'close', '--terminal', 'term_2', '--json']]);
      assert.deepEqual(
        fake.state().terminals.map((t: any) => t.handle),
        ['term_user', 'term_1', 'term_3'],
      );
    } finally {
      repo.close();
    }
  });

  it('doctor recognises Orca as an available runtime and recommends it inside an Orca session', () => {
    const fake = makeFakeOrca();
    writeFileSync(join(fake.root, 'bin', 'claude'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    const base = { PATH: fake.env.PATH, HOME: fake.root, TMPA_ORCA_BIN: fake.bin };

    const outside = runDoctor({ cwd: fake.root, env: base, nodeVersion: 'v22.13.0' });
    assert.equal(outside.multiplexers.orca, true);
    assert.equal(outside.hosts.orca, false);
    assert.equal(outside.recommendations.recommendedRuntime, 'headless');

    const inside = runDoctor({ cwd: fake.root, env: { ...base, ORCA_TERMINAL_HANDLE: 'term_me' }, nodeVersion: 'v22.13.0' });
    assert.equal(inside.multiplexers.orca, true);
    assert.equal(inside.hosts.orca, true);
    assert.equal(inside.recommendations.recommendedRuntime, 'orca');
    assert.ok(inside.nextActions.some((a) => a.includes('--runtime orca')));
    assert.match(formatDoctorReport(inside, 'zh'), /orca=是（当前在 Orca 会话内）/);
    assert.match(formatDoctorReport(inside, 'en'), /orca=true \(inside Orca session\)/);

    const noCli = runDoctor({
      cwd: fake.root,
      env: { PATH: '/usr/bin:/bin', HOME: fake.root, ORCA_AGENT_SESSION_ID: 'abc' },
      nodeVersion: 'v22.13.0',
    });
    assert.equal(noCli.multiplexers.orca, false);
    assert.notEqual(noCli.recommendations.recommendedRuntime, 'orca');
    assert.ok(noCli.warnings.some((w) => w.includes('orca` CLI was not found')));
  });
});
