import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildDemoIssues,
  buildDemoKbDocs,
  buildDemoNodePlan,
  buildDemoPageProgress,
  buildDemoReports,
  buildDemoTeam,
  buildDemoTokenUsage,
} from '../src/core/demoSeed.js';
import { HubRepository } from '../src/db/repository.js';
import { startTmpaServer } from '../src/server/http.js';

describe('Extended 9-module repository & HTTP endpoints', () => {
  it('persists nodePlan, planChecks, issues, kbDocs, reports, tokenUsage, pageProgress, and activeController', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-ext-db-'));
    try {
      const repo = HubRepository.init(dir, { name: 'ext-proj', gitignore: false });
      repo.upsertTeam(buildDemoTeam());
      repo.setActiveController('deputy');
      repo.setNodePlan(buildDemoNodePlan());
      repo.setPlanCheck('HUD-010', true, 'tester');
      repo.upsertIssues(buildDemoIssues());
      const nowSec = Math.round(Date.now() / 1000);
      repo.upsertKbDocs(buildDemoKbDocs(nowSec));
      repo.upsertReports(buildDemoReports(nowSec));
      repo.setTokenUsage(buildDemoTokenUsage(nowSec));
      repo.upsertPageProgress(buildDemoPageProgress());

      const state = repo.getProjectState();
      assert.equal(state.activeController, 'deputy');
      assert.equal(state.team.orchestrator?.groupName, 'Orchestration');
      assert.ok((state.nodePlan?.nodes.length ?? 0) >= 4);
      assert.equal(state.planChecks?.['HUD-010']?.checked, true);
      assert.equal(state.planChecks?.['HUD-010']?.by, 'tester');
      assert.ok((state.issues?.length ?? 0) >= 6);
      assert.ok((state.kbDocs?.length ?? 0) >= 8);
      assert.ok((state.reports?.length ?? 0) >= 4);
      assert.equal(state.tokenUsage?.total.sessions, 42);
      assert.ok((state.pageProgress?.length ?? 0) >= 6);

      repo.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /api/plan/check, /api/hub/current, /api/diagrams, and /api/git securely', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-ext-srv-'));
    try {
      const webDir = join(dir, 'web');
      const docsDir = join(dir, 'docs');
      mkdirSync(webDir, { recursive: true });
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');
      writeFileSync(join(docsDir, 'sample.html'), '<!doctype html><html><head><title>Sample Diagram</title></head><body>SVG</body></html>', 'utf8');
      writeFileSync(join(docsDir, 'sample.architecture.json'), '{"nodes":[]}', 'utf8');

      const repo = HubRepository.init(dir, { name: 'ext-srv', gitignore: false });
      repo.upsertTeam(buildDemoTeam());
      repo.close();

      const handle = await startTmpaServer(dir, { webDir, demoMode: true, watchdogIntervalMs: 0 });
      try {
        const headers = {
          'Content-Type': 'application/json',
          'X-TMPA-Token': handle.token,
        };

        const checkRes = await fetch(`${handle.url}/api/plan/check`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ rowId: 'HUD-012', checked: true, who: 'alice' }),
        });
        assert.equal(checkRes.status, 200);
        const checkBody = (await checkRes.json()) as { ok: boolean; check: { rowId: string; checked: boolean; by: string } };
        assert.equal(checkBody.ok, true);
        assert.equal(checkBody.check.by, 'alice');

        const ctrlRes = await fetch(`${handle.url}/api/hub/current`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ current: 'deputy' }),
        });
        assert.equal(ctrlRes.status, 200);
        assert.equal(handle.repo.getActiveController(), 'deputy');

        const diagRes = await fetch(`${handle.url}/api/diagrams`);
        assert.equal(diagRes.status, 200);
        const diagBody = (await diagRes.json()) as { items: Array<{ name: string; title: string }> };
        assert.ok(diagBody.items.some((d) => d.name === 'sample.html' && d.title === 'Sample Diagram'));

        const diagFileRes = await fetch(`${handle.url}/api/diagrams/file/sample.html`);
        assert.equal(diagFileRes.status, 200);
        assert.ok((await diagFileRes.text()).includes('Sample Diagram'));

        const travRes = await fetch(`${handle.url}/api/diagrams/file/..%2Fpackage.json`);
        assert.equal(travRes.status, 404);

        const gitRes = await fetch(`${handle.url}/api/git`);
        assert.equal(gitRes.status, 200);
        const gitBody = (await gitRes.json()) as { commits: unknown[]; refs: unknown[] };
        assert.ok(gitBody.commits.length >= 4);

        const sha = (gitBody.commits[0] as [string])[0];
        const showRes = await fetch(`${handle.url}/api/git/show?sha=${sha}`);
        assert.equal(showRes.status, 200);
        const showBody = (await showRes.json()) as { sha: string; files: string[] };
        assert.equal(showBody.sha, sha);
        assert.ok(showBody.files.length >= 1);
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
