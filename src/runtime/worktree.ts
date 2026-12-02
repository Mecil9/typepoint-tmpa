import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { taskWorktreeBranch, taskWorktreeDir, worktreesDir } from '../core/paths.js';

export interface WorktreeCreateResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  path: string;
  branch: string;
  baseBranch: string;
  created: boolean;
}

export interface WorktreeStatus {
  exists: boolean;
  path: string;
  branch: string;
  headSha: string | null;
  dirtyFiles: string[];
  aheadCount: number;
  baseBranch: string | null;
}

export interface WorktreeMergeResult {
  ok: boolean;
  merged: boolean;
  skipped?: boolean;
  conflict: boolean;
  conflictFiles: string[];
  targetBranch: string;
  branch: string;
  mergeCommitSha: string | null;
  cleanedUp: boolean;
  message: string;
}

function runGit(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): { ok: true; stdout: string } | { ok: false; stderr: string; stdout: string } {
  try {
    const stdout = execFileSync('git', ['-C', cwd, ...args], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
    });
    return { ok: true, stdout };
  } catch (error) {
    const err = error as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
    return {
      ok: false,
      stderr: typeof err.stderr === 'string' ? err.stderr : Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : err.message ?? '',
      stdout: typeof err.stdout === 'string' ? err.stdout : Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : '',
    };
  }
}

export function isGitWorktreeReady(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): { ready: boolean; currentBranch: string | null; reason?: string } {
  const absRoot = resolve(repoRoot);
  if (!existsSync(absRoot)) {
    return { ready: false, currentBranch: null, reason: 'missing_root' };
  }
  const inside = runGit(absRoot, ['rev-parse', '--is-inside-work-tree'], env);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { ready: false, currentBranch: null, reason: 'not_git_repo' };
  }
  const hasHead = runGit(absRoot, ['rev-parse', '--verify', 'HEAD'], env);
  if (!hasHead.ok) {
    return { ready: false, currentBranch: null, reason: 'no_commits' };
  }
  const sym = runGit(absRoot, ['symbolic-ref', '--short', 'HEAD'], env);
  return {
    ready: true,
    currentBranch: sym.ok && sym.stdout.trim() ? sym.stdout.trim() : null,
  };
}

export function createTaskWorktree(
  repoRoot: string,
  taskId: number,
  baseBranch?: string,
  env: NodeJS.ProcessEnv = process.env,
): WorktreeCreateResult {
  const absRoot = resolve(repoRoot);
  const wtPath = taskWorktreeDir(absRoot, taskId);
  const branch = taskWorktreeBranch(taskId);
  const ready = isGitWorktreeReady(absRoot, env);

  if (!ready.ready) {
    return {
      ok: false,
      skipped: true,
      reason: ready.reason ?? 'not_git_ready',
      path: wtPath,
      branch,
      baseBranch: baseBranch ?? 'HEAD',
      created: false,
    };
  }

  const base = baseBranch?.trim() || ready.currentBranch || 'HEAD';

  if (existsSync(wtPath)) {
    const insideWt = runGit(wtPath, ['rev-parse', '--is-inside-work-tree'], env);
    if (insideWt.ok && insideWt.stdout.trim() === 'true') {
      return {
        ok: true,
        path: wtPath,
        branch,
        baseBranch: base,
        created: false,
      };
    }
  }

  mkdirSync(worktreesDir(absRoot), { recursive: true });
  const branchExists = runGit(absRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], env).ok;
  const addRes = branchExists
    ? runGit(absRoot, ['worktree', 'add', wtPath, branch], env)
    : runGit(absRoot, ['worktree', 'add', '-b', branch, wtPath, base], env);

  if (!addRes.ok) {
    return {
      ok: false,
      reason: addRes.stderr.trim() || 'worktree_add_failed',
      path: wtPath,
      branch,
      baseBranch: base,
      created: false,
    };
  }

  return {
    ok: true,
    path: wtPath,
    branch,
    baseBranch: base,
    created: true,
  };
}

export function inspectWorktreeStatus(
  repoRoot: string,
  taskId: number,
  baseBranch?: string,
  env: NodeJS.ProcessEnv = process.env,
): WorktreeStatus {
  const absRoot = resolve(repoRoot);
  const wtPath = taskWorktreeDir(absRoot, taskId);
  const branch = taskWorktreeBranch(taskId);

  if (!existsSync(wtPath)) {
    return {
      exists: false,
      path: wtPath,
      branch,
      headSha: null,
      dirtyFiles: [],
      aheadCount: 0,
      baseBranch: baseBranch ?? null,
    };
  }

  const inside = runGit(wtPath, ['rev-parse', '--is-inside-work-tree'], env);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return {
      exists: false,
      path: wtPath,
      branch,
      headSha: null,
      dirtyFiles: [],
      aheadCount: 0,
      baseBranch: baseBranch ?? null,
    };
  }

  const statusRes = runGit(wtPath, ['status', '--porcelain'], env);
  const dirtyFiles = statusRes.ok
    ? statusRes.stdout
        .split(/\r?\n/)
        .filter((line) => line.length >= 4)
        .map((line) => line.slice(3).trim())
        .filter(Boolean)
    : [];

  const headRes = runGit(wtPath, ['rev-parse', 'HEAD'], env);
  const headSha = headRes.ok ? headRes.stdout.trim() || null : null;

  const ready = isGitWorktreeReady(absRoot, env);
  const base = baseBranch?.trim() || ready.currentBranch || null;
  let aheadCount = 0;
  if (base) {
    const revRes = runGit(wtPath, ['rev-list', '--count', `${base}..HEAD`], env);
    if (revRes.ok) {
      const parsed = Number(revRes.stdout.trim());
      if (Number.isFinite(parsed) && parsed >= 0) aheadCount = parsed;
    }
  }

  return {
    exists: true,
    path: wtPath,
    branch,
    headSha,
    dirtyFiles,
    aheadCount,
    baseBranch: base,
  };
}

