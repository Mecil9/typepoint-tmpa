import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { GitGraphPayload, GitRepoSummary } from '../types.js';

function runGit(repoDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

export function isGitRepository(repoDir: string): boolean {
  if (!repoDir || !existsSync(repoDir)) return false;
  if (existsSync(join(repoDir, '.git'))) return true;
  const inside = runGit(repoDir, ['rev-parse', '--is-inside-work-tree']);
  return inside?.trim() === 'true';
}

export function inspectGitRepoSummary(id: string, name: string, repoDir: string): GitRepoSummary {
  if (!isGitRepository(repoDir)) {
    return { id, name, path: repoDir, valid: false, head: null, branch: null };
  }
  const head = runGit(repoDir, ['rev-parse', '--short', 'HEAD'])?.trim() || null;
  const branch = runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null;
  return { id, name, path: repoDir, valid: true, head, branch };
}

export function readGitGraph(repoDir: string, repoName = 'main'): GitGraphPayload | null {
  if (!isGitRepository(repoDir)) {
    return null;
  }

  const headSha = runGit(repoDir, ['rev-parse', 'HEAD'])?.trim() || null;
  const refsRaw = runGit(repoDir, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)\t%(objectname)\t%(committerdate:unix)',
    'refs/heads',
    'refs/tags',
  ]);

  const refs: GitGraphPayload['refs'] = [];
  for (const line of (refsRaw ?? '').split('\n')) {
    if (!line.trim()) continue;
    const [refname, sha, tsStr] = line.split('\t');
    if (!refname || !sha) continue;
    if (refname.startsWith('refs/heads/')) {
      refs.push({ kind: 'head', name: refname.slice('refs/heads/'.length), sha, ts: Number(tsStr) || 0 });
    } else if (refname.startsWith('refs/tags/')) {
      refs.push({ kind: 'tag', name: refname.slice('refs/tags/'.length), sha, ts: Number(tsStr) || 0 });
    }
  }

  const wtRaw = runGit(repoDir, ['worktree', 'list', '--porcelain']);
  const worktrees: GitGraphPayload['worktrees'] = [];
  let cur: { path: string; sha: string; branch: string | null } | null = null;
  for (const line of (wtRaw ?? '').split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) worktrees.push(cur);
      cur = { path: line.slice('worktree '.length).trim(), sha: '', branch: null };
    } else if (cur && line.startsWith('HEAD ')) {
      cur.sha = line.slice('HEAD '.length).trim();
    } else if (cur && line.startsWith('branch ')) {
      cur.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
    }
  }
  if (cur) worktrees.push(cur);

  // Include all real branches, tags, HEAD, plus any detached worktree HEADs while skipping internal checkpoint refs.
  const extraShas = worktrees
    .filter((w) => !w.branch && /^[0-9a-f]{7,40}$/i.test(w.sha))
    .map((w) => w.sha);
  const logArgs = ['--format=%H%x1f%P%x1f%ct%x1f%an%x1f%s'];
  const logRaw = runGit(repoDir, ['log', '--branches', '--tags', 'HEAD', ...extraShas, '-n', '600', ...logArgs]);
  // Always include recent trunk (`HEAD` / `main` / `master`) commits so the primary trunk lane is never crowded out.
  const trunkRaw = runGit(repoDir, ['log', '--first-parent', 'HEAD', '-n', '80', ...logArgs]);

  const seenCommitShas = new Set<string>();
  const commits: GitGraphPayload['commits'] = [];
  for (const rawBlock of [logRaw ?? '', trunkRaw ?? '']) {
    for (const line of rawBlock.split('\n')) {
      if (!line.trim()) continue;
      const [sha, parentsStr, tsStr, author, subject] = line.split('\x1f');
      if (!sha || seenCommitShas.has(sha)) continue;
      seenCommitShas.add(sha);
      commits.push([
        sha,
        parentsStr ? parentsStr.split(' ').filter(Boolean) : [],
        Number(tsStr) || 0,
        author || '',
        subject || '',
      ]);
    }
  }
  commits.sort((a, b) => b[2] - a[2]);

  return {
    repo: repoName,
    main: headSha,
    refs,
    commits,
    worktrees,
    generatedAt: Math.round(Date.now() / 1000),
  };
}

