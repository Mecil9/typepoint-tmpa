import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { detectInstalledAgents, executableExists } from '../runtime/agents.js';
import { OrcaAdapter } from '../runtime/orca.js';
import type { AgentKind, Language } from '../types.js';

export const MIN_NODE_MAJOR = 22;
export const MIN_NODE_MINOR = 13;

export interface DoctorReport {
  ok: boolean;
  node: {
    version: string;
    supported: boolean;
    required: string;
  };
  git: {
    available: boolean;
    isRepo: boolean;
    root: string | null;
    hasCommits: boolean;
    branch: string | null;
    worktreeReady: boolean;
    initializedEmptyCommit: boolean;
  };
  agents: Array<{ kind: AgentKind; found: boolean; binary: string | null }>;
  multiplexers: {
    herdr: boolean;
    tmux: boolean;
    orca: boolean;
  };
  hosts: {
    workbuddy: boolean;
    /** tmpa itself runs inside an Orca terminal or chat (ORCA_TERMINAL_HANDLE / ORCA_AGENT_SESSION_ID). */
    orca: boolean;
  };
  recommendations: {
    recommendedRuntime: 'headless' | 'herdr' | 'tmux' | 'orca' | 'mcp';
    singleModelFallback: boolean;
    maxConcurrentWorkers: number;
  };
  warnings: string[];
  nextActions: string[];
}

export function parseNodeVersion(version: string): { major: number; minor: number; patch: number } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function isNodeVersionSupported(version: string): boolean {
  const parsed = parseNodeVersion(version);
  if (!parsed) return false;
  if (parsed.major > MIN_NODE_MAJOR) return true;
  if (parsed.major < MIN_NODE_MAJOR) return false;
  return parsed.minor >= MIN_NODE_MINOR;
}

function execGit(args: string[], cwd: string, env: NodeJS.ProcessEnv): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return null;
  }
}

export function runDoctor(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  nodeVersion?: string;
  fixEmptyGit?: boolean;
} = {}): DoctorReport {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const version = options.nodeVersion ?? process.version;
  const nodeSupported = isNodeVersionSupported(version);

  const gitAvailable = execGit(['--version'], cwd, env) !== null;
  let isRepo = gitAvailable && execGit(['rev-parse', '--is-inside-work-tree'], cwd, env) === 'true';
  let gitRoot = isRepo ? execGit(['rev-parse', '--show-toplevel'], cwd, env) : null;
  let hasCommits = isRepo && execGit(['rev-parse', '--verify', 'HEAD'], cwd, env) !== null;
  let branch = hasCommits ? execGit(['symbolic-ref', '--short', 'HEAD'], cwd, env) ?? 'HEAD' : null;
  let initializedEmptyCommit = false;

  if (options.fixEmptyGit && gitAvailable && !hasCommits) {
    if (!isRepo) {
      if (execGit(['init'], cwd, env) !== null) {
        isRepo = true;
        gitRoot = execGit(['rev-parse', '--show-toplevel'], cwd, env) ?? cwd;
      }
    }
    if (isRepo) {
      const committed = execGit(
        [
          '-c',
          'user.name=tmpa',
          '-c',
          'user.email=tmpa@local',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=/dev/null',
          'commit',
          '--allow-empty',
          '-m',
          'chore: initial baseline commit for tmpa',
        ],
        cwd,
        env,
      );
      if (committed !== null) {
        initializedEmptyCommit = true;
        hasCommits = execGit(['rev-parse', '--verify', 'HEAD'], cwd, env) !== null;
        branch = hasCommits ? execGit(['symbolic-ref', '--short', 'HEAD'], cwd, env) ?? 'HEAD' : null;
      }
    }
  }

  const worktreeReady = gitAvailable && isRepo && hasCommits;
  const agents = detectInstalledAgents(env);
  const installedCount = agents.filter((a) => a.found).length;
  const herdr = executableExists('herdr', env);
  const tmux = executableExists('tmux', env);
  const orcaAdapter = new OrcaAdapter();
  const orca = orcaAdapter.isAvailable(env);
  const inOrca = orcaAdapter.inSession(env);
  const inHerdr = env.HERDR_ENV === '1';
  const homeDir = env.HOME || homedir();
  const workbuddy = executableExists('workbuddy', env) || existsSync(join(homeDir, '.workbuddy'));

  // An active multiplexer session wins (herdr, then Orca), then an installed herdr, then headless CLIs.
  const recommendedRuntime: DoctorReport['recommendations']['recommendedRuntime'] =
    inHerdr && herdr
      ? 'herdr'
      : inOrca && orca
        ? 'orca'
        : herdr
          ? 'herdr'
          : installedCount > 0
            ? 'headless'
            : 'mcp';
  const singleModelFallback = installedCount === 1;
  const maxConcurrentWorkers = 3;

  const warnings: string[] = [];
  const nextActions: string[] = [];

  if (!nodeSupported) {
    warnings.push(`Node.js ${version} is below required >=${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0 (built-in node:sqlite required).`);
    nextActions.push(`Upgrade Node.js to >=${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0.`);
  }
  if (!gitAvailable) {
    warnings.push('git executable not found in PATH; task-level worktree isolation is unavailable.');
    nextActions.push('Install Git before running parallel isolated worker tasks.');
  } else if (!isRepo || !hasCommits) {
    warnings.push('Directory is missing a Git repository or initial HEAD commit (worktreeReady=false).');
    nextActions.push('Ask the user for confirmation, then run `tmpa doctor --fix-empty-git` (or tmpa_doctor fixEmptyGit=true) to create an empty baseline commit.');
  }
  if (installedCount === 0) {
    warnings.push('No external model CLIs detected in PATH; host MCP subagent mode remains available.');
    nextActions.push('Use host subagents via `mcp` runtime or install at least one CLI (claude/codex/gemini/deepseek).');
  } else if (singleModelFallback) {
    const onlyCli = agents.find((a) => a.found)?.kind ?? 'cli';
    warnings.push(`Only one model CLI (${onlyCli}) detected; single-model multi-role isolation will be enabled.`);
  }
  if (!herdr && !tmux && !orca) {
    nextActions.push('No terminal multiplexer installed; defaulting cleanly to zero-dependency headless/mcp execution.');
  }
  if (inOrca && !orca) {
    warnings.push('Running inside Orca but the `orca` CLI was not found on PATH (or ORCA_CLI_COMMAND); the orca runtime is unavailable.');
  } else if (recommendedRuntime === 'orca') {
    nextActions.push('Running inside Orca: use `tmpa init --runtime orca` so workers open as Orca agent tabs (`orca agent launch`).');
  }

  return {
    ok: nodeSupported && gitAvailable,
    node: {
      version,
      supported: nodeSupported,
      required: `>=${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0`,
    },
    git: {
      available: gitAvailable,
      isRepo,
      root: gitRoot,
      hasCommits,
      branch,
      worktreeReady,
      initializedEmptyCommit,
    },
    agents,
    multiplexers: { herdr, tmux, orca },
    hosts: { workbuddy, orca: inOrca },
    recommendations: {
      recommendedRuntime,
      singleModelFallback,
      maxConcurrentWorkers,
    },
    warnings,
    nextActions,
  };
}

