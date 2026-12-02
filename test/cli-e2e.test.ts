import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli.js';

describe('CLI end-to-end workflow', () => {
  it('runs init, plan set, team apply, task, dispatch, event, verify, and export md', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-cli-'));
    try {
      assert.equal(await runCli(['init', '--name', 'cli-proj', '--verify', 'human'], { cwd: dir }), 0);

      writeFileSync(
        join(dir, 'plan.json'),
        JSON.stringify({
          goal: 'CLI test goal',
          milestones: [{ id: 'm1', title: 'M1', due: '2026-12-01' }],
          items: [{ id: 'f1', title: 'Feature 1', priority: 'P0', milestone: 'm1' }],
        }),
      );
      assert.equal(await runCli(['plan', 'set', 'plan.json'], { cwd: dir }), 0);

      writeFileSync(
        join(dir, 'team.json'),
        JSON.stringify({
          orchestrator: {
            name: 'lead',
            role: 'Orchestrator',
            kind: 'claude',
            runtime: 'mcp',
            model: null,
            permission: 'default',
            review: false,
            pane: null,
            session: null,
            createdBy: 'user',
          },
          agents: [
            {
              name: 'fe',
              role: 'developer',
              kind: 'codex',
              runtime: 'mcp',
              model: null,
              permission: 'default',
              review: false,
              pane: null,
              session: null,
              createdBy: 'user',
            },
          ],
        }),
      );
      assert.equal(await runCli(['team', 'apply', 'team.json', '--yes'], { cwd: dir }), 0);
      assert.equal(await runCli(['task', 'add', 'Build CLI', '--priority', 'P0', '--milestone', 'm1'], { cwd: dir }), 0);
      assert.equal(await runCli(['dispatch', 'fe', '1', 'Do it'], { cwd: dir }), 0);
      assert.equal(await runCli(['event', 'start', 'Started', '--task', '1', '--who', 'fe'], { cwd: dir }), 0);
      assert.equal(await runCli(['event', 'deliver', 'Delivered', '--task', '1', '--who', 'fe'], { cwd: dir }), 0);
      assert.equal(await runCli(['event', 'accept', 'Accepted', '--task', '1', '--who', 'lead'], { cwd: dir }), 0);
      assert.equal(await runCli(['verify', '1', 'pass', '--note', 'Verified'], { cwd: dir }), 0);
      assert.equal(await runCli(['status'], { cwd: dir }), 0);
      assert.equal(await runCli(['export', 'md'], { cwd: dir }), 0);

      assert.equal(existsSync(join(dir, 'ROADMAP.md')), true);
      assert.match(readFileSync(join(dir, 'REPORT.md'), 'utf8'), /Build CLI/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
