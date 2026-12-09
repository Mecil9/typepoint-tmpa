import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { projectConfigPath, rootConfigPath } from './paths.js';

export interface ProjectConfig {
  goal?: string;
  [key: string]: unknown;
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
