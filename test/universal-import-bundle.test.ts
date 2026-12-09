import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readProjectConfig, resolveAutoDispatch } from '../src/core/config.js';
import { HubRepository } from '../src/db/repository.js';
import { applyImportBundle, validateBundle } from '../src/io/import.js';
import type { ImportBundleV1 } from '../src/types.js';

test('universal ImportBundleV1 imports all supported domains idempotently and disables autoDispatch by default', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmpa-universal-bundle-'));
  try {
    const repo = HubRepository.init(root, { name: 'universal-proj', lang: 'zh', runtime: 'mcp' });

    const bundle: ImportBundleV1 = {
      version: 1,
      source: 'test-universal-importer',
      plan: {
        goal: 'Universal multi-agent delivery goal',
        currentMilestone: 'm2',
        milestones: [
          { id: 'm1', title: 'M1 Foundation', due: '2026-11-30' },
          { id: 'm2', title: 'M2 Release', due: '2026-12-31' },
        ],
        items: [
          {
            externalId: 'F-01',
            kind: 'feature',
            title: 'Core onboarding flow',
            priority: 'P0',
            milestone: 'm2',
            status: 'in_progress',
          },
        ],
      },
      sources: {
        gitRepos: [{ id: 'main', name: 'Main Repo', path: root }],
        diagramDirs: [{ id: 'diag', label: 'Diagrams', path: join(root, 'diagrams') }],
        prototypeDirs: [{ id: 'proto', label: 'Prototypes', path: join(root, 'prototypes') }],
        kbRoots: [{ id: 'kb', label: 'KB', path: join(root, 'kb') }],
        workflowGates: { prdPaths: ['docs/SPEC.md'], archPaths: ['diagrams'] },
      },
      tasks: [
        {
          externalId: 'task:F-01',
          title: 'Build onboarding',
          step: 'working',
          assignee: 'fe-dev',
          priority: 'P0',
          milestoneId: 'm2',
          planItemExternalId: 'F-01',
          ts: 1765200000,
        },
      ],
      issues: [
        {
          id: 'ISS-99',
          title: 'Sample issue',
          severity: 'high',
          status: 'new',
          group: 'core',
          owner: 'be-dev',
          milestone: 'm2',
          foundAt: '2026-12-09',
          rootCause: null,
          resolution: null,
          effect: null,
          kbDocId: null,
          taskId: null,
          refs: [],
          closed: false,
        },
      ],
      kb: [
        {
          id: 'kb-1',
          title: 'Design Guide',
          kind: 'spec',
          path: 'kb/design.md',
          summary: 'Core design guide',
          tags: ['design'],
          refs: [],
          updatedAt: 1765200000,
          citedCount: 7,
        },
      ],
      reports: [
        {
          id: 'daily:2026-12-09',
          kind: 'daily',
          title: '2026-12-09 Daily',
          period: '2026-12-09',
          bodyMd: '# Summary\nAll good.',
          createdAt: 1765200000,
        },
      ],
      tokenUsage: {
        generatedAt: 1765200000,
        total: { name: 'total', sessions: 5, inferred: 0, input: 1000, cacheRead: 9000, cacheWrite: 500, output: 200 },
        byTool: [{ name: 'claude', sessions: 5, inferred: 0, input: 1000, cacheRead: 9000, cacheWrite: 500, output: 200 }],
        byAgent: [],
      },
      pageProgress: [
        {
          id: 'pg-1',
          stepOrder: 1,
          stepName: 'Core',
          round: 1,
          name: 'Home',
          owner: 'fe-dev',
          partners: [],
          status: 'dev',
          testable: '2026-12-10',
          note: null,
        },
      ],
      fieldTestCards: [
        {
          id: 'card-1',
          title: 'Smoke Card',
          version: '1.0',
          steps: [{ group: 'Basic', action: 'Open page', expected: 'Loads cleanly' }],
        },
      ],
      prototypeReviews: [
        {
          id: 'pr-1',
          title: 'Settings Confirm',
          author: 'designer',
          filePath: join(root, 'prototypes', 'settings.html'),
        },
      ],
      events: [
        { ts: 1765200100, who: 'lead', kind: 'note', text: 'Imported kickoff event' },
      ],
    };

    validateBundle(bundle);
    const drySummary = applyImportBundle(repo, bundle, { dryRun: true });
    assert.equal(drySummary.dryRun, true);
    assert.equal(drySummary.milestonesAdded, 2);
    assert.equal(drySummary.issuesUpserted, 1);
    assert.equal(drySummary.kbUpserted, 1);
    assert.equal(drySummary.reportsUpserted, 1);
    assert.equal(drySummary.pageProgressUpserted, 1);
    assert.equal(drySummary.tokenUsageUpdated, true);
    assert.equal(repo.listIssues().length, 0);

    const applied = applyImportBundle(repo, bundle);
    assert.equal(applied.milestonesAdded, 2);
    assert.equal(applied.itemsAdded, 1);
    assert.equal(applied.tasksAdded, 1);
    assert.equal(applied.eventsAdded, 1);
    assert.equal(applied.sourcesUpdated, true);

    const state = repo.getProjectState();
    assert.equal(state.plan.goal, 'Universal multi-agent delivery goal');
    assert.equal(state.plan.currentMilestone, 'm2');
    assert.equal(state.tasks.tasks[0].agent, 'fe-dev');
    assert.equal(state.issues?.length, 1);
    assert.equal(state.kbDocs?.length, 1);
    assert.equal(state.reports?.length, 1);
    assert.equal(state.tokenUsage?.total.input, 1000);
    assert.equal(state.pageProgress?.length, 1);
    assert.equal(state.fieldTestCards?.length, 1);
    assert.equal(state.prototypeReviews?.length, 1);

    const cfg = readProjectConfig(root);
    assert.equal(cfg.goal, 'Universal multi-agent delivery goal');
    assert.equal(cfg.currentMilestone, 'm2');
    assert.equal(cfg.gitRepos?.length, 1);
    assert.equal(resolveAutoDispatch({ config: cfg, project: state.project, team: state.team }), false);

    // Re-running import must be idempotent (0 duplicate tasks/events)
    const second = applyImportBundle(repo, bundle);
    assert.equal(second.tasksAdded, 0);
    assert.equal(second.eventsAdded, 0);
    repo.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
