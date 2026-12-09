import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  detectAttachProjectSources,
  resolveHubMode,
  writeProjectConfig,
  type HubOperationMode,
} from './core/config.js';
import { derivePipeline } from './core/derive.js';
import { formatDoctorReport, runDoctor } from './core/doctor.js';
import { normalizeLanguage } from './core/i18n.js';
import { findProjectRoot, serverMetaPath } from './core/paths.js';
import { compilePlanToTasks, inspectWorkflowGates } from './core/plan-compiler.js';
import { HubRepository } from './db/repository.js';
import { startDemoSimulator } from './demo/simulator.js';
import { configureMcpConfigs, installEntries, uninstallEntries } from './install/installer.js';
import { exportMarkdownBundle } from './io/export.js';
import {
  applyImportBundle,
  importGithubIssues,
  importLegacyTpmaDir,
  scanMarkdownChecklist,
} from './io/import.js';
import { syncPlanToRepoDocs, syncRepoDocsToHub } from './io/sync.js';
import { startMcpStdioServer } from './mcp/server.js';
import { withStandardUserPath } from './runtime/agents.js';
import {
  applyTeamProposal,
  attachMemberPane,
  continueSession,
  promptMemberForDispatch,
  provisionTaskWorktreeForDispatch,
  removeTeamMember,
  resolveMemberRuntimeAdapter,
  verifyAndMergeTask,
} from './runtime/orchestrator.js';
import { startTmpaServer } from './server/http.js';
import type { EventKind, IssueRecord, KbDocRecord, Language, Priority, RuntimeKind, ServerState, TeamState, VerifyMode } from './types.js';

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function openBrowserUrl(url: string): void {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', url] : [url];
  execFile(cmd, args, () => {
    // Best-effort browser open.
  });
}

function requireRoot(cwd: string): string {
  return findProjectRoot(cwd) ?? resolve(cwd);
}

function readServerMeta(root: string): ServerState | null {
  const file = serverMetaPath(root);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ServerState;
  } catch {
    return null;
  }
}

function canonicalRootPath(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

function parsePortFlag(raw: string | boolean | undefined): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto') return undefined;
  const parsed = Number(trimmed);
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
    return parsed;
  }
  return undefined;
}

function parseBooleanFlag(
  raw: string | boolean | undefined,
  negated?: string | boolean | undefined,
): boolean | undefined {
  if (negated === true || negated === 'true' || negated === '1') return false;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
    if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  }
  return undefined;
}

async function isServerHealthy(port: number, expectedRoot?: string): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: unknown; root?: unknown };
    if (data?.ok !== true) return false;
    if (expectedRoot && typeof data.root === 'string' && data.root.trim()) {
      return canonicalRootPath(data.root) === canonicalRootPath(expectedRoot);
    }
    return true;
  } catch {
    return false;
  }
}

function printHelp(): void {
  process.stdout.write(`TypePoint Multi-Agents (tmpa)

Usage:
  tmpa init [--name NAME] [--lang en|zh] [--verify human|none] [--runtime headless|mcp|herdr|tmux|orca] [--max-workers N] [--goal TEXT] [--auto-dispatch|--no-auto-dispatch]
  tmpa up [--port AUTO|PORT] [--strict-port]     Start or reuse background mission-control server (default: random 5-digit port)
  tmpa serve [--port AUTO|PORT] [--strict-port]  Run mission-control server in foreground (default: random 5-digit port)
  tmpa down                        Stop verified background server
  tmpa url                         Print active mission-control URL
  tmpa status [--json]             Show project, pipeline, pane health, and verify queue
  tmpa doctor [--json] [--fix-empty-git] [--lang en|zh]  Inspect runtime, Git, CLI, and multiplexer readiness
  tmpa mcp                         Start built-in MCP stdio server (for desktop/CLI orchestrators)
  tmpa demo [--port 0] [--no-open] Launch interactive Sci-Fi HUD demo simulation
  tmpa install [--lang en|zh] [--mcp] [--all]
  tmpa uninstall
  tmpa plan set <plan.json>
  tmpa plan goal <text>
  tmpa plan compile [--dry-run] [--no-design] [--no-test] [--milestone ID] [--owners f1=fe,f2=be] [--json]
  tmpa config [show|apply|set --goal TEXT --auto-dispatch true|false --current-milestone ID]
  tmpa team apply <team.json> [--yes]
  tmpa team attach <member> <paneId>
  tmpa team remove <member> [--yes]
  tmpa continue
  tmpa task add <title> [--priority P0..P3] [--milestone ID] [--depends 1,2]
  tmpa sync [to-docs|from-docs|both] [--docs-dir DIR] [--json]
  tmpa dispatch <agent> <taskId> <message> [--no-prompt]
  tmpa event <kind> <text> [--task N] [--who NAME] [--file PATH]
  tmpa verify list | tmpa verify <id> <pass|reject|skip> [--note TEXT]
  tmpa issue list [--open|--closed] [--json]
  tmpa issue add <title> [--severity blocker|high|medium|low] [--group NAME] [--owner AGENT] [--milestone ID] [--task N] [--root-cause TEXT] [--json]
  tmpa issue resolve <id> --root-cause TEXT --resolution TEXT --effect TEXT [--refs a,b] [--tags t1,t2] [--no-kb] [--json]
  tmpa kb list [--kind KIND] [--query TEXT] [--json]
  tmpa import <path|github> [--type bundle|md|legacy|github] [--dry-run]
  tmpa export md [--out-dir DIR]
`);
}

