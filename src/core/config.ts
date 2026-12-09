import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Project, TeamState } from '../types.js';
import { projectConfigPath, rootConfigPath } from './paths.js';

export interface NamedPathConfig {
  id?: string;
  name?: string;
  label?: string;
  path: string;
}

export type PathSourceEntry = string | NamedPathConfig;

export interface ProjectSourcesConfig {
  gitRepos?: PathSourceEntry[];
  diagramDirs?: PathSourceEntry[];
  prototypeDirs?: PathSourceEntry[];
  kbRoots?: PathSourceEntry[];
  testCardDirs?: PathSourceEntry[];
}

export type HubOperationMode = 'observe' | 'orchestrate';

export interface WorkflowGatesConfig {
  prdPaths?: string[];
  archPaths?: string[];
}

export interface ProjectConfig {
  mode?: HubOperationMode;
  goal?: string;
  autoDispatch?: boolean;
  notifyOrchestratorOnReview?: boolean;
  currentMilestone?: string;
  autoDiscoverPrototypeReviews?: boolean;
  prototypeReviewPattern?: string;
  memberRoutingFile?: string;
  memberNameAliases?: Record<string, string>;
  gitRepos?: PathSourceEntry[];
  diagramDirs?: PathSourceEntry[];
  prototypeDirs?: PathSourceEntry[];
  kbRoots?: PathSourceEntry[];
  testCardDirs?: PathSourceEntry[];
  workflowGates?: WorkflowGatesConfig;
  gatePaths?: WorkflowGatesConfig;
  sources?: ProjectSourcesConfig;
  [key: string]: unknown;
}

export interface ResolvedPathSource {
  id: string;
  label: string;
  path: string;
  configuredPath: string;
  exists: boolean;
}

export interface ResolvedDiagramSource extends ResolvedPathSource {
  category: 'diagram' | 'prototype';
}

function slugifyId(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || `src-${fallbackIndex + 1}`;
}

