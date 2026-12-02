import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli.js';
import { formatDoctorReport, isNodeVersionSupported, parseNodeVersion, runDoctor } from '../src/core/doctor.js';
import { TmpaMcpHandler } from '../src/mcp/server.js';

describe('WP-1 doctor environment diagnostics', () => {
  it('validates Node.js >= 22.13.0 version bounds accurately', () => {
    assert.deepEqual(parseNodeVersion('v22.13.0'), { major: 22, minor: 13, patch: 0 });
    assert.equal(isNodeVersionSupported('v22.13.0'), true);
    assert.equal(isNodeVersionSupported('v23.1.0'), true);
    assert.equal(isNodeVersionSupported('v22.12.9'), false);
    assert.equal(isNodeVersionSupported('v20.18.1'), false);
    assert.equal(isNodeVersionSupported('unknown'), false);
  });

  it('detects uninitialized repo safely and creates empty baseline commit only when fixEmptyGit is true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-doc-git-'));
    try {
      const bin = join(dir, 'bin');
      const work = join(dir, 'repo');
      mkdirSync(bin, { recursive: true });
      mkdirSync(work, { recursive: true });
      writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
      writeFileSync(join(work, 'untracked.txt'), 'keep me unstaged\n', 'utf8');

      const bareEnv = {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
      };

      const before = runDoctor({ cwd: work, env: bareEnv, nodeVersion: 'v22.13.0', fixEmptyGit: false });
      assert.equal(before.ok, true);
      assert.equal(before.git.isRepo, false);
      assert.equal(before.git.worktreeReady, false);
      assert.equal(before.git.initializedEmptyCommit, false);
      assert.equal(before.multiplexers.herdr, false);
      assert.equal(before.multiplexers.tmux, false);
      assert.equal(before.recommendations.recommendedRuntime, 'headless');
      assert.equal(before.recommendations.singleModelFallback, true);
      assert.equal(before.recommendations.maxConcurrentWorkers, 3);

      const fixed = runDoctor({ cwd: work, env: bareEnv, nodeVersion: 'v22.13.0', fixEmptyGit: true });
      assert.equal(fixed.git.isRepo, true);
      assert.equal(fixed.git.hasCommits, true);
      assert.equal(fixed.git.worktreeReady, true);
      assert.equal(fixed.git.initializedEmptyCommit, true);
      assert.equal(fixed.multiplexers.herdr, false);
      assert.equal(fixed.multiplexers.tmux, false);
      assert.equal(fixed.recommendations.recommendedRuntime, 'headless');
      assert.equal(fixed.recommendations.singleModelFallback, true);

      // Dirty untracked file must never be staged/committed by fixEmptyGit
      const statusOut = execFileSync('git', ['status', '--short'], { cwd: work, encoding: 'utf8' });
      assert.match(statusOut, /\?\? untracked\.txt/);

      const zhSummary = formatDoctorReport(fixed, 'zh');
      assert.match(zhSummary, /headless/);
      assert.match(zhSummary, /并发上限=3/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes tmpa doctor via CLI and tmpa_doctor via MCP on uninitialized workspaces', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-doc-cli-'));
    try {
      const code = await runCli(['doctor', '--json'], { cwd: dir, env: { ...process.env, HOME: dir } });
      assert.equal(code, 0);

      const handler = new TmpaMcpHandler({ cwd: dir, env: { ...process.env, HOME: dir } });
      const resp = (await handler.handleRequest({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'tmpa_doctor', arguments: { root: dir } },
      })) as { result: { isError?: boolean; content: Array<{ text: string }> } };

      assert.notEqual(resp.result.isError, true);
      const parsed = JSON.parse(resp.result.content[0].text) as { node: { supported: boolean }; recommendations: { maxConcurrentWorkers: number } };
      assert.equal(parsed.node.supported, true);
      assert.equal(parsed.recommendations.maxConcurrentWorkers, 3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
