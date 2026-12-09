import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Agent, AgentKind, Language } from '../types.js';

export const AGENT_KINDS = Object.freeze([
  'claude',
  'codex',
  'deepseek',
  'gemini',
  'pi',
  'opencode',
  'antigravity',
  'agy',
] as const);

interface AgentSpec {
  binaries: readonly string[];
  modelFlag: string | null;
  autoArgs: readonly string[] | null;
}

const SPECS: Record<AgentKind, AgentSpec> = {
  claude: {
    binaries: ['claude'],
    modelFlag: '--model',
    autoArgs: ['--permission-mode', 'auto'],
  },
  codex: {
    binaries: ['codex'],
    modelFlag: '--model',
    autoArgs: ['--approve-for-me'],
  },
  deepseek: {
    binaries: ['deepseek', 'dsh'],
    modelFlag: '--model',
    autoArgs: null,
  },
  gemini: {
    binaries: ['gemini'],
    modelFlag: '--model',
    autoArgs: ['--approval-mode', 'auto_edit'],
  },
  pi: {
    binaries: ['pi'],
    modelFlag: '--model',
    autoArgs: null,
  },
  opencode: {
    binaries: ['opencode'],
    modelFlag: '--model',
    autoArgs: ['--auto'],
  },
  antigravity: {
    binaries: ['agy', 'antigravity'],
    modelFlag: '--model',
    autoArgs: null,
  },
  agy: {
    binaries: ['agy', 'antigravity'],
    modelFlag: '--model',
    autoArgs: null,
  },
  grok: {
    binaries: ['grok'],
    modelFlag: '--model',
    autoArgs: null,
  },
};

export class UnsupportedAgentFeature extends Error {
  readonly code = 'unsupported';

  constructor(kind: string, feature: string) {
    super(`Unsupported ${feature} for ${kind}`);
    this.name = 'UnsupportedAgentFeature';
  }
}

export function withStandardUserPath(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  if (!env.HOME || dirs.length === 0) {
    return env;
  }
  const extraDirs = [
    join(env.HOME, '.local', 'bin'),
    join(env.HOME, '.npm-global', 'bin'),
    ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
  ];
  const merged = [...dirs];
  for (const dir of extraDirs) {
    if (!merged.includes(dir)) {
      merged.push(dir);
    }
  }
  return { ...env, PATH: merged.join(delimiter) };
}

function searchDirsForBinary(dirs: readonly string[], name: string): string | null {
  for (const dir of dirs) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) {
        return file;
      }
    } catch {
      // ignore non-existent or non-executable entries
    }
  }
  return null;
}

export function resolveExecutablePath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return searchDirsForBinary(dirs, name);
}

export function executableExists(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveExecutablePath(name, env) !== null;
}

export function resolveAgentBinary(kind: AgentKind, env: NodeJS.ProcessEnv = process.env): string | null {
  const spec = SPECS[kind];
  if (!spec) return null;
  for (const bin of spec.binaries) {
    if (executableExists(bin, env)) return bin;
  }
  return null;
}

export function resolveAgentBinaryPath(kind: AgentKind, env: NodeJS.ProcessEnv = process.env): string | null {
  const spec = SPECS[kind];
  if (!spec) return null;
  const baseDirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const dirs = [...baseDirs];
  if (env.HOME && baseDirs.length > 0) {
    for (const extra of [join(env.HOME, '.local', 'bin'), join(env.HOME, '.npm-global', 'bin')]) {
      if (!dirs.includes(extra)) dirs.push(extra);
    }
  }
  for (const bin of spec.binaries) {
    const full = searchDirsForBinary(dirs, bin);
    if (full) return full;
  }
  return null;
}

export function detectInstalledAgents(
  env: NodeJS.ProcessEnv = process.env,
): Array<{ kind: AgentKind; found: boolean; binary: string | null }> {
  return AGENT_KINDS.map((kind) => {
    const binary = resolveAgentBinary(kind, env);
    return { kind, found: binary !== null, binary };
  });
}

export function agentLaunchArgs(agent: Pick<Agent, 'kind' | 'model' | 'permission'>): string[] {
  const spec = SPECS[agent.kind];
  if (!spec) throw new UnsupportedAgentFeature(agent.kind, 'agent kind');
  const args: string[] = [];
  if (agent.model !== null) {
    if (spec.modelFlag === null) throw new UnsupportedAgentFeature(agent.kind, 'model selection');
    args.push(spec.modelFlag, agent.model);
  }
  if (agent.permission === 'auto') {
    if (spec.autoArgs === null) throw new UnsupportedAgentFeature(agent.kind, 'auto approval');
    args.push(...spec.autoArgs);
  }
  return args;
}