export function formatDoctorReport(report: DoctorReport, lang: Language = 'en'): string {
  const installed = report.agents.filter((a) => a.found).map((a) => a.kind);
  if (lang === 'zh') {
    const lines = [
      `TypePoint Multi-Agents 环境体检 (${report.ok ? '就绪' : '需处理'})`,
      `- Node.js: ${report.node.version} (${report.node.supported ? '符合' : `需要 ${report.node.required}`})`,
      `- Git: ${report.git.worktreeReady ? `已就绪 (分支 ${report.git.branch})` : report.git.available ? '未建仓或无初始提交（需确认建基线）' : '未检测到 git'}`,
      `- 模型 CLI: ${installed.length > 0 ? installed.join(', ') : '未检测到独立 CLI（将使用宿主 mcp 模式）'}`,
      `- 终端复用器: herdr=${report.multiplexers.herdr ? '是' : '否'}, tmux=${report.multiplexers.tmux ? '是' : '否'}, orca=${report.multiplexers.orca ? (report.hosts.orca ? '是（当前在 Orca 会话内）' : '是') : '否'}`,
      `- 推荐底座: ${report.recommendations.recommendedRuntime} (并发上限=${report.recommendations.maxConcurrentWorkers}${report.recommendations.singleModelFallback ? ', 单模型多角色隔离' : ''})`,
    ];
    if (report.nextActions.length > 0) {
      lines.push(`- 建议动作: ${report.nextActions.join(' | ')}`);
    }
    return lines.join('\n') + '\n';
  }

  const lines = [
    `TypePoint Multi-Agents Doctor (${report.ok ? 'OK' : 'ACTION REQUIRED'})`,
    `- Node.js: ${report.node.version} (${report.node.supported ? 'supported' : `requires ${report.node.required}`})`,
    `- Git: ${report.git.worktreeReady ? `ready (${report.git.branch})` : report.git.available ? 'missing repo or initial commit' : 'git unavailable'}`,
    `- Model CLIs: ${installed.length > 0 ? installed.join(', ') : 'none detected (host mcp mode available)'}`,
    `- Multiplexers: herdr=${report.multiplexers.herdr}, tmux=${report.multiplexers.tmux}, orca=${report.multiplexers.orca}${report.hosts.orca ? ' (inside Orca session)' : ''}`,
    `- Recommended runtime: ${report.recommendations.recommendedRuntime} (maxConcurrentWorkers=${report.recommendations.maxConcurrentWorkers}${report.recommendations.singleModelFallback ? ', single-model multi-role fallback' : ''})`,
  ];
  if (report.nextActions.length > 0) {
    lines.push(`- Next actions: ${report.nextActions.join(' | ')}`);
  }
  return lines.join('\n') + '\n';
}
