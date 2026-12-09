import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { t } from '../core/i18n.js';
import { AGENT_KINDS, executableExists } from '../runtime/agents.js';
import type { AgentKind, Language } from '../types.js';

export type InstallTargetKind = AgentKind | 'workbuddy' | 'tmpa-grill';
type InstallStatus = 'installed' | 'updated' | 'skipped-foreign' | 'unsupported' | 'not-found';
type UninstallStatus = 'removed' | 'skipped-foreign' | 'unsupported' | 'not-found';

export interface InstallResult {
  kind: InstallTargetKind;
  file: string | null;
  result: InstallStatus;
}

export interface UninstallResult {
  kind: InstallTargetKind;
  file: string | null;
  result: UninstallStatus;
}

export interface McpInstallResult {
  target: string;
  file: string;
  result: 'configured' | 'updated' | 'not-found' | 'error';
  detail?: string;
}

const ALL_TARGETS: readonly InstallTargetKind[] = Array.from(
  new Set<InstallTargetKind>([...AGENT_KINDS.filter((k) => k !== 'agy'), 'antigravity', 'workbuddy', 'tmpa-grill']),
);

export function entryFileForTarget(kind: InstallTargetKind, home: string): string | null {
  switch (kind) {
    case 'claude':
      return join(home, '.claude', 'commands', 'tmpa.md');
    case 'codex':
      return join(home, '.agents', 'skills', 'tmpa', 'SKILL.md');
    case 'antigravity':
    case 'agy':
      return join(home, '.agents', 'skills', 'tmpa-orchestrator', 'SKILL.md');
    case 'tmpa-grill':
      return join(home, '.agents', 'skills', 'tmpa-grill', 'SKILL.md');
    case 'workbuddy':
      return join(home, '.workbuddy', 'skills', 'tmpa', 'SKILL.md');
    case 'deepseek':
      return join(home, '.deepseek', 'commands', 'tmpa.md');
    case 'gemini':
      return join(home, '.gemini', 'commands', 'tmpa.md');
    case 'pi':
      return join(home, '.pi', 'agent', 'prompts', 'tmpa.md');
    case 'opencode':
      return join(home, '.config', 'opencode', 'commands', 'tmpa.md');
    default:
      return null;
  }
}

export function tmpaCommandPrefix(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TMPA_BIN?.trim()) return env.TMPA_BIN.trim();
  if (executableExists('tmpa', env)) return 'tmpa';
  const bin = fileURLToPath(new URL('../../bin/tmpa.js', import.meta.url));
  const quoted = /^[\w/.:+-]+$/.test(bin) ? bin : `'${bin.replaceAll("'", "'\\''")}'`;
  return `node ${quoted}`;
}