export async function runCli(argv: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? withStandardUserPath(process.env);
  const { positional, flags } = parseFlags(argv);
  const cmd = positional[0];
  const asJson = Boolean(flags.json);

  if (!cmd || cmd === '--help' || cmd === '-h' || flags.help) {
    printHelp();
    return 0;
  }

  switch (cmd) {
    case 'init': {
      const maxWorkersRaw = flags['max-workers'] ?? flags.maxConcurrentWorkers;
      const maxConcurrentWorkers = typeof maxWorkersRaw === 'string' ? Number(maxWorkersRaw) : undefined;
      const rawAttach = flags.attach;
      const isAttach = Boolean(rawAttach);
      const attachTarget = typeof rawAttach === 'string' && rawAttach.trim() ? resolve(cwd, rawAttach.trim()) : cwd;
      const requestedMode: HubOperationMode | undefined =
        flags.mode === 'observe' || flags.mode === 'orchestrate'
          ? flags.mode
          : isAttach
          ? 'observe'
          : undefined;
      const autoDispatch =
        parseBooleanFlag(flags['auto-dispatch'] ?? flags.autoDispatch, flags['no-auto-dispatch']) ??
        (requestedMode === 'observe' ? false : requestedMode === 'orchestrate' ? true : undefined);
      const repo = HubRepository.init(cwd, {
        name: typeof flags.name === 'string' ? flags.name : undefined,
        lang: flags.lang ? normalizeLanguage(flags.lang) : 'en',
        verifyMode: (flags.verify as VerifyMode) ?? 'human',
        runtime: (flags.runtime as RuntimeKind) ?? 'mcp',
        maxConcurrentWorkers: Number.isFinite(maxConcurrentWorkers) ? maxConcurrentWorkers : undefined,
        goal: typeof flags.goal === 'string' ? flags.goal : undefined,
        autoDispatch,
      });
      let attachedConfig = null;
      if (isAttach) {
        const detected = detectAttachProjectSources(attachTarget);
        attachedConfig = writeProjectConfig(cwd, {
          ...detected,
          ...(requestedMode ? { mode: requestedMode } : {}),
          ...(typeof autoDispatch === 'boolean' ? { autoDispatch } : {}),
        });
      } else if (requestedMode) {
        attachedConfig = writeProjectConfig(cwd, { mode: requestedMode });
      }
      const project = repo.getProject();
      const mode = resolveHubMode({ config: repo.getProjectConfig(), project, team: repo.getTeam() });
      repo.close();
      process.stdout.write(
        asJson
          ? JSON.stringify({ ok: true, project, mode, ...(attachedConfig ? { config: attachedConfig } : {}) }) + '\n'
          : `Initialized ${project.name} in .tmpa/hub.db (mode=${mode}${isAttach ? `, attached=${attachTarget}` : ''})\n`,
      );
      return 0;
    }

    case 'doctor': {
      const lang = normalizeLanguage(typeof flags.lang === 'string' ? flags.lang : 'en');
      const report = runDoctor({
        cwd,
        env,
        fixEmptyGit: Boolean(flags['fix-empty-git'] || flags.fixEmptyGit),
      });
      process.stdout.write(asJson ? JSON.stringify(report, null, 2) + '\n' : formatDoctorReport(report, lang));
      return report.ok ? 0 : 1;
    }

    case 'mcp': {
      startMcpStdioServer({ cwd, env });
      return 0;
    }

    case 'demo': {
      const port = typeof flags.port === 'string' ? Number(flags.port) : 0;
      const lang: Language = flags.lang === 'zh' ? 'zh' : 'en';
      const session = await startDemoSimulator({ port, lang });
      process.stdout.write(`TypePoint Multi-Agents Demo running at ${session.handle.url}\nPress Ctrl+C to stop.\n`);
      if (!flags['no-open']) openBrowserUrl(session.handle.url);
      await new Promise<void>((resolveStop) => {
        const stop = async () => {
          await session.stop();
          resolveStop();
        };
        process.once('SIGINT', () => void stop());
        process.once('SIGTERM', () => void stop());
      });
      return 0;
    }

    case 'serve': {
      const root = requireRoot(cwd);
      const port = parsePortFlag(flags.port);
      const handle = await startTmpaServer(root, {
        port,
        strictPort: Boolean(flags['strict-port']),
        env,
      });
      writeFileSync(
        serverMetaPath(root),
        JSON.stringify({ pid: process.pid, port: handle.port, token: handle.token, startedAt: new Date().toISOString() }, null, 2),
      );
      process.stdout.write(`Serving ${handle.url}\n`);
      await new Promise<void>((resolveStop) => {
        const stop = async () => {
          try {
            unlinkSync(serverMetaPath(root));
          } catch {
            // ignore
          }
          await handle.close();
          resolveStop();
        };
        process.once('SIGINT', () => void stop());
        process.once('SIGTERM', () => void stop());
      });
      return 0;
    }

    case 'up': {
      const root = requireRoot(cwd);
      const existing = readServerMeta(root);
      if (existing && (await isServerHealthy(existing.port, root))) {
        const url = `http://127.0.0.1:${existing.port}`;
        process.stdout.write(asJson ? JSON.stringify({ url, reused: true, pid: existing.pid }) + '\n' : `${url}\n`);
        return 0;
      }
      if (existing) {
        try {
          unlinkSync(serverMetaPath(root));
        } catch {
          // ignore stale server metadata cleanup errors
        }
      }
      const { spawn } = await import('node:child_process');
      const parsedPort = parsePortFlag(flags.port);
      const spawnArgs = [process.argv[1], 'serve'];
      if (parsedPort !== undefined) {
        spawnArgs.push('--port', String(parsedPort));
      }
      if (flags['strict-port']) {
        spawnArgs.push('--strict-port');
      }
      const child = spawn(process.execPath, spawnArgs, {
        cwd: root,
        env: withStandardUserPath(env),
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      for (let i = 0; i < 50; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const meta = readServerMeta(root);
        if (meta && (await isServerHealthy(meta.port, root))) {
          const url = `http://127.0.0.1:${meta.port}`;
          process.stdout.write(asJson ? JSON.stringify({ url, reused: false, pid: meta.pid }) + '\n' : `${url}\n`);
          return 0;
        }
      }
      process.stderr.write('Timed out waiting for tmpa server to become healthy.\n');
      return 1;
    }

    case 'url': {
      const root = requireRoot(cwd);
      const meta = readServerMeta(root);
      if (!meta || !(await isServerHealthy(meta.port, root))) {
        process.stderr.write('Service is not running. Start with `tmpa up`.\n');
        return 1;
      }
      process.stdout.write(`http://127.0.0.1:${meta.port}\n`);
      return 0;
    }

    case 'down': {
      const root = requireRoot(cwd);
      const meta = readServerMeta(root);
      if (!meta) {
        process.stdout.write('No active server metadata found.\n');
        return 0;
      }
      if (await isServerHealthy(meta.port, root)) {
        try {
          process.kill(meta.pid, 'SIGTERM');
        } catch {
          // ignore
        }
      }
      try {
        unlinkSync(serverMetaPath(root));
      } catch {
        // ignore
      }
      process.stdout.write(`Stopped server pid ${meta.pid}.\n`);
      return 0;
    }

    case 'status': {
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const state = repo.getProjectState();
        const pipeline = derivePipeline(state.tasks.tasks, state.verifyQueue);
        const workflowGates = inspectWorkflowGates(root, state);
        if (asJson) {
          process.stdout.write(
            JSON.stringify(
              {
                project: state.project,
                pipeline,
                workflowGates,
                tasks: state.tasks.tasks,
                verifyQueue: state.verifyQueue,
              },
              null,
              2,
            ) + '\n',
          );
        } else {
          process.stdout.write(
            `${state.project.name} (${state.project.lang}, verify=${state.project.verifyMode})\n` +
              `Pipeline: queued=${pipeline.queued} working=${pipeline.working} review=${pipeline.inReview} verify=${pipeline.verify} blocked=${pipeline.blocked} done=${pipeline.done}/${pipeline.total}\n` +
              (workflowGates.readyForExecution
                ? `Workflow: 6/6 gates ready\n`
                : `Workflow: next gate -> ${workflowGates.nextStep}\n`),
          );
        }
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'install': {
      const home = env.HOME || homedir();
      const lang = flags.lang === 'zh' ? 'zh' : 'en';
      const entries = installEntries({ home, env, lang, forceAll: Boolean(flags.all) });
      const mcp = flags.mcp ? configureMcpConfigs({ home, env }) : [];
      process.stdout.write(JSON.stringify({ entries, mcp }, null, 2) + '\n');
      return 0;
    }

    case 'uninstall': {
      const home = env.HOME || homedir();
      const entries = uninstallEntries({ home });
      process.stdout.write(JSON.stringify({ entries }, null, 2) + '\n');
      return 0;
    }

    case 'plan': {
      const sub = positional[1];
      if (sub === 'compile') {
        const root = requireRoot(cwd);
        const repo = HubRepository.open(root);
        try {
          const ownerMap: Record<string, string> = {};
          if (typeof flags.owners === 'string') {
            for (const pair of flags.owners.split(',').map((s) => s.trim()).filter(Boolean)) {
              const eqIdx = pair.indexOf('=');
              if (eqIdx > 0) {
                const k = pair.slice(0, eqIdx).trim();
                const v = pair.slice(eqIdx + 1).trim();
                if (k && v) ownerMap[k] = v;
              }
            }
          }
          const compiled = compilePlanToTasks(repo, {
            ownerMap,
            includeDesign: !flags['no-design'],
            includeMilestoneTest: !flags['no-test'],
            milestoneId: typeof flags.milestone === 'string' ? flags.milestone : undefined,
            dryRun: Boolean(flags['dry-run']),
            syncDocs: !flags['no-sync'],
          });
          process.stdout.write(JSON.stringify(compiled, null, 2) + '\n');
        } finally {
          repo.close();
        }
        return 0;
      }
      if (sub === 'goal') {
        const goalText = positional.slice(2).join(' ').trim() || (typeof flags.goal === 'string' ? flags.goal.trim() : '');
        if (!goalText) {
          process.stderr.write('Usage: tmpa plan goal <text>\n');
          return 1;
        }
        const root = requireRoot(cwd);
        const repo = HubRepository.open(root);
        try {
          const saved = repo.setPlanGoal(goalText);
          if (!flags['no-sync']) {
            syncPlanToRepoDocs(repo);
          }
          process.stdout.write(JSON.stringify({ ok: true, goal: saved.goal }, null, 2) + '\n');
        } finally {
          repo.close();
        }
        return 0;
      }
      if (sub !== 'set' || !positional[2]) {
        process.stderr.write('Usage: tmpa plan <set <plan.json> | goal <text> | compile [--dry-run] [--owners ...]>\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const input = JSON.parse(readFileSync(resolve(cwd, positional[2]), 'utf8'));
        const saved = repo.setPlan(input);
        if (!flags['no-sync']) {
          syncPlanToRepoDocs(repo);
        }
        process.stdout.write(JSON.stringify(saved, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'config': {
      const sub = positional[1] ?? 'show';
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (sub === 'show') {
          const config = repo.getProjectConfig();
          const plan = repo.getPlan();
          process.stdout.write(
            JSON.stringify(
              {
                config,
                autoDispatch: repo.isAutoDispatchEnabled(),
                currentMilestone: plan.currentMilestone ?? null,
                goal: plan.goal,
              },
              null,
              2,
            ) + '\n',
          );
          return 0;
        }
        if (sub === 'apply') {
          const config = repo.syncProjectConfig();
          const plan = repo.getPlan();
          process.stdout.write(
            JSON.stringify(
              {
                ok: true,
                config,
                autoDispatch: repo.isAutoDispatchEnabled(),
                currentMilestone: plan.currentMilestone ?? null,
                goal: plan.goal,
              },
              null,
              2,
            ) + '\n',
          );
          return 0;
        }
        if (sub === 'set') {
          const patch: Record<string, unknown> = {};
          if (typeof flags.goal === 'string') {
            patch.goal = flags.goal;
          }
          const msRaw = flags['current-milestone'] ?? flags.currentMilestone;
          if (typeof msRaw === 'string') {
            patch.currentMilestone = msRaw;
          }
          const autoDispatch = parseBooleanFlag(
            flags['auto-dispatch'] ?? flags.autoDispatch,
            flags['no-auto-dispatch'],
          );
          if (autoDispatch !== undefined) {
            patch.autoDispatch = autoDispatch;
          }
          if (Object.keys(patch).length === 0) {
            process.stderr.write(
              'Usage: tmpa config set [--goal <text>] [--auto-dispatch true|false] [--current-milestone <id>]\n',
            );
            return 1;
          }
          const config = repo.updateProjectConfig(patch);
          const plan = repo.getPlan();
          process.stdout.write(
            JSON.stringify(
              {
                ok: true,
                config,
                autoDispatch: repo.isAutoDispatchEnabled(),
                currentMilestone: plan.currentMilestone ?? null,
                goal: plan.goal,
              },
              null,
              2,
            ) + '\n',
          );
          return 0;
        }
        process.stderr.write('Usage: tmpa config [show | apply | set --goal <text> --auto-dispatch true|false]\n');
        return 1;
      } finally {
        repo.close();
      }
    }

    case 'team': {
      const sub = positional[1];
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (sub === 'apply' && positional[2]) {
          const proposal = JSON.parse(readFileSync(resolve(cwd, positional[2]), 'utf8')) as TeamState;
          const res = await applyTeamProposal(repo, proposal, { env, dryRun: !flags.yes, cwd: root });
          process.stdout.write(JSON.stringify(res, null, 2) + '\n');
          return 0;
        }
        if (sub === 'attach' && positional[2] && positional[3]) {
          const updated = attachMemberPane(repo, positional[2], positional[3]);
          process.stdout.write(JSON.stringify(updated, null, 2) + '\n');
          return 0;
        }
        if (sub === 'remove' && positional[2]) {
          const res = await removeTeamMember(repo, positional[2], { env, dryRun: !flags.yes });
          process.stdout.write(JSON.stringify(res, null, 2) + '\n');
          return 0;
        }
      } finally {
        repo.close();
      }
      process.stderr.write('Usage: tmpa team apply <file> [--yes] | attach <name> <pane> | remove <name> [--yes]\n');
      return 1;
    }

    case 'continue': {
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const summary = await continueSession(repo, { env });
        process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'task': {
      if (positional[1] !== 'add' || !positional[2]) {
        process.stderr.write('Usage: tmpa task add <title> [--priority P0..P3] [--milestone ID] [--depends 1,2]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const dependsOn = typeof flags.depends === 'string'
          ? flags.depends
              .split(',')
              .map((v) => Number(v.trim()))
              .filter((n) => Number.isSafeInteger(n) && n > 0)
          : undefined;
        const task = repo.addTask(positional[2], {
          priority: (flags.priority as Priority) ?? 'P1',
          milestoneId: typeof flags.milestone === 'string' ? flags.milestone : null,
          dependsOn,
        });
        process.stdout.write(JSON.stringify(task, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'sync': {
      const modeRaw = positional[1] ?? 'both';
      if (!['to-docs', 'from-docs', 'both'].includes(modeRaw)) {
        process.stderr.write('Usage: tmpa sync [to-docs|from-docs|both] [--docs-dir DIR] [--json]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const docsDir = typeof flags['docs-dir'] === 'string' ? resolve(cwd, flags['docs-dir']) : undefined;
      const repo = HubRepository.open(root);
      try {
        const payload =
          modeRaw === 'to-docs'
            ? { mode: modeRaw, toDocs: syncPlanToRepoDocs(repo, docsDir) }
            : modeRaw === 'from-docs'
              ? { mode: modeRaw, fromDocs: syncRepoDocsToHub(repo, docsDir) }
              : { mode: modeRaw, fromDocs: syncRepoDocsToHub(repo, docsDir), toDocs: syncPlanToRepoDocs(repo, docsDir) };
        if (asJson) {
          process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
        } else {
          process.stdout.write(JSON.stringify(payload) + '\n');
        }
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'dispatch': {
      const [, agent, taskStr, ...rest] = positional;
      if (!agent || !taskStr || rest.length === 0) {
        process.stderr.write('Usage: tmpa dispatch <agent> <taskId> <message>\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const team = repo.getTeam();
        const lead = team.orchestrator?.name ?? 'lead';
        const taskId = Number(taskStr);
        const res = repo.recordEvent({
          who: lead,
          kind: 'dispatch',
          to: agent,
          task: taskId,
          text: rest.join(' '),
        });
        const worktree = provisionTaskWorktreeForDispatch(repo, taskId, agent, { env });
        // Wake the worker's runtime pane (herdr/tmux/orca/headless), mirroring MCP tmpa_dispatch.
        const wake = flags['no-prompt']
          ? { prompted: false }
          : await promptMemberForDispatch(repo, {
              taskId,
              to: agent,
              message: rest.join(' '),
              worktree,
              adapter: resolveMemberRuntimeAdapter(repo, agent, env),
              env,
            });
        const out = {
          ...res,
          ...(worktree.ok ? { worktree } : {}),
          panePrompted: wake.prompted,
          ...(wake.error ? { panePromptError: wake.error } : {}),
        };
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'event': {
      const [, kind, ...rest] = positional;
      if (!kind) {
        process.stderr.write('Usage: tmpa event <kind> <text> [--task N] [--who NAME]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const res = repo.recordEvent({
          kind: kind as EventKind,
          who: typeof flags.who === 'string' ? flags.who : 'user',
          text: rest.join(' '),
          task: typeof flags.task === 'string' ? Number(flags.task) : null,
          file: typeof flags.file === 'string' ? flags.file : null,
        });
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'verify': {
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (positional[1] === 'list' || !positional[1]) {
          process.stdout.write(JSON.stringify(repo.listVerifyQueue('pending'), null, 2) + '\n');
          return 0;
        }
        const id = Number(positional[1]);
        const decision = positional[2] as 'pass' | 'reject' | 'skip';
        if (!Number.isSafeInteger(id) || !['pass', 'reject', 'skip'].includes(decision)) {
          process.stderr.write('Usage: tmpa verify <id> <pass|reject|skip> [--note TEXT]\n');
          return 1;
        }
        const out = verifyAndMergeTask(
          repo,
          {
            id,
            decision,
            note: typeof flags.note === 'string' ? flags.note : undefined,
          },
          { env },
        );
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'import': {
      const target = positional[1];
      if (!target) {
        process.stderr.write('Usage: tmpa import <path|github> [--type bundle|md|legacy|github] [--dry-run]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const type = String(flags.type ?? (target === 'github' ? 'github' : target.endsWith('.md') ? 'md' : target.endsWith('.json') ? 'bundle' : 'legacy'));
      let bundle: unknown;
      if (type === 'github') {
        bundle = await importGithubIssues(root, { env });
      } else if (type === 'md') {
        bundle = scanMarkdownChecklist(resolve(cwd, target), { root });
      } else if (type === 'legacy') {
        bundle = importLegacyTpmaDir(resolve(cwd, target));
      } else {
        bundle = JSON.parse(readFileSync(resolve(cwd, target), 'utf8'));
      }
      const repo = HubRepository.open(root);
      try {
        const summary = applyImportBundle(repo, bundle, { dryRun: Boolean(flags['dry-run']) });
        process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'export': {
      if (positional[1] !== 'md') {
        process.stderr.write('Usage: tmpa export md [--out-dir DIR]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        const outDir = typeof flags['out-dir'] === 'string' ? resolve(cwd, flags['out-dir']) : root;
        const bundle = exportMarkdownBundle(repo.getProjectState(), repo.readEvents(0, 500).items);
        writeFileSync(join(outDir, 'ROADMAP.md'), bundle.roadmapMd, 'utf8');
        writeFileSync(join(outDir, 'REPORT.md'), bundle.reportMd, 'utf8');
        process.stdout.write(`Exported ROADMAP.md and REPORT.md to ${outDir}\n`);
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'issue': {
      const sub = positional[1];
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (!sub || sub === 'list') {
          let items = repo.listIssues();
          if (flags.open) items = items.filter((i) => !i.closed);
          else if (flags.closed) items = items.filter((i) => i.closed);
          if (asJson) {
            process.stdout.write(JSON.stringify({ items }, null, 2) + '\n');
          } else {
            for (const it of items) {
              process.stdout.write(
                `${it.id} [${it.severity}] (${it.closed ? 'closed' : it.status}) ${it.title}${it.kbDocId ? ` -> ${it.kbDocId}` : ''}\n`,
              );
            }
          }
          return 0;
        }
        if (sub === 'add') {
          const title = positional.slice(2).join(' ').trim();
          if (!title) {
            process.stderr.write('Usage: tmpa issue add <title> [--severity ...] [--group ...] [--owner ...] [--task N]\n');
            return 1;
          }
          const issue = repo.upsertIssue({
            id: typeof flags.id === 'string' ? flags.id : undefined,
            title,
            severity: (typeof flags.severity === 'string' ? flags.severity : 'medium') as IssueRecord['severity'],
            group: typeof flags.group === 'string' ? flags.group : 'General',
            owner: typeof flags.owner === 'string' ? flags.owner : null,
            milestone: typeof flags.milestone === 'string' ? flags.milestone : null,
            taskId: typeof flags.task === 'string' ? Number(flags.task) : null,
            foundAt: typeof flags['found-at'] === 'string' ? flags['found-at'] : undefined,
            rootCause: typeof flags['root-cause'] === 'string' ? flags['root-cause'] : null,
            refs: typeof flags.refs === 'string' ? flags.refs.split(',').map((s) => s.trim()).filter(Boolean) : [],
          });
          process.stdout.write(JSON.stringify(issue, null, 2) + '\n');
          return 0;
        }
        if (sub === 'resolve') {
          const id = positional[2];
          const rootCause = typeof flags['root-cause'] === 'string' ? flags['root-cause'] : '';
          const resolution = typeof flags.resolution === 'string' ? flags.resolution : '';
          const effect = typeof flags.effect === 'string' ? flags.effect : '';
          if (!id || !rootCause || !resolution || !effect) {
            process.stderr.write(
              'Usage: tmpa issue resolve <id> --root-cause TEXT --resolution TEXT --effect TEXT [--refs a,b] [--tags t1,t2] [--no-kb]\n',
            );
            return 1;
          }
          const res = repo.resolveIssue({
            id,
            rootCause,
            resolution,
            effect,
            owner: typeof flags.owner === 'string' ? flags.owner : undefined,
            refs: typeof flags.refs === 'string' ? flags.refs.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            tags: typeof flags.tags === 'string' ? flags.tags.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            promoteToKb: !flags['no-kb'],
          });
          process.stdout.write(JSON.stringify(res, null, 2) + '\n');
          return 0;
        }
        process.stderr.write(`Unknown issue subcommand: ${sub}\n`);
        return 1;
      } finally {
        repo.close();
      }
    }

    case 'kb': {
      const sub = positional[1];
      if (sub && sub !== 'list') {
        process.stderr.write('Usage: tmpa kb list [--kind KIND] [--query TEXT] [--json]\n');
        return 1;
      }
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        let docs = repo.listKbDocs();
        if (typeof flags.kind === 'string') {
          const kind = flags.kind as KbDocRecord['kind'];
          docs = docs.filter((d) => d.kind === kind);
        }
        if (typeof flags.query === 'string' && flags.query.trim()) {
          const q = flags.query.trim().toLowerCase();
          docs = docs.filter((d) =>
            `${d.id} ${d.title} ${d.path} ${d.summary} ${d.tags.join(' ')}`.toLowerCase().includes(q),
          );
        }
        if (asJson) {
          process.stdout.write(JSON.stringify({ docs }, null, 2) + '\n');
        } else {
          for (const d of docs) {
            process.stdout.write(`${d.id} [${d.kind}] ${d.title} (${d.path})\n`);
          }
        }
      } finally {
        repo.close();
      }
      return 0;
    }

    case 'prototype': {
      const sub = positional[1] ?? 'list';
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (sub === 'register') {
          const title = typeof flags.title === 'string' ? flags.title.trim() : '';
          const filePath = typeof flags.file === 'string' ? flags.file.trim() : '';
          if (!title || !filePath) {
            process.stderr.write(
              'Usage: tmpa prototype register --title "Title" --file /path/to/confirm.html [--author pane] [--id ID] [--summary TEXT] [--reset] [--json]\n',
            );
            return 1;
          }
          const review = repo.upsertPrototypeReview({
            id: typeof flags.id === 'string' ? flags.id : undefined,
            title,
            author: typeof flags.author === 'string' ? flags.author : '',
            filePath,
            summary: typeof flags.summary === 'string' ? flags.summary : '',
            resetReview: flags.reset === true,
          });
          if (asJson) {
            process.stdout.write(JSON.stringify({ review }, null, 2) + '\n');
          } else {
            process.stdout.write(`Registered prototype review ${review.id} (${review.status}): ${review.title}\n`);
          }
          return 0;
        }
        if (sub === 'show') {
          const target = positional[2] ?? (typeof flags.id === 'string' ? flags.id : typeof flags.file === 'string' ? flags.file : '');
          if (!target) {
            process.stderr.write('Usage: tmpa prototype show <id-or-filename> [--json]\n');
            return 1;
          }
          const review = repo.findPrototypeReviewByIdOrFile(target);
          if (!review) {
            process.stderr.write(`Prototype review not found: ${target}\n`);
            return 1;
          }
          if (asJson) {
            process.stdout.write(JSON.stringify({ review }, null, 2) + '\n');
          } else {
            process.stdout.write(`${review.id} [${review.status}] ${review.title} (${review.filePath})\n`);
            if (review.overallNote) process.stdout.write(`  Overall: ${review.overallNote}\n`);
            for (const b of review.blockNotes) {
              process.stdout.write(
                `  - ${b.blockId} (${b.blockTitle}): ${b.decision === 'comment' ? '要改' : '照建议'}${b.note ? ` — ${b.note}` : ''}\n`,
              );
            }
          }
          return 0;
        }
        if (sub === 'pull') {
          const items = repo.listUndeliveredPrototypeReviews();
          if (asJson) {
            process.stdout.write(JSON.stringify({ items, count: items.length }, null, 2) + '\n');
          } else if (items.length === 0) {
            process.stdout.write('No undelivered prototype reviews.\n');
          } else {
            for (const r of items) {
              const chg = r.blockNotes.filter((b) => b.decision === 'comment').length;
              process.stdout.write(
                `${r.id} [${r.status}]${chg > 0 ? ` (${chg} changes)` : ''} ${r.title} (${r.author || '—'})\n`,
              );
              if (r.overallNote) process.stdout.write(`  Overall: ${r.overallNote}\n`);
            }
          }
          return 0;
        }
        if (sub === 'ack') {
          const target =
            positional[2] ??
            (typeof flags.id === 'string' ? flags.id : typeof flags.file === 'string' ? flags.file : '');
          if (!target) {
            process.stderr.write(
              'Usage: tmpa prototype ack <id-or-filename> [--to <panel>] [--note "..."] [--by <actor>] [--json]\n',
            );
            return 1;
          }
          const forwardedTo = typeof flags.to === 'string' ? flags.to : typeof flags.forwardedTo === 'string' ? flags.forwardedTo : null;
          const note = typeof flags.note === 'string' ? flags.note : '';
          const by = typeof flags.by === 'string' ? flags.by : 'lead';
          const ackRes = repo.acknowledgePrototypeReview({ idOrFile: target, forwardedTo, note, by });
          if (asJson) {
            process.stdout.write(JSON.stringify(ackRes, null, 2) + '\n');
          } else {
            const label = ackRes.review.deliveredTo ? `forwarded -> @${ackRes.review.deliveredTo}` : 'acknowledged';
            process.stdout.write(`Updated ${ackRes.review.id}: ${label}\n`);
          }
          return 0;
        }
        if (sub === 'list') {
          let items = repo.listPrototypeReviews();
          if (typeof flags.status === 'string') {
            items = items.filter((r) => r.status === flags.status);
          }
          if (asJson) {
            process.stdout.write(JSON.stringify({ items }, null, 2) + '\n');
          } else {
            for (const r of items) {
              const deliv =
                r.deliveryStatus === 'forwarded' && r.deliveredTo
                  ? ` -> @${r.deliveredTo}`
                  : r.deliveryStatus === 'acknowledged'
                  ? ' [acked]'
                  : r.status !== 'pending'
                  ? ' [undelivered]'
                  : '';
              process.stdout.write(`${r.id} [${r.status}${deliv}] ${r.title} (${r.author || '—'}) ${r.filePath}\n`);
            }
          }
          return 0;
        }
        process.stderr.write('Usage: tmpa prototype <list|show|register|pull|ack> ...\n');
        return 1;
      } finally {
        repo.close();
      }
    }

    case 'inbox': {
      const sub = positional[1] ?? 'pull';
      const root = requireRoot(cwd);
      const repo = HubRepository.open(root);
      try {
        if (sub === 'pull') {
          const limit = typeof flags.limit === 'string' ? Number(flags.limit) : 20;
          const claim = flags.claim === true;
          const claimBy = typeof flags.by === 'string' ? flags.by : 'lead';
          const items = repo.pullOrchestratorInbox({ limit: Number.isFinite(limit) ? limit : 20, claim, claimBy });
          if (asJson) {
            process.stdout.write(JSON.stringify({ items, count: items.length }, null, 2) + '\n');
          } else if (items.length === 0) {
            process.stdout.write('No pending orchestrator inbox items.\n');
          } else {
            for (const item of items) {
              process.stdout.write(`#${item.id} [${item.source}] (${item.fromActor}) ${item.text}\n`);
            }
          }
          return 0;
        }
        if (sub === 'reply') {
          const id = Number(positional[2] ?? flags.id);
          const replyText = typeof flags.text === 'string' ? flags.text.trim() : '';
          if (!Number.isSafeInteger(id) || !replyText) {
            process.stderr.write('Usage: tmpa inbox reply <id> --text "..." [--by <actor>] [--json]\n');
            return 1;
          }
          const resReply = repo.replyOrchestratorInbox({
            id,
            replyText,
            repliedBy: typeof flags.by === 'string' ? flags.by : 'lead',
          });
          if (asJson) {
            process.stdout.write(JSON.stringify(resReply, null, 2) + '\n');
          } else {
            process.stdout.write(`Replied to inbox #${resReply.item.id}\n`);
          }
          return 0;
        }
        process.stderr.write('Usage: tmpa inbox <pull|reply> ...\n');
        return 1;
      } finally {
        repo.close();
      }
    }

    default:
      process.stderr.write(`Unknown command: ${cmd}\n`);
      printHelp();
      return 1;
  }
}
