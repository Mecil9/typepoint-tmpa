import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Project, TeamState } from '../types.js';
import { projectConfigPath, rootConfigPath } from './paths.js';

export interface ProjectConfig {
  goal?: string;
  autoDispatch?: boolean;
  currentMilestone?: string;
  [key: string]: unknown;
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
  if ((ctx.project?.importSources?.length ?? 0) > 0) {
    return false;
  }
  if (ctx.team?.agents?.some((agent) => agent.createdBy !== 'tmpa')) {
    return false;
  }
  return true;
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