export function readGitCommitFiles(
  repoDir: string,
  sha: string,
): { sha: string; author: string; date: string; subject: string; stat: string; files: string[] } | null {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return null;
  const out = runGit(repoDir, ['show', '--stat', '--name-status', '--format=%H%x1f%an%x1f%ci%x1f%s%x1e', sha]);
  if (!out) return null;
  const [header, rest = ''] = out.split('\x1e');
  const [fullSha, author, date, subject] = header.split('\x1f');
  const files = rest
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[AMDRC]\t/.test(l));
  return {
    sha: fullSha?.trim() || sha,
    author: author?.trim() || '',
    date: date?.trim() || '',
    subject: subject?.trim() || '',
    stat: rest.trim(),
    files,
  };
}

export function createDemoGitGraph(): GitGraphPayload {
  const now = Math.round(Date.now() / 1000);
  const h = 3600;
  const c1 = 'a100001000000000000000000000000000000001';
  const c2 = 'a100002000000000000000000000000000000002';
  const c3 = 'b200003000000000000000000000000000000003';
  const c4 = 'b200004000000000000000000000000000000004';
  const c5 = 'c300005000000000000000000000000000000005';
  const c6 = 'a100006000000000000000000000000000000006';
  const c7 = 'd400007000000000000000000000000000000007';
  const c8 = 'a100008000000000000000000000000000000008';

  return {
    repo: 'main',
    main: c8,
    refs: [
      { kind: 'head', name: 'main', sha: c8, ts: now - 1 * h },
      { kind: 'head', name: 'feat/halo-hud-v2', sha: c7, ts: now - 2 * h },
      { kind: 'head', name: 'feat/mcp-stdio', sha: c4, ts: now - 8 * h },
      { kind: 'head', name: 'fix/runtime-reconnect', sha: c5, ts: now - 5 * h },
      { kind: 'tag', name: 'v0.1.0-alpha', sha: c6, ts: now - 4 * h },
    ],
    commits: [
      [c8, [c6, c7], now - 1 * h, 'lead', 'merge: integrate 9-module glass HUD & optical stage'],
      [c7, [c6], now - 2 * h, 'fe', 'feat(hud): add 6-layer HaloCoreCanvas + theme presets'],
      [c6, [c2, c4], now - 4 * h, 'lead', 'merge: land zero-dependency MCP stdio server'],
      [c5, [c2], now - 5 * h, 'be', 'fix(runtime): stabilize tmux/herdr pane status polling'],
      [c4, [c3], now - 8 * h, 'be', 'test(mcp): verify 11 tools over JSON-RPC framing'],
      [c3, [c2], now - 11 * h, 'be', 'feat(mcp): implement stdio transport & SQLite tools'],
      [c2, [c1], now - 16 * h, 'be', 'feat(db): initialize node:sqlite WAL schema v2'],
      [c1, [], now - 24 * h, 'lead', 'chore: bootstrap workspace and Apache-2.0 manifest'],
    ],
    worktrees: [
      { path: 'repo/main', sha: c8, branch: 'main' },
      { path: 'worktrees/fe-hud', sha: c7, branch: 'feat/halo-hud-v2' },
      { path: 'worktrees/be-runtime', sha: c5, branch: 'fix/runtime-reconnect' },
    ],
    generatedAt: now,
  };
}

export function createDemoCommitDetail(sha: string) {
  return {
    sha,
    author: 'fe / lead',
    date: new Date().toISOString(),
    subject: 'feat(hud): optical ring engine & 9-module mission views',
    stat: 'M\tweb-src/canvas/HaloCoreCanvas.ts\nM\tweb-src/App.tsx\nM\tsrc/server/http.ts',
    files: [
      'M\tweb-src/canvas/HaloCoreCanvas.ts',
      'M\tweb-src/App.tsx',
      'M\tsrc/server/http.ts',
    ],
  };
}
