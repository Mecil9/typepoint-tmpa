import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { derivePipeline } from '../src/core/derive.js';
import { HubRepository } from '../src/db/repository.js';
import { applySchema } from '../src/db/schema.js';
import { RuntimeError, selectRuntime } from '../src/runtime/adapter.js';
import { detectInteractiveBlock, resolveAgentBinaryPath } from '../src/runtime/agents.js';
import { HeadlessAdapter, parseCliTokenUsage } from '../src/runtime/headless.js';
import { OrcaAdapter } from '../src/runtime/orca.js';
import { applyTeamProposal } from '../src/runtime/orchestrator.js';
import type { TeamState } from '../src/types.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'tmpa-hl-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeBinEnv(binDir: string): NodeJS.ProcessEnv {
  const nodeDir = dirname(process.execPath);
  return {
    ...process.env,
    PATH: `${binDir}:${nodeDir}:/usr/bin:/bin`,
  };
}

function writeFakeCli(binDir: string, name: string, scriptBody: string): string {
  const file = join(binDir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${scriptBody}\n`, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WP-3 headless CLI runtime, concurrency guardrails, and orca CLI gating', () => {
  it('spawns headless CLI, captures streamed output, estimates tokens, and syncs telemetry to HubRepository', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFakeCli(
      binDir,
      'claude',
      `
const prompt = process.argv.at(-3) || process.argv.at(-1) || '';
process.stdout.write('chunk-1: working on ' + prompt.slice(0, 32) + '\\n');
setTimeout(() => {
  process.stdout.write('chunk-2: 完成任务输出\\n');
  process.exit(0);
}, 30);
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-stream', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      const team = await applyTeamProposal(
        repo,
        {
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
              role: 'Frontend Engineer',
              kind: 'claude',
              runtime: 'headless',
              model: null,
              permission: 'default',
              review: false,
              pane: null,
              session: null,
              createdBy: 'tmpa',
            },
          ],
        },
        { adapter, env, cwd: dir },
      );

      const fe = team.team.agents[0];
      assert.ok(fe.pane?.startsWith('hl-'));
      await adapter.sendPrompt(fe.pane!, 'Implement header status bar', env);
      await adapter.waitForAllIdle(5000);

      const slot = adapter.getSlot(fe.pane!);
      assert.ok(slot);
      assert.equal(slot.status, 'idle');
      assert.equal(slot.lastExitCode, 0);
      assert.ok(slot.estimatedTokens > 0);
      assert.equal(slot.logs.length, 2);

      const persistedTeam = repo.getTeam();
      const persistedFe = persistedTeam.agents.find((a) => a.name === 'fe');
      assert.ok(persistedFe);
      assert.equal(persistedFe.lastExitCode, 0);
      assert.ok((persistedFe.estimatedTokens ?? 0) > 0);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('transitions to blocked on non-zero CLI exit and records task blocked event', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFakeCli(
      binDir,
      'codex',
      `
process.stderr.write('Fatal CLI compilation failure\\n');
process.exit(2);
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-fail', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      await applyTeamProposal(
        repo,
        {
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
              name: 'be',
              role: 'Backend Engineer',
              kind: 'codex',
              runtime: 'headless',
              model: null,
              permission: 'default',
              review: false,
              pane: null,
              session: null,
              createdBy: 'tmpa',
            },
          ],
        },
        { adapter, env, cwd: dir },
      );

      const task = repo.addTask('Compile backend module');
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'be', task: task.id, text: 'Run build' });
      repo.recordEvent({ who: 'be', kind: 'start', task: task.id, text: 'Running' });

      const bePane = repo.getTeam().agents[0].pane!;
      await adapter.sendPrompt(bePane, 'Run build', env, { taskId: task.id });
      await adapter.waitForAllIdle(5000);

      const slot = adapter.getSlot(bePane)!;
      assert.equal(slot.status, 'blocked');
      assert.equal(slot.lastExitCode, 2);
      assert.match(slot.lastError ?? '', /exited with code 2/i);

      const updatedTask = repo.getTasks().tasks.find((t) => t.id === task.id)!;
      assert.equal(updatedTask.step, 'blocked');
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('aborts interactive trust prompts cleanly into blocked without writing to stdin', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const stdinMarker = join(dir, 'stdin-bytes.txt');
    writeFakeCli(
      binDir,
      'claude',
      `
const fs = require('node:fs');
process.stdin.on('data', (chunk) => {
  fs.appendFileSync(${JSON.stringify(stdinMarker)}, chunk);
  process.exit(99);
});
process.stdout.write('Do you trust the files in this folder? [y/N]\\n');
setTimeout(() => process.exit(0), 2000);
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-trust', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ repo });

    try {
      const paneId = await adapter.splitPane('', 'right', dir);
      await adapter.startAgent('sec', 'claude', paneId, [], env);
      await adapter.sendPrompt(paneId, 'Audit workspace', env);
      await adapter.waitForAllIdle(5000);

      const slot = adapter.getSlot(paneId)!;
      assert.equal(slot.status, 'blocked');
      assert.match(slot.lastError ?? '', /trust/i);
      let wroteStdin = false;
      try {
        readFileSync(stdinMarker, 'utf8');
        wroteStdin = true;
      } catch {
        wroteStdin = false;
      }
      assert.equal(wroteStdin, false);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('isolates single-model multi-role sessions with distinct env, session IDs, and prompts', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const traceFile = join(dir, 'invocations.jsonl');

    writeFakeCli(
      binDir,
      'claude',
      `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({
  agent: process.env.TMPA_AGENT_NAME,
  role: process.env.TMPA_AGENT_ROLE,
  review: process.env.TMPA_AGENT_REVIEW,
  session: process.env.TMPA_SESSION_ID,
  argv: process.argv.slice(2),
}) + '\\n');
process.stdout.write('done\\n');
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-single-model', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      const proposal: TeamState = {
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
            name: 'dev',
            role: 'Implementer',
            kind: 'claude',
            runtime: 'headless',
            model: null,
            permission: 'default',
            review: false,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
          {
            name: 'rv',
            role: 'Independent Reviewer',
            kind: 'claude',
            runtime: 'headless',
            model: null,
            permission: 'default',
            review: true,
            pane: null,
            session: null,
            createdBy: 'tmpa',
          },
        ],
      };

      const applied = await applyTeamProposal(repo, proposal, { adapter, env, cwd: dir });
      const devPane = applied.team.agents.find((a) => a.name === 'dev')!.pane!;
      const rvPane = applied.team.agents.find((a) => a.name === 'rv')!.pane!;

      await adapter.sendPrompt(devPane, 'Implement feature X', env);
      await adapter.sendPrompt(rvPane, 'Review feature X', env);
      await adapter.waitForAllIdle(5000);

      const records = readFileSync(traceFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { agent: string; role: string; review: string; session: string; argv: string[] });

      assert.equal(records.length, 2);
      const devRec = records.find((r) => r.agent === 'dev')!;
      const rvRec = records.find((r) => r.agent === 'rv')!;
      assert.equal(devRec.review, '0');
      assert.equal(rvRec.review, '1');
      assert.notEqual(devRec.session, rvRec.session);
      assert.match(devRec.argv.join(' '), /Single-Model Multi-Role Isolation/);
      assert.match(rvRec.argv.join(' '), /independent reviewer/i);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('caps concurrent headless workers at maxConcurrentWorkers=3 and queues the 4th run', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const activeDir = join(dir, 'active-locks');
    mkdirSync(activeDir, { recursive: true });
    const maxFile = join(dir, 'peak.txt');

    writeFakeCli(
      binDir,
      'claude',
      `
const fs = require('node:fs');
const path = require('node:path');
const lockDir = ${JSON.stringify(activeDir)};
const peakFile = ${JSON.stringify(maxFile)};
const myLock = path.join(lockDir, process.env.TMPA_AGENT_NAME + '-' + process.pid);
fs.writeFileSync(myLock, '1');
const current = fs.readdirSync(lockDir).length;
let prev = 0;
try { prev = Number(fs.readFileSync(peakFile, 'utf8')); } catch {}
if (current > prev) fs.writeFileSync(peakFile, String(current));
setTimeout(() => {
  try { fs.unlinkSync(myLock); } catch {}
  process.stdout.write('completed ' + process.env.TMPA_AGENT_NAME + '\\n');
  process.exit(0);
}, 120);
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, {
      name: 'hl-cap',
      runtime: 'headless',
      maxConcurrentWorkers: 3,
      verifyMode: 'none',
    });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      const workers = ['w1', 'w2', 'w3', 'w4'].map((name) => ({
        name,
        role: 'Worker',
        kind: 'claude' as const,
        runtime: 'headless' as const,
        model: null,
        permission: 'default' as const,
        review: false,
        pane: null,
        session: null,
        createdBy: 'tmpa' as const,
      }));

      const applied = await applyTeamProposal(
        repo,
        {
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
          agents: workers,
        },
        { adapter, env, cwd: dir },
      );

      assert.ok(applied.warnings.some((w) => w.includes('maxConcurrentWorkers=3')));

      for (const w of applied.team.agents) {
        await adapter.sendPrompt(w.pane!, `Run job for ${w.name}`, env);
      }

      const midMetrics = adapter.getMetrics();
      assert.equal(midMetrics.activeRuns, 3);
      assert.equal(midMetrics.queuedRuns, 1);

      await adapter.waitForAllIdle(5000);

      const endMetrics = adapter.getMetrics();
      assert.equal(endMetrics.activeRuns, 0);
      assert.equal(endMetrics.queuedRuns, 0);
      assert.equal(endMetrics.peakConcurrent, 3);

      const peakObserved = Number(readFileSync(maxFile, 'utf8'));
      assert.ok(peakObserved <= 3 && peakObserved >= 2);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('selects headless fallback without multiplexers, requires the orca CLI for the orca adapter, and migrates legacy DB projects table', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFakeCli(binDir, 'claude', 'process.exit(0);');
    writeFakeCli(binDir, 'orca-mcp', 'process.exit(0);');

    const envWithCliNoMux: NodeJS.ProcessEnv = {
      PATH: `${binDir}:/usr/bin:/bin`,
    };
    const autoAdapter = selectRuntime('mcp', envWithCliNoMux);
    assert.equal(autoAdapter?.kind, 'headless');

    // orca-mcp alone cannot drive Orca: the adapter shells out to the `orca` CLI.
    assert.equal(selectRuntime('orca', envWithCliNoMux), null);
    // PATH here has no node, so the fake orca is a plain shell script.
    const fakeOrca = join(binDir, 'orca');
    writeFileSync(
      fakeOrca,
      `#!/bin/sh\necho '{"ok":false,"error":{"code":"selector_not_found","message":"selector_not_found"}}'\nexit 1\n`,
      { mode: 0o755 },
    );
    const orcaAdapter = selectRuntime('orca', envWithCliNoMux);
    assert.ok(orcaAdapter instanceof OrcaAdapter);
    assert.equal(orcaAdapter.isAvailable(envWithCliNoMux), true);
    await assert.rejects(
      () => orcaAdapter.splitPane('', 'right', dir, envWithCliNoMux),
      (err: unknown) => err instanceof RuntimeError && err.code === 'selector_not_found',
    );

    // Verify legacy DB CHECK(runtime IN ('herdr','tmux','mcp')) migration
    const dbDir = makeTempDir('tmpa-mig-');
    mkdirSync(join(dbDir, '.tmpa'), { recursive: true });
    const rawDb = new DatabaseSync(join(dbDir, '.tmpa', 'hub.db'));
    rawDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        lang TEXT NOT NULL CHECK (lang IN ('en', 'zh')),
        verify_mode TEXT NOT NULL CHECK (verify_mode IN ('none', 'human')),
        runtime TEXT NOT NULL CHECK (runtime IN ('herdr', 'tmux', 'mcp')),
        import_sources_json TEXT NOT NULL,
        notifications_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES ('default', 'legacy', 'zh', 'human', 'mcp', '[]', '{}', '2026-01-01', '2026-01-01');
    `);
    applySchema(rawDb);
    rawDb.close();

    const repo = HubRepository.open(dbDir);
    try {
      const updated = repo.updateProjectSettings({ runtime: 'headless', maxConcurrentWorkers: 4 });
      assert.equal(updated.runtime, 'headless');
      assert.equal(updated.maxConcurrentWorkers, 4);
    } finally {
      repo.close();
    }
  });

  it('auto-records start event when spawning headless worker for dispatched task and keeps start idempotent', async () => {
    const dir = makeTempDir('tmpa-hl-autostart-');
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFakeCli(
      binDir,
      'claude',
      `
setTimeout(() => {
  process.stdout.write('completed task work\\n');
  process.exit(0);
}, 80);
`,
    );

    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-autostart', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      const applied = await applyTeamProposal(
        repo,
        {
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
              role: 'Frontend Engineer',
              kind: 'claude',
              runtime: 'headless',
              model: null,
              permission: 'default',
              review: false,
              pane: null,
              session: null,
              createdBy: 'tmpa',
            },
          ],
        },
        { adapter, env, cwd: dir },
      );

      const fePane = applied.team.agents.find((a) => a.name === 'fe')!.pane!;
      const task = repo.addTask('Build status view');
      repo.recordEvent({ who: 'lead', kind: 'dispatch', to: 'fe', task: task.id, text: 'Dispatch task' });
      assert.equal(repo.getTasks().tasks.find((t) => t.id === task.id)?.step, 'dispatched');

      await adapter.sendPrompt(fePane, 'Work on task', env, { taskId: task.id });

      const afterSpawn = repo.getTasks().tasks;
      assert.equal(afterSpawn.find((t) => t.id === task.id)?.step, 'working');
      const pipeline = derivePipeline(afterSpawn, repo.listVerifyQueue());
      assert.equal(pipeline.working, 1);
      assert.equal(pipeline.dispatched, 0);

      // Explicit start by worker after headless auto-start must succeed idempotently
      repo.recordEvent({ who: 'fe', kind: 'start', task: task.id, text: 'manual start' });
      assert.equal(repo.getTasks().tasks.find((t) => t.id === task.id)?.step, 'working');

      await adapter.waitForAllIdle(5000);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });

  it('resolves binaries from $HOME/.local/bin when PATH is minimal and ignores non-fatal MCP auth warnings in detectInteractiveBlock', () => {
    const tmpHome = makeTempDir('tmpa-home-');
    const localBin = join(tmpHome, '.local', 'bin');
    mkdirSync(localBin, { recursive: true });
    const fakePi = join(localBin, 'pi');
    writeFileSync(fakePi, '#!/bin/sh\necho ok\n', { mode: 0o755 });
    chmodSync(fakePi, 0o755);

    assert.equal(
      resolveAgentBinaryPath('pi', { HOME: tmpHome, PATH: '/usr/bin:/bin' }),
      fakePi,
    );
    assert.equal(resolveAgentBinaryPath('pi', { PATH: '' }), null);

    // Optional MCP login hint must not trigger interactive block
    assert.equal(
      detectInteractiveBlock("MCP server 'box' (https://mcp.box.com): authentication required — run 'codex mcp login box'"),
      null,
    );
    // Real interactive workspace trust and CLI login prompts still block
    assert.ok(detectInteractiveBlock('Do you trust this folder? [y/N]'));
    assert.ok(detectInteractiveBlock('Please log in to continue'));
  });

  it('hydrates headless slots from persisted team roster on server restart without unknown missing panes', async () => {
    const tmpBin = makeTempDir('tmpa-hl-hydrate-bin-');
    writeFakeCli(tmpBin, 'codex', 'process.exit(0);');
    writeFakeCli(tmpBin, 'pi', 'process.exit(0);');
    const env = makeFakeBinEnv(tmpBin);

    const freshAdapter = new HeadlessAdapter({ maxConcurrentWorkers: 4 });
    freshAdapter.hydrateFromTeam(
      {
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
            runtime: 'headless',
            model: null,
            permission: 'auto',
            review: false,
            pane: 'hl-1',
            session: null,
            createdBy: 'tmpa',
            estimatedTokens: 159035,
          },
          {
            name: 'rv',
            role: 'Reviewer',
            kind: 'pi',
            runtime: 'headless',
            model: null,
            permission: 'auto',
            review: true,
            pane: 'hl-5',
            session: null,
            createdBy: 'tmpa',
            estimatedTokens: 149,
          },
        ],
      },
      tmpBin,
      env,
    );

    const panes = await freshAdapter.listPanes();
    assert.equal(panes.length, 2);
    assert.equal(panes.find((p) => p.paneId === 'hl-1')?.status, 'idle');
    assert.equal(panes.find((p) => p.paneId === 'hl-5')?.status, 'idle');
    assert.equal(freshAdapter.getSlot('hl-1')?.estimatedTokens, 159035);

    // Subsequent splitPane advances past hl-5 instead of colliding with hl-1
    const nextPane = await freshAdapter.splitPane('', 'right', tmpBin);
    assert.equal(nextPane, 'hl-6');
  });

  it('parses CLI token outputs and persists real token deltas into hub.db across headless runs', async () => {
    assert.deepEqual(
      parseCliTokenUsage('{"input_tokens": 1200, "output_tokens": 350, "cache_read_input_tokens": 800}'),
      { input: 1200, output: 350, cacheRead: 800, cacheWrite: 0 },
    );
    const codexParsed = parseCliTokenUsage('Task complete\ntokens used\n10,000\n');
    assert.ok(codexParsed && codexParsed.input + codexParsed.output === 10000);
    assert.equal(parseCliTokenUsage('no metrics here'), null);

    const dir = makeTempDir('tmpa-hl-tokens-');
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFakeCli(
      binDir,
      'codex',
      `process.stdout.write('tokens used\\n2,500\\n');`,
    );
    writeFakeCli(
      binDir,
      'claude',
      `process.stdout.write('{"input_tokens":400,"output_tokens":150,"cache_read_input_tokens":50}');`,
    );
    const env = makeFakeBinEnv(binDir);
    const repo = HubRepository.init(dir, { name: 'hl-tokens', runtime: 'headless', verifyMode: 'none' });
    const adapter = new HeadlessAdapter({ maxConcurrentWorkers: 3, repo });

    try {
      const applied = await applyTeamProposal(
        repo,
        {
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
              name: 'fw',
              role: 'Firmware',
              kind: 'codex',
              runtime: 'headless',
              model: null,
              permission: 'auto',
              review: false,
              pane: null,
              session: null,
              createdBy: 'tmpa',
            },
            {
              name: 'be',
              role: 'Backend',
              kind: 'claude',
              runtime: 'headless',
              model: null,
              permission: 'auto',
              review: false,
              pane: null,
              session: null,
              createdBy: 'tmpa',
            },
          ],
        },
        { adapter, env, cwd: dir },
      );

      await adapter.sendPrompt(applied.team.agents[0].pane!, 'Build firmware', env);
      await adapter.sendPrompt(applied.team.agents[1].pane!, 'Build backend', env);
      await adapter.waitForAllIdle(5000);

      const usage = repo.getTokenUsage()!;
      assert.ok(usage !== null);
      assert.equal(usage.total.input + usage.total.output + usage.total.cacheRead, 2500 + 400 + 150 + 50);
      assert.equal(usage.byAgent.find((a) => a.name === 'fw')?.input! + usage.byAgent.find((a) => a.name === 'fw')?.output!, 2500);
      assert.equal(usage.byAgent.find((a) => a.name === 'be')?.input, 400);
      assert.equal(usage.byAgent.find((a) => a.name === 'be')?.output, 150);
      assert.equal(usage.byAgent.find((a) => a.name === 'be')?.cacheRead, 50);
    } finally {
      await adapter.waitForAllIdle(2000).catch(() => {});
      repo.close();
    }
  });
});
