import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  resolveConfiguredDiagramSources,
  resolveConfiguredGitRepos,
  resolveConfiguredKbRoots,
  writeProjectConfig,
} from '../src/core/config.js';
import { HubRepository } from '../src/db/repository.js';
import { listDiagrams, resolveDiagramFile } from '../src/server/diagrams.js';
import { startTmpaServer } from '../src/server/http.js';

function initGitRepo(dir: string, filename: string, message: string): string {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, filename), `${message}\n`, 'utf8');
  execFileSync('git', ['add', filename], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', message], { cwd: dir, stdio: 'ignore' });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

test('D13: config resolves multiple gitRepos, diagramDirs, prototypeDirs, and kbRoots', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-d13-cfg-'));
  try {
    mkdirSync(join(root, 'repo-a'), { recursive: true });
    mkdirSync(join(root, 'diagrams'), { recursive: true });
    mkdirSync(join(root, 'protos'), { recursive: true });
    mkdirSync(join(root, 'kb'), { recursive: true });

    const cfg = writeProjectConfig(root, {
      gitRepos: [
        { name: 'primary', path: 'repo-a' },
        { name: 'missing', path: 'repo-missing' },
      ],
      diagramDirs: ['diagrams'],
      prototypeDirs: [{ name: 'ui', path: 'protos' }],
      kbRoots: ['kb'],
    });

    const gitRes = resolveConfiguredGitRepos(root, cfg);
    assert.equal(gitRes.configured, true);
    assert.equal(gitRes.repos.length, 2);
    assert.equal(gitRes.repos[0].id, 'primary');
    assert.equal(gitRes.repos[0].exists, true);
    assert.equal(gitRes.repos[1].exists, false);

    const diagRes = resolveConfiguredDiagramSources(root, cfg);
    assert.equal(diagRes.configured, true);
    assert.equal(diagRes.sources.length, 2);
    assert.equal(diagRes.sources[0].category, 'diagram');
    assert.equal(diagRes.sources[1].category, 'prototype');

    const kbRes = resolveConfiguredKbRoots(root, cfg);
    assert.equal(kbRes.configured, true);
    assert.equal(kbRes.roots.length, 1);
    assert.equal(kbRes.roots[0].exists, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('D13: listDiagrams and resolveDiagramFile recurse, allow in-root symlinks, and block out-of-root symlinks', () => {
  const base = mkdtempSync(join(tmpdir(), 'tmpa-d13-diag-'));
  try {
    const diagRoot = join(base, 'diagrams');
    const nestedDir = join(diagRoot, '分层');
    const protoRoot = join(base, 'prototypes');
    const outsideDir = join(base, 'outside-secret');

    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(protoRoot, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(join(diagRoot, 'top.html'), '<title>Top Architecture</title><h1>Top</h1>', 'utf8');
    writeFileSync(join(nestedDir, 'layer.html'), '<title>Layer Flow</title><h1>Layer</h1>', 'utf8');
    writeFileSync(join(protoRoot, 'home.html'), '<title>Home Prototype</title><h1>Home</h1>', 'utf8');
    writeFileSync(join(outsideDir, 'secret.html'), '<title>Secret</title><h1>No</h1>', 'utf8');

    // Valid symlink staying inside diagRoot + symlink loop guard
    symlinkSync(join(nestedDir, 'layer.html'), join(diagRoot, 'layer-link.html'));
    symlinkSync(diagRoot, join(nestedDir, 'loop-back'));

    // Escaping symlink pointing outside diagRoot (MUST be rejected)
    symlinkSync(join(outsideDir, 'secret.html'), join(diagRoot, 'escape.html'));
    symlinkSync(outsideDir, join(diagRoot, 'escape-dir'));

    const sources = [
      { id: 'arch', label: 'Architecture', path: diagRoot, category: 'diagram' as const },
      { id: 'proto', label: 'UI Proto', path: protoRoot, category: 'prototype' as const },
    ];

    const items = listDiagrams(sources);
    const titles = items.map((i) => i.title);
    assert.ok(titles.includes('Top Architecture'));
    assert.ok(titles.includes('Layer Flow'));
    assert.ok(titles.includes('Home Prototype'));
    assert.ok(!titles.includes('Secret'), 'escaping symlink must never be listed');

    const nestedItem = items.find((i) => i.title === 'Layer Flow');
    assert.ok(nestedItem);
    assert.equal(nestedItem.folder, '分层');
    assert.equal(nestedItem.category, 'diagram');

    const protoItem = items.find((i) => i.title === 'Home Prototype');
    assert.ok(protoItem);
    assert.equal(protoItem.category, 'prototype');

    // Valid nested resolution + internal symlink resolution
    assert.ok(resolveDiagramFile(sources, 'arch/%E5%88%86%E5%B1%82/layer.html'));
    assert.ok(resolveDiagramFile(sources, 'arch/layer-link.html'));
    assert.ok(resolveDiagramFile(sources, 'proto/home.html'));

    // Escaping symlinks & traversal must return null
    assert.equal(resolveDiagramFile(sources, 'arch/escape.html'), null);
    assert.equal(resolveDiagramFile(sources, 'arch/escape-dir/secret.html'), null);
    assert.equal(resolveDiagramFile(sources, 'arch/../outside-secret/secret.html'), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('D13: HTTP /api/git, /api/git/show, /api/diagrams, and /api/config serve multi-repo and nested sources', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tmpa-d13-http-'));
  const hubRoot = join(base, 'hub');
  const repoA = join(base, 'repo-main');
  const repoB = join(base, 'repo-sub');
  const diagDir = join(base, 'graphs');
  const protoDir = join(base, 'ui-proto');
  const kbDir = join(base, 'knowledge');

  mkdirSync(hubRoot, { recursive: true });
  mkdirSync(join(diagDir, 'sub'), { recursive: true });
  mkdirSync(protoDir, { recursive: true });
  mkdirSync(kbDir, { recursive: true });

  const shaA = initGitRepo(repoA, 'main.txt', 'feat: initial main repo commit');
  const shaB = initGitRepo(repoB, 'sub.txt', 'feat: initial sub repo commit');

  writeFileSync(join(diagDir, 'sub', 'flow.html'), '<title>Sub Flow</title><p>flow</p>', 'utf8');
  writeFileSync(join(protoDir, 'screen.html'), '<title>Screen Mock</title><p>mock</p>', 'utf8');

  const repo = HubRepository.init(hubRoot, { name: 'MultiSource', lang: 'zh', verifyMode: 'human', runtime: 'mcp' });
  repo.close();

  writeProjectConfig(hubRoot, {
    autoDispatch: false,
    gitRepos: [
      { id: 'main', name: 'Main Repo', path: repoA },
      { id: 'sub', name: 'Sub Repo', path: repoB },
    ],
    diagramDirs: [{ id: 'graphs', name: 'Graphs', path: diagDir }],
    prototypeDirs: [{ id: 'ui', name: 'UI Proto', path: protoDir }],
    kbRoots: [{ id: 'kb', name: 'KB', path: kbDir }],
  });

  const srv = await startTmpaServer(hubRoot, { port: 0, deputyIntervalMs: 0, watchdogIntervalMs: 0 });
  try {
    const baseUrl = `http://127.0.0.1:${srv.port}`;

    // 1. Default /api/git returns main repo + full repos list
    const gitMain = await (await fetch(`${baseUrl}/api/git`)).json();
    assert.equal(gitMain.repoId, 'main');
    assert.equal(gitMain.main, shaA);
    assert.equal(gitMain.repos.length, 2);
    assert.equal(gitMain.configured, true);

    // 2. Switching to ?repo=sub returns sub repo commits
    const gitSub = await (await fetch(`${baseUrl}/api/git?repo=sub`)).json();
    assert.equal(gitSub.repoId, 'sub');
    assert.equal(gitSub.main, shaB);
    assert.ok(gitSub.commits.some((c: [string, string[], number, string, string]) => c[4].includes('sub repo')));

    // 3. /api/git/show?sha=...&repo=sub resolves commit inside sub repo
    const commitDetail = await (await fetch(`${baseUrl}/api/git/show?sha=${shaB}&repo=sub`)).json();
    assert.equal(commitDetail.sha, shaB);
    assert.ok(commitDetail.files.some((f: string) => f.includes('sub.txt')));

    // 4. /api/diagrams returns nested diagram + prototype and serves HTML via path
    const diagPayload = await (await fetch(`${baseUrl}/api/diagrams`)).json();
    assert.equal(diagPayload.configured, true);
    assert.equal(diagPayload.items.length, 2);
    const flowItem = diagPayload.items.find((d: { title: string }) => d.title === 'Sub Flow');
    assert.ok(flowItem);
    const htmlRes = await fetch(`${baseUrl}${flowItem.path}`);
    assert.equal(htmlRes.status, 200);
    assert.ok((await htmlRes.text()).includes('Sub Flow'));

    // 5. /api/config returns resolved sources
    const cfgPayload = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.equal(cfgPayload.sources.gitRepos.length, 2);
    assert.equal(cfgPayload.sources.diagramDirs.length, 1);
    assert.equal(cfgPayload.sources.prototypeDirs.length, 1);
    assert.equal(cfgPayload.sources.kbRoots.length, 1);
  } finally {
    await srv.close();
    rmSync(base, { recursive: true, force: true });
  }
});
