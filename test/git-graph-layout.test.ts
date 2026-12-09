import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGitGraphLayout, isTrunkBranch, lineOfBranch } from '../src/core/gitGraphLayout.js';
import type { GitGraphPayload } from '../src/types.js';

function makeSampleGraph(): GitGraphPayload {
  const base = 1796800000;
  return {
    repo: 'sample',
    main: 'c6',
    refs: [
      { kind: 'head', name: 'main', sha: 'c6', ts: base + 600 },
      { kind: 'head', name: 'feat/auth', sha: 'f3', ts: base + 550 },
      { kind: 'head', name: 'fix/perf', sha: 'p2', ts: base + 500 },
      { kind: 'tag', name: 'v1.0.0', sha: 'c2', ts: base + 200 },
    ],
    commits: [
      ['c6', ['c5', 'p2'], base + 600, 'alice', 'merge: land fix/perf'],
      ['f3', ['f2'], base + 550, 'bob', 'feat(auth): finish login'],
      ['f2', ['f1'], base + 520, 'bob', 'feat(auth): middle commit'],
      ['f1', ['c2'], base + 480, 'bob', 'feat(auth): start login'],
      ['p2', ['p1'], base + 500, 'carol', 'fix(perf): finish patch'],
      ['p1', ['c2'], base + 450, 'carol', 'fix(perf): initial patch'],
      ['c5', ['c4'], base + 400, 'alice', 'chore: mid trunk 2'],
      ['c4', ['c3'], base + 350, 'alice', 'chore: mid trunk 1'],
      ['c3', ['c2'], base + 300, 'alice', 'chore: trunk step'],
      ['c2', ['c1'], base + 200, 'alice', 'release: v1.0.0'],
      ['c1', [], base + 100, 'alice', 'chore: root'],
    ],
    worktrees: [{ path: '/tmp/wt/bob', sha: 'f3', branch: 'feat/auth' }],
    generatedAt: base + 600,
  };
}

test('gitGraphLayout groups branches by prefix into distinct swimlanes and folds plain commits into +N', () => {
  assert.equal(lineOfBranch('main'), 'main');
  assert.equal(lineOfBranch('feat/auth'), 'feat');
  assert.equal(isTrunkBranch('main'), true);
  assert.equal(isTrunkBranch('feat/auth'), false);

  const data = makeSampleGraph();
  const overview = buildGitGraphLayout(data, { mode: 'overview', days: 0 });

  // Swimlane groups: main first, plus feat and fix
  assert.equal(overview.groups[0].name, 'main');
  const groupNames = overview.groups.map((g) => g.name);
  assert.ok(groupNames.includes('feat'));
  assert.ok(groupNames.includes('fix'));

  // Plain commits f2, f1 on feat/auth are folded into "+2" on the edge from f3 -> c2
  assert.ok(overview.nodeBySha.has('f3'));
  assert.ok(!overview.nodeBySha.has('f2'));
  assert.ok(!overview.nodeBySha.has('f1'));
  const featEdge = overview.edges.find((e) => e.from === 'f3');
  assert.ok(featEdge);
  assert.equal(featEdge.to, 'c2');
  assert.equal(featEdge.skipped, 2);

  // Clicking "+2" expands f2 and f1 inline!
  const expanded = buildGitGraphLayout(data, {
    mode: 'overview',
    days: 0,
    expand: new Set([featEdge.key]),
  });
  assert.ok(expanded.nodeBySha.has('f2'));
  assert.ok(expanded.nodeBySha.has('f1'));

  // "all" mode shows every commit with deterministic non-random branch lanes
  const all = buildGitGraphLayout(data, { mode: 'all', days: 0 });
  assert.equal(all.nodes.length, 11);
  // Every commit on feat/auth stays in the exact same branch group
  const gF3 = all.nodeBySha.get('f3')!.group;
  assert.equal(all.nodeBySha.get('f2')!.group, gF3);
  assert.equal(all.nodeBySha.get('f1')!.group, gF3);
});