function normalizePathEntries(
  projectRoot: string,
  entries: unknown,
  usedIds: Set<string>,
): ResolvedPathSource[] {
  if (!Array.isArray(entries)) return [];
  const seenPaths = new Set<string>();
  const out: ResolvedPathSource[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const raw = entries[i];
    let rawPath = '';
    let explicitId: string | undefined;
    let explicitLabel: string | undefined;

    if (typeof raw === 'string') {
      rawPath = raw.trim();
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      rawPath = typeof obj.path === 'string' ? obj.path.trim() : '';
      explicitId =
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : undefined;
      explicitLabel =
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : undefined;
    }

    if (!rawPath) continue;
    const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(projectRoot, rawPath);
    if (seenPaths.has(absPath)) continue;
    seenPaths.add(absPath);

    const baseName = basename(absPath) || 'root';
    const label = explicitLabel || baseName;
    let id = slugifyId(explicitId || label || baseName, out.length);
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${id}-${n}`)) n += 1;
      id = `${id}-${n}`;
    }
    usedIds.add(id);

    out.push({
      id,
      label,
      path: absPath,
      configuredPath: rawPath,
      exists: existsSync(absPath),
    });
  }

  return out;
}

/**
 * D13: Resolve configured Git repositories from project config (`gitRepos` or `sources.gitRepos`).
 * Falls back to the project root itself when none are configured.
 */
export function resolveConfiguredGitRepos(
  projectRoot: string,
  config: ProjectConfig,
): { repos: ResolvedPathSource[]; configured: boolean } {
  const rawList = config.gitRepos ?? config.sources?.gitRepos;
  const usedIds = new Set<string>();
  const resolved = normalizePathEntries(projectRoot, rawList, usedIds);
  if (resolved.length > 0) {
    return { repos: resolved, configured: true };
  }
  const absRoot = resolve(projectRoot);
  return {
    repos: [
      {
        id: 'main',
        label: basename(absRoot) || 'main',
        path: absRoot,
        configuredPath: '.',
        exists: existsSync(absRoot),
      },
    ],
    configured: false,
  };
}

/**
 * D13: Resolve configured diagram and prototype directories from project config
 * (`diagramDirs`, `prototypeDirs`, or `sources.*`).
 * Falls back to `<root>/docs` and `<root>/diagrams` when neither is configured.
 */
export function resolveConfiguredDiagramSources(
  projectRoot: string,
  config: ProjectConfig,
  extraDefaultDirs: string[] = [],
): { sources: ResolvedDiagramSource[]; configured: boolean } {
  const rawDiagrams = config.diagramDirs ?? config.sources?.diagramDirs;
  const rawProtos = config.prototypeDirs ?? config.sources?.prototypeDirs;
  const usedIds = new Set<string>();

  const diagrams = normalizePathEntries(projectRoot, rawDiagrams, usedIds).map((s) => ({
    ...s,
    category: 'diagram' as const,
  }));
  const prototypes = normalizePathEntries(projectRoot, rawProtos, usedIds).map((s) => ({
    ...s,
    category: 'prototype' as const,
  }));

  if (diagrams.length > 0 || prototypes.length > 0) {
    const extra = extraDefaultDirs
      .filter(Boolean)
      .map((dir, idx) => ({
        id: `demo-${idx + 1}`,
        label: basename(dir) || `demo-${idx + 1}`,
        path: resolve(dir),
        configuredPath: dir,
        exists: existsSync(dir),
        category: 'diagram' as const,
      }));
    return { sources: [...diagrams, ...prototypes, ...extra], configured: true };
  }

  const defaults: ResolvedDiagramSource[] = [
    {
      id: 'docs',
      label: 'docs',
      path: join(projectRoot, 'docs'),
      configuredPath: 'docs',
      exists: existsSync(join(projectRoot, 'docs')),
      category: 'diagram',
    },
    {
      id: 'diagrams',
      label: 'diagrams',
      path: join(projectRoot, 'diagrams'),
      configuredPath: 'diagrams',
      exists: existsSync(join(projectRoot, 'diagrams')),
      category: 'diagram',
    },
    ...extraDefaultDirs
      .filter(Boolean)
      .map((dir, idx) => ({
        id: `demo-${idx + 1}`,
        label: basename(dir) || `demo-${idx + 1}`,
        path: resolve(dir),
        configuredPath: dir,
        exists: existsSync(dir),
        category: 'diagram' as const,
      })),
  ];

  return { sources: defaults, configured: false };
}

/**
 * D13: Resolve configured knowledge base root directories from project config (`kbRoots` or `sources.kbRoots`).
 */
export function resolveConfiguredKbRoots(
  projectRoot: string,
  config: ProjectConfig,
): { roots: ResolvedPathSource[]; configured: boolean } {
  const rawList = config.kbRoots ?? config.sources?.kbRoots;
  const usedIds = new Set<string>();
  const resolved = normalizePathEntries(projectRoot, rawList, usedIds);
  return { roots: resolved, configured: resolved.length > 0 };
}

/**
 * Resolve optional live member routing JSON file (`memberRoutingFile` in `.tmpa/config.json`)
 * used to keep rotated agent sessions and live model labels in sync without restarting the hub.
 */
export function resolveMemberRoutingFile(
  projectRoot: string,
  config: ProjectConfig,
): string | null {
  const raw = typeof config.memberRoutingFile === 'string' ? config.memberRoutingFile.trim() : '';
  if (!raw) return null;
  return isAbsolute(raw) ? resolve(raw) : resolve(projectRoot, raw);
}

/**
 * D26: Resolve configured user test card Markdown directories (`testCardDirs` or `sources.testCardDirs`),
 * falling back to convention directory `<root>/docs/test-cards` when present.
 */
export function resolveConfiguredTestCardDirs(
  projectRoot: string,
  config: ProjectConfig,
): { dirs: ResolvedPathSource[]; configured: boolean } {
  const rawList = config.testCardDirs ?? config.sources?.testCardDirs;
  const usedIds = new Set<string>();
  const resolved = normalizePathEntries(projectRoot, rawList, usedIds);
  if (resolved.length > 0) {
    return { dirs: resolved, configured: true };
  }
  const conv = join(projectRoot, 'docs', 'test-cards');
  return {
    dirs: [
      {
        id: 'test-cards',
        label: 'docs/test-cards',
        path: conv,
        configuredPath: 'docs/test-cards',
        exists: existsSync(conv),
      },
    ],
    configured: false,
  };
}

export interface AutoDispatchContext {
  config?: ProjectConfig | null;
  project?: Pick<Project, 'importSources'> | null;
  team?: Pick<TeamState, 'agents'> | null;
}

/**
 * Determine whether automatic task dispatch and outbound runtime member prompts are enabled.
 *
 * Precedence:
 * 1. Explicit boolean `autoDispatch` in project config (`.tmpa/config.json` or `tmpa.config.json`).
 * 2. Projects attached/imported from existing repositories or external panes default to `false`.
 * 3. Fresh tmpa-native projects default to `true`.
 */
export function resolveAutoDispatch(ctx: AutoDispatchContext): boolean {
  if (typeof ctx.config?.autoDispatch === 'boolean') {
    return ctx.config.autoDispatch;
  }
  if (ctx.config?.mode === 'observe') {
    return false;
  }
  if (ctx.config?.mode === 'orchestrate') {
    return true;
  }
  if ((ctx.project?.importSources?.length ?? 0) > 0) {
    return false;
  }
  if (ctx.team?.agents?.some((agent) => agent.createdBy !== 'tmpa')) {
    return false;
  }
  return true;
}

export function resolveHubMode(ctx: AutoDispatchContext): HubOperationMode {
  if (ctx.config?.mode === 'observe' || ctx.config?.mode === 'orchestrate') {
    return ctx.config.mode;
  }
  return resolveAutoDispatch(ctx) ? 'orchestrate' : 'observe';
}

/**
 * Generic auto-detector for `tmpa init --attach <dir>` to scaffold `.tmpa/config.json`
 * for an existing project safely in `observe` mode (`autoDispatch: false`).
 */
export function detectAttachProjectSources(targetDir: string): Partial<ProjectConfig> {
  const abs = resolve(targetDir);
  const patch: Partial<ProjectConfig> = {
    mode: 'observe',
    autoDispatch: false,
  };

  if (existsSync(join(abs, '.git'))) {
    patch.gitRepos = [{ id: 'main', name: basename(abs) || 'main', path: abs }];
  }

  const pickExisting = (candidates: readonly string[]): NamedPathConfig[] => {
    const out: NamedPathConfig[] = [];
    const seen = new Set<string>();
    for (const rel of candidates) {
      const full = resolve(abs, rel);
      if (!existsSync(full) || seen.has(full)) continue;
      seen.add(full);
      out.push({ id: slugifyId(rel, out.length), label: rel, path: full });
    }
    return out;
  };

  const diagramDirs = pickExisting(['diagrams', 'docs/diagrams', 'architecture']);
  if (diagramDirs.length > 0) patch.diagramDirs = diagramDirs;

  const prototypeDirs = pickExisting(['prototypes', 'ui-prototype', 'docs/prototypes', 'mockups']);
  if (prototypeDirs.length > 0) patch.prototypeDirs = prototypeDirs;

  const kbRoots = pickExisting(['docs', 'kb', 'wiki']);
  if (kbRoots.length > 0) patch.kbRoots = kbRoots;

  const testCardDirs = pickExisting(['docs/test-cards', 'test-cards']);
  if (testCardDirs.length > 0) patch.testCardDirs = testCardDirs;

  return patch;
}

function safeReadJsonObject(filePath: string): ProjectConfig | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ProjectConfig;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Read project configuration by merging optional root `tmpa.config.json` (defaults)
 * with `.tmpa/config.json` (higher precedence).
 */
export function readProjectConfig(root: string): ProjectConfig {
  const rootCfg = safeReadJsonObject(rootConfigPath(root)) ?? {};
  const stateCfg = safeReadJsonObject(projectConfigPath(root)) ?? {};
  return { ...rootCfg, ...stateCfg };
}

/**
 * Persist project configuration patch into `.tmpa/config.json`.
 */
export function writeProjectConfig(root: string, patch: Partial<ProjectConfig>): ProjectConfig {
  const filePath = projectConfigPath(root);
  const current = safeReadJsonObject(filePath) ?? {};
  const next: ProjectConfig = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    next[k] = v;
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

/**
 * D5: Resolve configurable PRD and architecture gate file/directory paths from ProjectConfig.
 */
export function resolveWorkflowGatePaths(
  projectRoot: string,
  config?: ProjectConfig | null,
): { prdPaths: string[]; archPaths: string[]; configured: boolean } {
  const cfg = config ?? readProjectConfig(projectRoot);
  const raw = cfg.workflowGates ?? cfg.gatePaths;
  const resolveList = (list: unknown): string[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const abs = isAbsolute(item.trim()) ? resolve(item.trim()) : resolve(projectRoot, item.trim());
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push(abs);
    }
    return out;
  };
  const prdPaths = resolveList(raw?.prdPaths);
  const archPaths = resolveList(raw?.archPaths);
  return {
    prdPaths,
    archPaths,
    configured: prdPaths.length > 0 || archPaths.length > 0,
  };
}

/**
 * Persist `autoDispatch: false` into `.tmpa/config.json` when attaching/importing an existing
 * project, unless the user has already explicitly configured `autoDispatch`.
 */
export function ensureDefaultAutoDispatchDisabled(root: string): ProjectConfig {
  const current = readProjectConfig(root);
  if (typeof current.autoDispatch === 'boolean') {
    return current;
  }
  return writeProjectConfig(root, { autoDispatch: false });
}
