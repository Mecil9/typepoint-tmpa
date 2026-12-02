#!/usr/bin/env node
/**
 * Read-only reference importer for multi-agent Markdown + JSON coordination directories.
 * Reads legacy ledgers (node plans, issues, page progress, team groups, KB index, token stats, events)
 * and imports them into a target TypePoint Multi-Agents (.tmpa/hub.db) workspace without modifying the source.
 *
 * Usage:
 *   node examples/importers/reviews-v3-migrator.mjs --src <source-dir> --dst <target-dir> [--dry-run]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  let src = '';
  let dst = '';
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--src' && argv[i + 1]) {
      src = argv[++i];
    } else if (argv[i] === '--dst' && argv[i + 1]) {
      dst = argv[++i];
    } else if (argv[i] === '--dry-run') {
      dryRun = true;
    }
  }
  return { src: src ? resolve(src) : '', dst: dst ? resolve(dst) : '', dryRun };
}

function safeJson(filePath, fallback = null) {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function mapTargetState(s) {
  const valid = new Set(['done', 'synced', 'doing', 'testing', 'verify', 'part', 'defect', 'todo', 'future', 'diff', 'only']);
  if (s === 'macOnly') return 'only';
  return valid.has(s) ? s : 'todo';
}

function mapSeverity(raw) {
  if (/阻断|blocker|p0/i.test(raw)) return 'blocker';
  if (/高|high|p1/i.test(raw)) return 'high';
  if (/低|low|p3/i.test(raw)) return 'low';
  return 'medium';
}

function mapIssueStatus(raw, closed) {
  if (closed || /已关闭|closed/i.test(raw)) return 'closed';
  if (/定位/i.test(raw)) return 'locating';
  if (/修复/i.test(raw)) return 'fixing';
  if (/验证|verify/i.test(raw)) return 'verify';
  if (/观察/i.test(raw)) return 'watching';
  if (/待做/i.test(raw)) return 'todo';
  return 'new';
}

function mapPageStatus(raw) {
  if (raw === '测过') return 'ok';
  if (raw === '待测') return 'test';
  if (raw === '已合并') return 'done';
  if (raw === '待合并') return 'merge';
  if (raw === '待初审') return 'rev';
  if (raw === '开发中') return 'dev';
  return 'prep';
}

function mapKbKind(raw) {
  if (raw === '交付') return 'delivery';
  if (raw === '初审') return 'review';
  if (raw === '方案分析') return 'analysis';
  if (raw === '现场') return 'evidence';
  if (raw === '正式资料') return 'spec';
  if (raw === '规则') return 'rule';
  return 'doc';
}

function parseIssuesMd(filePath) {
  if (!existsSync(filePath)) return [];
  const lines = readFileSync(filePath, 'utf8').split('\n');
  const out = [];
  for (const line of lines) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s*(ISS-\d+)\s+(.+)$/);
    if (!m) continue;
    const closed = m[1].toLowerCase() === 'x';
    const id = m[2];
    const parts = m[3].split('|').map((p) => p.trim());
    const title = parts[0] || id;
    const sev = mapSeverity(parts[1] || '');
    const status = mapIssueStatus(parts[2] || '', closed);
    const owner = parts[3] ? parts[3].replace(/（.*?）/g, '').trim().slice(0, 32) : null;
    const msPart = parts.find((p) => /^里程碑[:：]/.test(p));
    const milestone = msPart ? msPart.replace(/^里程碑[:：]/, '').trim() : null;
    out.push({
      id,
      title,
      severity: sev,
      status,
      group: sev === 'blocker' || sev === 'high' ? 'S1 Risk' : 'General',
      owner,
      milestone,
      foundAt: parts[4] || null,
      rootCause: parts[5] && parts[5] !== '—' ? parts[5] : null,
      resolution: parts[6] || null,
      refs: [],
      closed,
    });
  }
  const byId = new Map();
  for (const row of out) byId.set(row.id, row);
  return [...byId.values()];
}

async function main() {
  const { src, dst, dryRun } = parseArgs(process.argv.slice(2));
  if (!src || (!dst && !dryRun)) {
    console.error('Usage: reviews-v3-migrator.mjs --src <source-dir> --dst <target-dir> [--dry-run]');
    process.exit(2);
  }

  const fp = safeJson(join(src, '规划', '功能点计划.json'));
  const checksRaw = safeJson(join(src, '规划', '功能点勾选.json'), {});
  const pagesRaw = safeJson(join(src, '规划', 'D97-页面进度.json'));
  const tokenRaw = safeJson(join(src, 'token用量.json'));
  const kbRaw = safeJson(join(src, '知识库索引.json'));
  const mapRaw = safeJson(join(src, 'tp-multi-agents', '面板全景.json'));
  const issues = parseIssuesMd(join(src, '问题清单.md'));

  const nodePlan = fp
    ? {
        updatedAt: String(fp['更新于'] || ''),
        currentNodeId: String(fp['总览']?.node || fp.nodes?.[0]?.id || 'n1'),
        now: String(fp['总览']?.now || ''),
        next: String(fp['总览']?.next || ''),
        band: String(fp['总览']?.band || ''),
        targetNames: ['Mac', 'Windows'],
        nodes: (fp.nodes || []).map((n) => ({
          id: String(n.id),
          name: String(n.name || n.id),
          subtitle: String(n.sub || ''),
          status: n.status === '已完成' ? 'done' : n.status === '进行中' ? 'doing' : 'todo',
          lines: Array.isArray(n.lines) ? n.lines.map(String) : [],
          sectors: (n.sectors || []).map((s) => ({
            name: String(s.name),
            rows: (s.rows || []).map((r) => ({
              id: String(r.id),
              nodeId: String(n.id),
              sector: String(s.name),
              title: String(r.t || r.id),
              status: ['done', 'doing', 'todo', 'future'].includes(r.st) ? r.st : 'todo',
              version: r.v ? String(r.v) : null,
              testHint: r.test ? String(r.test) : null,
              note: r.n ? String(r.n) : null,
              targets: {
                ...(r.mac ? { Mac: { state: mapTargetState(r.mac.s), version: r.mac.v || null, unverified: Boolean(r.mac.chk) } } : {}),
                ...(r.win ? { Windows: { state: mapTargetState(r.win.s), version: r.win.v || null, unverified: Boolean(r.win.chk) } } : {}),
              },
            })),
          })),
        })),
      }
    : null;

  const kbDocs = (kbRaw?.docs || []).slice(0, 120).map((d, idx) => ({
    id: `KB-${String(idx + 1).padStart(3, '0')}`,
    title: String(d.title || d.path),
    kind: mapKbKind(d.type),
    path: String(d.path),
    summary: `${d.type || 'doc'} (${d.size || 0} bytes)`,
    tags: [...(d.refs?.feat || []).slice(0, 3), ...(d.refs?.ver || []).slice(0, 2)].map(String),
    refs: [...(d.refs?.iss || []), ...(d.refs?.doc || [])].slice(0, 5).map(String),
    updatedAt: Number(d.mtime) || Math.round(Date.now() / 1000),
    citedCount: (d.refs?.path?.length || 0) + (d.refs?.iss?.length || 0) + (d.refs?.todo?.length || 0),
  }));

  const pages = (pagesRaw?.pages || []).map((p) => ({
    id: String(p.id),
    stepOrder: Number(p.order) || 1,
    stepName: String(p.step || ''),
    round: Number(p.round) || 1,
    name: String(p.name || p.id),
    owner: String(p.owner || 'lead'),
    partners: Array.isArray(p.partners) ? p.partners.map((pt) => ({ pane: String(pt.pane), role: String(pt.role || '') })) : [],
    status: mapPageStatus(p.status),
    testable: p.testable ? String(p.testable) : null,
    note: p.note ? String(p.note) : null,
  }));

  const summary = {
    source: src,
    dryRun,
    nodePlanNodes: nodePlan?.nodes.length ?? 0,
    nodePlanRows: nodePlan?.nodes.reduce((sum, n) => sum + n.sectors.reduce((a, s) => a + s.rows.length, 0), 0) ?? 0,
    issues: issues.length,
    kbDocs: kbDocs.length,
    pages: pages.length,
    groups: mapRaw?.groups?.length ?? 0,
    hasTokenUsage: Boolean(tokenRaw?.total),
  };

  if (dryRun) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const repoModUrl = pathToFileURL(resolve(import.meta.dirname, '../../dist/src/db/repository.js')).href;
  const { HubRepository } = await import(repoModUrl);
  const repo = HubRepository.init(dst, { name: 'Migrated Workspace', lang: 'zh', verifyMode: 'human', runtime: 'herdr' });

  if (mapRaw?.groups) {
    const agents = [];
    for (const g of mapRaw.groups) {
      for (const p of g.panes || []) {
        const cleanName = String(p.agent || '').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        if (!cleanName || cleanName === 'lead') continue;
        agents.push({
          name: cleanName.slice(0, 32),
          role: String(p.duty || p.product || g.name),
          kind: cleanName.includes('deepseek') ? 'deepseek' : 'codex',
          runtime: 'herdr',
          model: null,
          permission: 'default',
          review: cleanName.includes('deepseek'),
          pane: null,
          session: null,
          createdBy: 'user',
          groupName: String(g.name),
          groupColor: String(g.color || 'cyan'),
          deliverable: p.product ? String(p.product) : null,
        });
      }
    }
    repo.upsertTeam({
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
        groupName: 'Orchestration',
        groupColor: 'blue',
        deliverable: mapRaw.lead?.product ? String(mapRaw.lead.product) : null,
      },
      agents,
    });
  }

  if (nodePlan) repo.setNodePlan(nodePlan);
  for (const [rowId, ck] of Object.entries(checksRaw || {})) {
    if (ck && typeof ck === 'object') repo.setPlanCheck(rowId, true, String(ck.by || 'user'));
  }
  if (issues.length > 0) repo.upsertIssues(issues);
  if (kbDocs.length > 0) repo.upsertKbDocs(kbDocs);
  if (pages.length > 0) repo.upsertPageProgress(pages);
  if (tokenRaw?.total) {
    const mapBucket = (b) => ({
      name: String(b.name),
      sessions: Number(b.sessions) || 0,
      inferred: Number(b.inferred) || 0,
      input: Number(b.input) || 0,
      cacheRead: Number(b.cache_read) || 0,
      cacheWrite: Number(b.cache_write) || 0,
      output: Number(b.output) || 0,
    });
    repo.setTokenUsage({
      generatedAt: Number(tokenRaw.generated_at) || Math.round(Date.now() / 1000),
      total: mapBucket(tokenRaw.total),
      byTool: (tokenRaw.by_tool || []).map(mapBucket),
      byAgent: (tokenRaw.by_agent || []).map(mapBucket),
    });
  }

  repo.close();
  console.log(JSON.stringify({ ...summary, target: dst, imported: true }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