function statSafe(file: string) {
  try {
    return lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function ensureSafeParents(home: string, file: string, create: boolean): 'ready' | 'missing' | 'foreign' {
  const rel = relative(home, dirname(file));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return 'foreign';
  let dir = home;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    dir = join(dir, part);
    let info = statSafe(dir);
    if (!info && create) {
      try {
        mkdirSync(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      info = statSafe(dir);
    }
    if (!info) return 'missing';
    if (!info.isDirectory() || info.isSymbolicLink()) return 'foreign';
  }
  return 'ready';
}

function isManagedContent(contents: string): boolean {
  const lines = contents.split(/\r?\n/, 4);
  return (
    lines[0] === '<!-- tmpa:managed -->' ||
    (lines[0] === '---' && (lines[1] === '# tmpa:managed' || lines[2] === '# tmpa:managed'))
  );
}

function fileOwnership(file: string): 'managed' | 'missing' | 'foreign' {
  const info = statSafe(file);
  if (!info) return 'missing';
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return 'foreign';
  return isManagedContent(readFileSync(file, 'utf8')) ? 'managed' : 'foreign';
}

function atomicWrite(file: string, text: string, existing: boolean): void {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
  try {
    if (existing) renameSync(temp, file);
    else linkSync(temp, file);
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Ignore cleanup error.
    }
  }
}

function loadPlaybook(name: 'tmpa' | 'grill', lang: Language): string {
  const candidateA = new URL(`../../../commands/${name}.${lang}.md`, import.meta.url);
  const candidateB = new URL(`../../commands/${name}.${lang}.md`, import.meta.url);
  const url = existsSync(candidateA) ? candidateA : candidateB;
  return readFileSync(url, 'utf8');
}

function renderEntryContent(kind: InstallTargetKind, lang: Language, env: NodeJS.ProcessEnv): string {
  const command = tmpaCommandPrefix(env);
  const grillBody = loadPlaybook('grill', lang).replace(/\{\{tmpa\}\}/g, () => command);

  if (kind === 'tmpa-grill') {
    const desc =
      lang === 'zh'
        ? '当用户提出新需求或改变既有需求时自动启动的内置 grill-me 需求访谈与变更评审引擎。'
        : 'Built-in grill-me requirements interview and change-review skill auto-triggered when proposing or modifying requirements.';
    return `---\n# tmpa:managed\nname: tmpa-grill\ndescription: ${JSON.stringify(desc)}\n---\n${grillBody}`;
  }

  const tmpaBody = loadPlaybook('tmpa', lang).replace(/\{\{tmpa\}\}/g, () => command);
  const nameLine =
    kind === 'codex'
      ? 'name: tmpa\n'
      : kind === 'antigravity' || kind === 'agy'
      ? 'name: tmpa-orchestrator\n'
      : kind === 'workbuddy'
      ? 'name: tmpa\n'
      : '';
  return `---\n# tmpa:managed\n${nameLine}description: ${JSON.stringify(t('install.skillDescription', {}, lang))}\n---\n${tmpaBody}\n\n---\n\n${grillBody}`;
}

function isTargetAvailable(kind: InstallTargetKind, env: NodeJS.ProcessEnv, home: string): boolean {
  if (kind === 'antigravity' || kind === 'agy' || kind === 'tmpa-grill') return true;
  if (kind === 'workbuddy') return executableExists('workbuddy', env) || existsSync(join(home, '.workbuddy'));
  if (kind === 'deepseek') return executableExists('deepseek', env) || executableExists('dsh', env);
  return executableExists(kind, env);
}

export function installEntries({
  home,
  env = process.env,
  lang = 'en',
  forceAll = false,
}: {
  home: string;
  env?: NodeJS.ProcessEnv;
  lang?: Language;
  forceAll?: boolean;
}): InstallResult[] {
  if (!isAbsolute(home)) throw new TypeError('home must be an absolute path');
  const absHome = resolve(home);

  return ALL_TARGETS.map((kind): InstallResult => {
    const file = entryFileForTarget(kind, absHome);
    if (!file) return { kind, file: null, result: 'unsupported' };
    if (!forceAll && !isTargetAvailable(kind, env, absHome)) {
      return { kind, file, result: 'not-found' };
    }
    if (ensureSafeParents(absHome, file, true) !== 'ready') {
      return { kind, file, result: 'skipped-foreign' };
    }
    const prev = fileOwnership(file);
    if (prev === 'foreign') {
      return { kind, file, result: 'skipped-foreign' };
    }
    atomicWrite(file, renderEntryContent(kind, lang, env), prev === 'managed');
    return { kind, file, result: prev === 'managed' ? 'updated' : 'installed' };
  });
}

export function uninstallEntries({ home }: { home: string }): UninstallResult[] {
  if (!isAbsolute(home)) throw new TypeError('home must be an absolute path');
  const absHome = resolve(home);

  return ALL_TARGETS.map((kind): UninstallResult => {
    const file = entryFileForTarget(kind, absHome);
    if (!file) return { kind, file: null, result: 'unsupported' };
    const parent = ensureSafeParents(absHome, file, false);
    if (parent !== 'ready') {
      return { kind, file, result: parent === 'missing' ? 'not-found' : 'skipped-foreign' };
    }
    const prev = fileOwnership(file);
    if (prev !== 'managed') {
      return { kind, file, result: prev === 'missing' ? 'not-found' : 'skipped-foreign' };
    }
    unlinkSync(file);
    return { kind, file, result: 'removed' };
  });
}

export function buildMcpServerConfig(env: NodeJS.ProcessEnv = process.env): {
  command: string;
  args: string[];
} {
  const prefix = tmpaCommandPrefix(env);
  if (prefix === 'tmpa') {
    return { command: 'tmpa', args: ['mcp'] };
  }
  const bin = fileURLToPath(new URL('../../bin/tmpa.js', import.meta.url));
  return { command: 'node', args: [bin, 'mcp'] };
}

export function configureMcpConfigs({
  home,
  env = process.env,
  createMissing = false,
}: {
  home: string;
  env?: NodeJS.ProcessEnv;
  createMissing?: boolean;
}): McpInstallResult[] {
  const absHome = resolve(home);
  const entry = buildMcpServerConfig(env);
  const candidates: Array<{ target: string; file: string }> = [
    { target: 'claude', file: join(absHome, '.claude.json') },
    { target: 'cursor', file: join(absHome, '.cursor', 'mcp.json') },
    { target: 'antigravity', file: join(absHome, '.gemini', 'antigravity', 'mcp_config.json') },
    { target: 'deepseek', file: join(absHome, '.deepseek', 'mcp.json') },
    { target: 'workbuddy', file: join(absHome, '.workbuddy', 'mcp.json') },
  ];

  return candidates.map(({ target, file }) => {
    const existed = existsSync(file);
    if (!existed && !createMissing) {
      return { target, file, result: 'not-found' };
    }
    try {
      mkdirSync(dirname(file), { recursive: true });
      let data: Record<string, unknown> = {};
      if (existed) {
        copyFileSync(file, `${file}.bak`);
        data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      }
      const servers =
        data.mcpServers && typeof data.mcpServers === 'object' && !Array.isArray(data.mcpServers)
          ? { ...(data.mcpServers as Record<string, unknown>) }
          : {};
      const hadKey = Object.hasOwn(servers, 'typepoint-tmpa');
      servers['typepoint-tmpa'] = entry;
      data.mcpServers = servers;
      writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
      return { target, file, result: hadKey ? 'updated' : 'configured' };
    } catch (error) {
      return { target, file, result: 'error', detail: (error as Error).message };
    }
  });
}