export function mergeTaskWorktree(
  repoRoot: string,
  taskId: number,
  targetBranch?: string,
  env: NodeJS.ProcessEnv = process.env,
): WorktreeMergeResult {
  const absRoot = resolve(repoRoot);
  const wtPath = taskWorktreeDir(absRoot, taskId);
  const branch = taskWorktreeBranch(taskId);
  const ready = isGitWorktreeReady(absRoot, env);
  const resolvedTarget = targetBranch?.trim() || ready.currentBranch || 'main';

  if (!ready.ready) {
    return {
      ok: true,
      merged: false,
      skipped: true,
      conflict: false,
      conflictFiles: [],
      targetBranch: resolvedTarget,
      branch,
      mergeCommitSha: null,
      cleanedUp: false,
      message: 'Workspace is not Git worktree ready; skipped merge',
    };
  }

  const hasTaskBranch = runGit(absRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], env).ok;
  if (!hasTaskBranch) {
    return {
      ok: true,
      merged: false,
      skipped: true,
      conflict: false,
      conflictFiles: [],
      targetBranch: resolvedTarget,
      branch,
      mergeCommitSha: null,
      cleanedUp: false,
      message: `No branch ${branch} found; skipped merge`,
    };
  }

  if (existsSync(wtPath)) {
    const st = inspectWorktreeStatus(absRoot, taskId, resolvedTarget, env);
    if (st.dirtyFiles.length > 0) {
      return {
        ok: false,
        merged: false,
        conflict: false,
        conflictFiles: st.dirtyFiles,
        targetBranch: resolvedTarget,
        branch,
        mergeCommitSha: null,
        cleanedUp: false,
        message: `Task worktree ${branch} has uncommitted changes: ${st.dirtyFiles.join(', ')}`,
      };
    }
  }

  const mainDirty = runGit(absRoot, ['status', '--porcelain', '--untracked-files=no'], env);
  if (mainDirty.ok && mainDirty.stdout.trim().length > 0) {
    return {
      ok: false,
      merged: false,
      conflict: false,
      conflictFiles: [],
      targetBranch: resolvedTarget,
      branch,
      mergeCommitSha: null,
      cleanedUp: false,
      message: 'Target repository working tree has uncommitted tracked changes',
    };
  }

  if (targetBranch?.trim() && ready.currentBranch !== resolvedTarget) {
    const coRes = runGit(absRoot, ['checkout', resolvedTarget], env);
    if (!coRes.ok) {
      return {
        ok: false,
        merged: false,
        conflict: false,
        conflictFiles: [],
        targetBranch: resolvedTarget,
        branch,
        mergeCommitSha: null,
        cleanedUp: false,
        message: `Failed to checkout ${resolvedTarget}: ${coRes.stderr.trim()}`,
      };
    }
  }

  const gitCfgFlags: string[] = ['-c', 'commit.gpgsign=false'];
  if (!runGit(absRoot, ['config', 'user.name'], env).ok) {
    gitCfgFlags.push('-c', 'user.name=tmpa');
  }
  if (!runGit(absRoot, ['config', 'user.email'], env).ok) {
    gitCfgFlags.push('-c', 'user.email=tmpa@local');
  }

  const mergeRes = runGit(
    absRoot,
    [...gitCfgFlags, 'merge', '--no-ff', '-m', `tmpa: merge task #${taskId} (${branch})`, branch],
    env,
  );

  if (!mergeRes.ok) {
    const conflictsRes = runGit(absRoot, ['diff', '--name-only', '--diff-filter=U'], env);
    const conflictFiles = conflictsRes.ok
      ? conflictsRes.stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];
    runGit(absRoot, ['merge', '--abort'], env);
    return {
      ok: false,
      merged: false,
      conflict: conflictFiles.length > 0,
      conflictFiles,
      targetBranch: resolvedTarget,
      branch,
      mergeCommitSha: null,
      cleanedUp: false,
      message:
        conflictFiles.length > 0
          ? `Merge conflict in ${conflictFiles.join(', ')}`
          : `Local merge failed and was aborted cleanly: ${(mergeRes.stderr || mergeRes.stdout).trim()}`,
    };
  }

  const headAfter = runGit(absRoot, ['rev-parse', 'HEAD'], env);
  const mergeCommitSha = headAfter.ok ? headAfter.stdout.trim() || null : null;

  let cleanedUp = false;
  if (existsSync(wtPath)) {
    const rmRes = runGit(absRoot, ['worktree', 'remove', wtPath], env);
    const brRes = runGit(absRoot, ['branch', '-d', branch], env);
    cleanedUp = rmRes.ok && brRes.ok;
  } else {
    cleanedUp = runGit(absRoot, ['branch', '-d', branch], env).ok;
  }

  return {
    ok: true,
    merged: true,
    conflict: false,
    conflictFiles: [],
    targetBranch: resolvedTarget,
    branch,
    mergeCommitSha,
    cleanedUp,
    message: `Merged ${branch} into ${resolvedTarget} (--no-ff)`,
  };
}
