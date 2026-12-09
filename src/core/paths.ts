import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const STATE_DIR = '.tmpa';
export const LEGACY_DIR = '.tpma';

export function stateDir(root: string): string {
  return join(resolve(root), STATE_DIR);
}

export function dbPath(root: string): string {
  return join(stateDir(root), 'hub.db');
}

export function attachmentsDir(root: string): string {
  return join(stateDir(root), 'attachments');
}

export function serverMetaPath(root: string): string {
  return join(stateDir(root), 'server.json');
}

export function serverLogPath(root: string): string {
  return join(stateDir(root), 'server.log');
}

export function projectConfigPath(root: string): string {
  return join(stateDir(root), 'config.json');
}

export function rootConfigPath(root: string): string {
  return join(resolve(root), 'tmpa.config.json');
}

export function worktreesDir(root: string): string {
  return join(stateDir(root), 'worktrees');
}

export function taskWorktreeDir(root: string, taskId: number): string {
  return join(worktreesDir(root), `t-${taskId}`);
}

export function taskWorktreeBranch(taskId: number): string {
  return `tmpa/t-${taskId}`;
}

export function findProjectRoot(startDir: string): string | null {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, STATE_DIR, 'hub.db')) || existsSync(join(current, LEGACY_DIR))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function ensureGitignoreEntry(root: string, entry = '.tmpa/'): boolean {
  const file = join(resolve(root), '.gitignore');
  if (!existsSync(file)) {
    writeFileSync(file, `${entry}\n`, 'utf8');
    return true;
  }
  const content = readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(entry) || lines.includes('.tmpa')) return false;
  const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  appendFileSync(file, `${prefix}${entry}\n`, 'utf8');
  return true;
}
