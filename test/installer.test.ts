import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  configureMcpConfigs,
  entryFileForTarget,
  installEntries,
  uninstallEntries,
} from '../src/install/installer.js';

describe('installer & plugin configurator', () => {
  it('installs managed entries, preserves foreign files, and cleanly uninstalls', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-inst-'));
    try {
      const home = join(dir, 'home');
      const bin = join(dir, 'bin');
      mkdirSync(home, { recursive: true });
      mkdirSync(bin, { recursive: true });

      writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
      writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
      mkdirSync(join(home, '.workbuddy'), { recursive: true });

      // Pre-create a user-owned foreign file for codex
      const codexFile = entryFileForTarget('codex', home)!;
      mkdirSync(join(home, '.agents', 'skills', 'tmpa'), { recursive: true });
      writeFileSync(codexFile, '# My custom skill\n', 'utf8');

      const res = installEntries({ home, env: { PATH: bin }, lang: 'zh' });
      assert.equal(res.find((r) => r.kind === 'claude')?.result, 'installed');
      assert.equal(res.find((r) => r.kind === 'antigravity')?.result, 'installed');
      assert.equal(res.find((r) => r.kind === 'workbuddy')?.result, 'installed');
      assert.equal(res.find((r) => r.kind === 'tmpa-grill')?.result, 'installed');
      assert.equal(res.find((r) => r.kind === 'codex')?.result, 'skipped-foreign');
      assert.equal(res.find((r) => r.kind === 'pi')?.result, 'not-found');

      // Orchestrator entries bundle built-in auto-triggered grill-me rules
      const claudeContent = readFileSync(entryFileForTarget('claude', home)!, 'utf8');
      assert.match(claudeContent, /tmpa_doctor/);
      assert.match(claudeContent, /grill-me/);
      const grillContent = readFileSync(entryFileForTarget('tmpa-grill', home)!, 'utf8');
      assert.match(grillContent, /# tmpa:managed/);
      assert.match(grillContent, /自动触发/);

      // Foreign file untouched
      assert.equal(readFileSync(codexFile, 'utf8'), '# My custom skill\n');

      // Re-install updates managed entries
      const res2 = installEntries({ home, env: { PATH: bin }, lang: 'en' });
      assert.equal(res2.find((r) => r.kind === 'claude')?.result, 'updated');
      assert.equal(res2.find((r) => r.kind === 'workbuddy')?.result, 'updated');
      assert.equal(res2.find((r) => r.kind === 'tmpa-grill')?.result, 'updated');

      // Uninstall removes managed entries only
      const un = uninstallEntries({ home });
      assert.equal(un.find((r) => r.kind === 'claude')?.result, 'removed');
      assert.equal(un.find((r) => r.kind === 'workbuddy')?.result, 'removed');
      assert.equal(un.find((r) => r.kind === 'tmpa-grill')?.result, 'removed');
      assert.equal(un.find((r) => r.kind === 'codex')?.result, 'skipped-foreign');
      assert.equal(existsSync(codexFile), true);
      assert.equal(existsSync(entryFileForTarget('claude', home)!), false);
      assert.equal(existsSync(entryFileForTarget('workbuddy', home)!), false);
      assert.equal(existsSync(entryFileForTarget('tmpa-grill', home)!), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('merges MCP configuration safely with .bak backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-mcp-cfg-'));
    try {
      const claudeCfg = join(dir, '.claude.json');
      const wbCfg = join(dir, '.workbuddy', 'mcp.json');
      mkdirSync(join(dir, '.workbuddy'), { recursive: true });
      writeFileSync(wbCfg, JSON.stringify({ mcpServers: {} }, null, 2), 'utf8');
      writeFileSync(
        claudeCfg,
        JSON.stringify({ mcpServers: { existing: { command: 'echo', args: ['hi'] } } }, null, 2),
        'utf8',
      );
      const res = configureMcpConfigs({ home: dir, createMissing: false });
      const claude = res.find((r) => r.target === 'claude')!;
      const workbuddy = res.find((r) => r.target === 'workbuddy')!;
      assert.equal(claude.result, 'configured');
      assert.equal(workbuddy.result, 'configured');
      assert.equal(existsSync(`${claudeCfg}.bak`), true);
      assert.equal(existsSync(`${wbCfg}.bak`), true);

      const parsed = JSON.parse(readFileSync(claudeCfg, 'utf8')) as {
        mcpServers: Record<string, { command: string; args: string[] }>;
      };
      assert.ok(parsed.mcpServers.existing);
      assert.ok(parsed.mcpServers['typepoint-tmpa']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
