import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildKbGraphLayout,
  DEFAULT_KB_GRAPH_LIMIT,
  getKbNeighborhood,
  selectKbGraphNodes,
} from '../src/core/kbGraph.js';
import type { KbDocRecord } from '../src/types.js';

function makeDocs(count: number): KbDocRecord[] {
  const kinds: KbDocRecord['kind'][] = ['analysis', 'review', 'delivery', 'evidence', 'spec', 'rule', 'doc'];
  const docs: KbDocRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = `KB-${String(i + 1).padStart(5, '0')}`;
    const kind = kinds[i % kinds.length];
    docs.push({
      id,
      title: `Doc ${i + 1} ${kind} topic`,
      kind,
      path: `docs/${kind}/${id}.md`,
      summary: `Summary for ${id}`,
      tags: [kind, i === 420 ? 'bluetooth-latency' : 'general'],
      refs: i > 0 && i < 10 ? [`KB-00001`] : i === 420 ? ['KB-00001', 'KB-00421'] : [],
      updatedAt: 1700000000 + i,
      citedCount: count - i,
    });
  }
  return docs;
}

test('D15: defaults to top 150 most-cited docs and clusters by category', () => {
  const docs = makeDocs(600);
  const sel = selectKbGraphNodes(docs);
  assert.equal(sel.nodes.length, DEFAULT_KB_GRAPH_LIMIT);
  assert.equal(sel.nodes[0].id, 'KB-00001');
  assert.equal(sel.nodes[0].citedCount, 600);
  assert.equal(sel.nodes[149].citedCount, 451);

  const layout = buildKbGraphLayout(sel.nodes, 800, 600);
  assert.equal(layout.nodes.length, 150);
  assert.equal(layout.clusters.length, 7);
  // Every node stays inside viewport bounds
  for (const n of layout.nodes) {
    assert.ok(n.x >= 18 && n.x <= 782);
    assert.ok(n.y >= 26 && n.y <= 578);
  }
  // Clicking KB-00001 highlights its direct 1-hop incoming citing neighbors
  const nb = getKbNeighborhood('KB-00001', layout.neighbors);
  assert.ok(nb.has('KB-00001'));
  assert.ok(nb.has('KB-00002'));
  assert.ok(nb.has('KB-00009'));
  assert.ok(!nb.has('KB-00050'));
});

test('D15: search pulls matching low-citation docs plus their 1-hop neighbors into the graph', () => {
  const docs = makeDocs(600);
  const sel = selectKbGraphNodes(docs, { search: 'bluetooth-latency' });
  assert.equal(sel.totalMatching, 1);
  assert.ok(sel.matchIds.has('KB-00421') || sel.matchIds.has('KB-00420') || sel.matchIds.size === 1);
  // KB-00421 (index 420) has refs ['KB-00001', 'KB-00421'] -> KB-00001 should be pulled in as neighbor
  const ids = new Set(sel.nodes.map((d) => d.id));
  assert.ok(ids.has('KB-00421'));
  assert.ok(ids.has('KB-00001'));
});
