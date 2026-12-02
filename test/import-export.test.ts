import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HubRepository } from '../src/db/repository.js';
import { exportMarkdownBundle } from '../src/io/export.js';
import {
  applyImportBundle,
  importLegacyTpmaDir,
  scanMarkdownChecklist,
  validateBundle,
} from '../src/io/import.js';

describe('import/export engine', () => {
  it('scans markdown checklists and imports idempotently with dryRun support', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-imp-'));
    try {
      const todoFile = join(dir, 'TODO.md');
      writeFileSync(
        todoFile,
        `# Milestone 1\n- [x] [P0] Setup repo\n- [ ] [P1] Add SSE\n## Milestone 2\n- [ ] [P2] Polish HUD\n`,
        'utf8',
      );
      const bundle = scanMarkdownChecklist(todoFile, { root: dir });
      assert.equal(bundle.milestones?.length, 2);
      assert.equal(bundle.items?.length, 3);
      assert.equal(bundle.items?.[0].status, 'done');
      assert.equal(bundle.items?.[0].priority, 'P0');

      const repo = HubRepository.init(dir, { name: 'imp-test' });
      const dry = applyImportBundle(repo, bundle, { dryRun: true });
      assert.equal(dry.itemsAdded, 3);
      assert.equal(repo.getPlan().items.length, 0);

      const first = applyImportBundle(repo, bundle, { dryRun: false });
      assert.equal(first.itemsAdded, 3);
      assert.equal(repo.getPlan().items.length, 3);

      // Second run updates instead of duplicating
      const second = applyImportBundle(repo, bundle, { dryRun: false });
      assert.equal(second.itemsAdded, 0);
      assert.equal(second.itemsUpdated, 3);
      assert.equal(repo.getPlan().items.length, 3);

      const md = exportMarkdownBundle(repo.getProjectState(), repo.readEvents(0).items);
      assert.match(md.roadmapMd, /Setup repo/);
      assert.match(md.reportMd, /Delivery Report/);
      repo.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('migrates legacy .tpma directory and validates invalid bundles', () => {
    assert.throws(() => validateBundle({ version: 2 }), /version/);

    const dir = mkdtempSync(join(tmpdir(), 'tmpa-leg-'));
    try {
      const tpma = join(dir, '.tpma');
      mkdirSync(tpma, { recursive: true });
      writeFileSync(
        join(tpma, 'plan.json'),
        JSON.stringify({
          goal: 'Legacy goal',
          milestones: [{ id: 'm1', title: 'M1', due: null }],
          items: [{ id: 'i1', title: 'Legacy item', milestone: 'm1', source: 'README.md' }],
        }),
      );
      writeFileSync(
        join(tpma, 'tasks.json'),
        JSON.stringify({
          next: 2,
          tasks: [{ id: 1, title: 'Legacy task', agent: 'fe', step: 'working', since: 100 }],
        }),
      );
      writeFileSync(
        join(tpma, 'events.jsonl'),
        JSON.stringify({ n: 1, ts: 100, who: 'lead', kind: 'dispatch', text: 'go', task: 1, to: 'fe', file: null }) + '\n',
      );

      const bundle = importLegacyTpmaDir(dir);
      assert.equal(bundle.goal, 'Legacy goal');
      assert.equal(bundle.items?.length, 1);
      assert.equal(bundle.tasks?.length, 1);
      assert.equal(bundle.events?.length, 1);

      const repo = HubRepository.init(dir, { name: 'legacy-migrated' });
      const res = applyImportBundle(repo, bundle);
      assert.equal(res.tasksAdded, 1);
      assert.equal(res.eventsAdded, 1);
      repo.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