export function shellQuoteArg(value: string): string {
  if (/^[\w@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function buildShellLaunchCommand(
  kind: AgentKind,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const bin = resolveAgentBinary(kind, env) ?? SPECS[kind].binaries[0];
  return [bin, ...args].map(shellQuoteArg).join(' ');
}

export interface HeadlessInvocation {
  command: string;
  args: string[];
  envPatch: Record<string, string>;
}

export function buildHeadlessInvocation(
  agent: Pick<Agent, 'name' | 'role' | 'kind' | 'model' | 'permission' | 'review'>,
  prompt: string,
  options: { env?: NodeJS.ProcessEnv; sessionId?: string } = {},
): HeadlessInvocation {
  const env = options.env ?? process.env;
  const command = resolveAgentBinaryPath(agent.kind, env) ?? SPECS[agent.kind].binaries[0];
  const launchArgs = agentLaunchArgs(agent);
  let args: string[];

  switch (agent.kind) {
    case 'claude':
      args = [...launchArgs, '-p', prompt, '--output-format', 'text'];
      break;
    case 'codex':
      args = ['exec', ...launchArgs, prompt];
      break;
    case 'opencode':
      args = ['run', ...launchArgs, prompt];
      break;
    case 'gemini':
    case 'deepseek':
    case 'pi':
    case 'antigravity':
    case 'agy':
    case 'grok':
      args = [...launchArgs, '-p', prompt];
      break;
  }

  const augmentedPath = withStandardUserPath(env).PATH;
  return {
    command,
    args,
    envPatch: {
      TMPA_AGENT_NAME: agent.name,
      TMPA_AGENT_ROLE: agent.role,
      TMPA_AGENT_REVIEW: agent.review ? '1' : '0',
      TMPA_SESSION_ID: options.sessionId ?? `${agent.name}-session`,
      CI: '1',
      ...(augmentedPath ? { PATH: augmentedPath } : {}),
    },
  };
}

const ALWAYS_INTERACTIVE_BLOCK_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /do you trust|trust this (folder|directory|workspace)/i, reason: 'Interactive workspace trust confirmation required' },
  { pattern: /proceed\?\s*\[[yY]\/[nN]\]|continue\?\s*\[[yY]\/[nN]\]/, reason: 'Interactive y/N confirmation prompt detected' },
  { pattern: /press enter to continue|waiting for human input/i, reason: 'CLI waiting for interactive confirmation' },
];

const CREDENTIAL_BLOCK_PATTERNS: ReadonlyArray<{ pattern: RegExp; reason: string }> = [
  { pattern: /please log\s*in|sign in to continue|login required|run .*login/i, reason: 'CLI login required' },
  { pattern: /authentication required|invalid api key|missing api key|api key not set|unauthorized\b/i, reason: 'Missing or invalid CLI credentials' },
];

const OPTIONAL_MCP_HINT_PATTERN = /\bmcp\b|mcp\.|mcp[_-](?:server|client)/i;

export function detectInteractiveBlock(output: string): string | null {
  if (!output) return null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    for (const entry of ALWAYS_INTERACTIVE_BLOCK_PATTERNS) {
      if (entry.pattern.test(line)) {
        return entry.reason;
      }
    }
    if (OPTIONAL_MCP_HINT_PATTERN.test(line)) {
      continue;
    }
    for (const entry of CREDENTIAL_BLOCK_PATTERNS) {
      if (entry.pattern.test(line)) {
        return entry.reason;
      }
    }
  }
  return null;
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

export function buildRoleIsolationPrompt(
  member: Agent,
  orchestratorName: string,
  options: { singleModelMode?: boolean; sessionId?: string; lang?: Language } = {},
): string {
  const lines: string[] = [];
  if (options.lang === 'zh') {
    lines.push(
      `你是 "${member.name}"（角色：${member.role}，会话：${options.sessionId ?? member.session ?? member.name}），隶属于总控 "${orchestratorName}" 统筹的 TypePoint Multi-Agents 团队。`,
    );
    lines.push(
      member.review
        ? '你是独立审查角色：开始审查前通过 tmpa_event(review, "begin review") 认领，结论必须以 "pass: ..." 或 "fail: ..." 开头；严禁自审自己开发的代码。'
        : '你负责开发执行：领单后先上报 start，关键进展上报 progress，完成后上报 deliver；不得替自己执行 review/accept。',
    );
    if (options.singleModelMode) {
      lines.push(
        '【单模型多角色上下文隔离】即使其他岗位与你使用同一底层模型家族，也必须严格以当前独立角色与会话边界思考与工作，不得假设或复用其他岗位的隐式上下文。',
      );
    }
    lines.push('如遇登录过期、缺少 API Key、信任确认或需求阻塞，立即通过 blocked 上报并等待人工决策，禁止绕过安全检查。');
  } else {
    lines.push(
      `You are "${member.name}" (role: ${member.role}, session: ${options.sessionId ?? member.session ?? member.name}) in a TypePoint Multi-Agents team orchestrated by "${orchestratorName}".`,
    );
    lines.push(
      member.review
        ? 'You are an independent reviewer: call tmpa_event(review, "begin review") before inspecting, then tmpa_event(review, "pass: ..." | "fail: ..."). Never review your own implementation.'
        : 'Wait for dispatched tasks, report start/progress/deliver via tmpa_event (or `tmpa event ...`), and never review your own work.',
    );
    if (options.singleModelMode) {
      lines.push(
        '[Single-Model Multi-Role Isolation] Treat this session as an independent persona isolated from other roles running on the same model family; do not assume prior context from other roles.',
      );
    }
    lines.push('Report blocked immediately when waiting for user action, trust confirmation, or missing credentials.');
  }
  return lines.join(' ');
}
