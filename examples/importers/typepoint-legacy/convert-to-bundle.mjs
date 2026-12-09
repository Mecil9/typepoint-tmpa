#!/usr/bin/env node
/**
 * D19: TypePoint Legacy -> Universal tmpa ImportBundleV1 Converter
 *
 * Lives strictly under `examples/importers/typepoint-legacy/` so tmpa core remains 100% generic.
 * Converts TypePoint's legacy `reviews-v3/` files into the standard `ImportBundleV1` JSON format
 * documented in `docs/IMPORT-FORMAT.md`.
 *
 * Usage:
 *   # Generate a universal JSON bundle file
 *   node examples/importers/typepoint-legacy/convert-to-bundle.mjs \
 *     --src /path/to/TypePoint/typepoint-app/reviews-v3 \
 *     --repo /path/to/TypePoint \
 *     --out /tmp/typepoint-bundle.json
 *
 *   # Or dry-run / apply directly to a tmpa project copy
 *   node examples/importers/typepoint-legacy/convert-to-bundle.mjs \
 *     --src /path/to/TypePoint/typepoint-app/reviews-v3 \
 *     --repo /path/to/TypePoint \
 *     --dst /path/to/copy-of-tmpa-project \
 *     --dry-run
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mapFieldJsonNowCards } from './import-field-cards.mjs';
import { scanLegacyReportsAndTokens } from './import-reports-tokens.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

const PAGE_STATUS_MAP = {
  准备中: 'prep',
  开发中: 'dev',
  待初审: 'rev',
  待合并: 'merge',
  已合并: 'done',
  待测: 'test',
  测过: 'ok',
};

const VALID_EVENT_KINDS = new Set([
  'dispatch',
  'start',
  'progress',
  'deliver',
  'review',
  'accept',
  'verify_pass',
  'verify_reject',
  'blocked',
  'unblock',
  'done',
  'you',
  'note',
  'ruling',
  'chat',
]);

function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function parsePriority(text) {
  const m = /\b(P[0-3])\b/.exec(text || '');
  return m ? m[1] : 'P1';
}

function mapLegacyAlias(name, aliasMap) {
  if (!name || typeof name !== 'string') return '';
  const trimmed = name.trim();
  return aliasMap[trimmed] || trimmed;
}

/**
 * Parse recent events from `事件.jsonl` and collect proven dispatch/active claim signals (D22 + D25).
 */
export function parseLegacyEvents(srcDir, maxEvents = 500) {
  const filePath = join(srcDir, '事件.jsonl');
  if (!existsSync(filePath)) return { events: [], claimedByCode: new Map(), activeCodeSet: new Set() };

  const lines = readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);

  const recentLines = lines.slice(-maxEvents);
  const events = [];
  const claimedByCode = new Map();
  const activeCodeSet = new Set();
  const claimRe = /^(?:【总控→([^】]+)】|(?:\[(?:通知|裁定)\]\s*)?(?:裁定|通知)\s+([a-zA-Z0-9_\u4e00-\u9fff-]+)[：:])/;
  const codeRe = /\b([A-Z]{2,6}-\d{2,4})\b/g;

  for (const line of recentLines) {
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      continue;
    }
    const ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : Math.round(Date.now() / 1000);
    const kind = VALID_EVENT_KINDS.has(raw.kind) ? raw.kind : 'note';
    const text = String(raw.text ?? '').trim();
    const who = String(raw.who ?? 'legacy').trim() || 'legacy';
    const to = typeof raw.to === 'string' && raw.to.trim() ? raw.to.trim() : null;
    events.push({
      ts,
      who,
      kind,
      text: text.slice(0, 1000),
      task: null,
      to,
      file: typeof raw.file === 'string' ? raw.file : null,
    });

    // Extract target pane from `to` or dispatch/ruling/note text
    let targetPane = to;
    if (!targetPane) {
      const m = claimRe.exec(text);
      if (m) targetPane = (m[1] || m[2] || '').trim();
    }
    if (targetPane && !/^(?:controller|deputy|claude|总控|辅控)$/i.test(targetPane)) {
      codeRe.lastIndex = 0;
      let cm;
      while ((cm = codeRe.exec(text)) !== null) {
        const code = cm[1];
        claimedByCode.set(code, targetPane);
        if (kind === 'dispatch' || kind === 'start' || kind === 'progress') {
          activeCodeSet.add(code);
        }
      }
    }
  }

  return { events, claimedByCode, activeCodeSet };
}

/**
 * Build a complete `ImportBundleV1` object from a TypePoint `reviews-v3/` directory.
 */
export async function buildTypePointBundle({
  srcDir,
  repoRoot = null,
  tmpaRoot = REPO_ROOT,
  maxEvents = 500,
  mdCardPaths = [],
} = {}) {
  const absSrc = resolve(srcDir);
  const absRepo = repoRoot ? resolve(repoRoot) : resolve(absSrc, '../..');
  const aliasRaw = readJsonSafe(join(absSrc, '规划', 'tools', 'agent-aliases.json'));
  const aliasMap = (aliasRaw && typeof aliasRaw['旧→新'] === 'object' ? aliasRaw['旧→新'] : {}) ?? {};

  // 1. Plan, milestones, currentMilestone (D8), and feature items from `规划/功能点计划.json`
  const featurePlanRaw = readJsonSafe(join(absSrc, '规划', '功能点计划.json'));
  const overview = featurePlanRaw?.['总览'] ?? {};
  const goal = String(overview.now || overview.band || '').trim() || undefined;
  const currentMilestone = typeof overview.node === 'string' && overview.node.trim() ? overview.node.trim() : null;

  const { events, claimedByCode, activeCodeSet } = parseLegacyEvents(absSrc, maxEvents);

  const milestones = [];
  const items = [];
  const tasks = [];

  for (const node of featurePlanRaw?.nodes ?? []) {
    if (!node || !node.id) continue;
    const title = node.sub ? `${node.name}：${node.sub}` : String(node.name || node.id);
    milestones.push({ id: String(node.id), title, due: null });

    for (const sector of node.sectors ?? []) {
      const sectorName = String(sector?.name ?? '');
      for (const row of sector?.rows ?? []) {
        if (!row || !row.id) continue;
        const code = String(row.id);
        const rawTitle = String(row.t || code).trim();
        const st = String(row.st || 'todo').toLowerCase();
        const itemStatus = st === 'done' ? 'done' : st === 'doing' ? 'in_progress' : 'open';
        const priority = parsePriority(rawTitle);

        items.push({
          externalId: `feat:${code}`,
          kind: 'feature',
          title: `${code} ${rawTitle}`,
          priority,
          milestone: String(node.id),
          source: sectorName || null,
          acceptanceCriteria: typeof row.test === 'string' ? row.test : null,
          status: itemStatus,
        });

        // Create queue/active task entries for non-done rows; D22: only mark `working` if proven by active event/dispatch
        if (itemStatus !== 'done') {
          const explicitOwner = mapLegacyAlias(row.owner || row.pane || row['面板'] || '', aliasMap);
          const assignee = explicitOwner || claimedByCode.get(code) || null;
          const isProvenWorking = st === 'doing' && (activeCodeSet.has(code) || Boolean(assignee));
          tasks.push({
            externalId: `feat:${code}`,
            title: `${code} ${rawTitle}`,
            step: isProvenWorking ? 'working' : 'queued',
            assignee,
            priority,
            milestoneId: String(node.id),
            planItemExternalId: `feat:${code}`,
          });
        }
      }
    }
  }

  // 2. Page progress (`规划/D97-页面进度.json`) with legacy alias normalization
  const d97 = readJsonSafe(join(absSrc, '规划', 'D97-页面进度.json'));
  const pageProgress = [];
  for (const p of d97?.pages ?? []) {
    if (!p || !p.id) continue;
    pageProgress.push({
      id: String(p.id),
      stepOrder: Number(p.order ?? 0),
      stepName: String(p.step ?? ''),
      round: Number(p.round ?? 1),
      name: String(p.name ?? p.id),
      owner: mapLegacyAlias(p.owner, aliasMap) || 'unassigned',
      partners: Array.isArray(p.partners)
        ? p.partners.map((pt) => ({
            pane: mapLegacyAlias(pt?.pane, aliasMap) || String(pt?.pane ?? ''),
            role: String(pt?.role ?? ''),
          }))
        : [],
      status: PAGE_STATUS_MAP[p.status] || 'prep',
      testable: p.testable ? String(p.testable) : null,
      note: p.note ? String(p.note) : null,
    });
  }

  // 3. Reports (5 categories) & Token Usage (100B+ BigInt safe)
  const reportScan = scanLegacyReportsAndTokens(absSrc, {}, { force: true });

  // 4. Field Test Cards (`现场.json` + optional Markdown cards)
  const fieldCardsMod = await import(pathToFileURL(join(tmpaRoot, 'dist/src/core/fieldTestCards.js')).href);
  const fieldRaw = readJsonSafe(join(absSrc, '现场.json'));
  const fieldTestCards = fieldRaw
    ? mapFieldJsonNowCards(fieldRaw, fieldCardsMod.parseFieldTestCardMarkdown, absSrc)
    : [];
  for (const mdPath of mdCardPaths) {
    if (!existsSync(mdPath)) continue;
    const md = readFileSync(mdPath, 'utf8');
    fieldTestCards.push(
      fieldCardsMod.parseFieldTestCardMarkdown(md, {
        id: `md:${mdPath.split('/').pop()?.replace(/\.md$/i, '') || 'card'}`,
        refPath: mdPath,
      }),
    );
  }

  // 5. Sources configuration (multi-repo Git, diagrams, prototypes, KB)
  const gitRepos = [{ id: 'main', name: 'TypePoint (main)', path: absRepo }];
  const subRepo = join(absRepo, 'typept');
  if (existsSync(subRepo)) {
    gitRepos.push({ id: 'typept', name: 'typept', path: subRepo });
  }

  return {
    version: 1,
    source: 'typepoint-legacy',
    goal,
    currentMilestone,
    sources: {
      gitRepos,
      diagramDirs: [{ id: 'plan-diagrams', label: '规划/图', path: join(absSrc, '规划', '图') }],
      prototypeDirs: [{ id: 'ui-prototype', label: 'ui-prototype', path: join(absSrc, 'ui-prototype') }],
      kbRoots: [{ id: 'reviews-v3', label: 'reviews-v3', path: absSrc }],
      workflowGates: {
        prdPaths: [join(absSrc, '规划', '节点计划.md')],
        archPaths: [join(absSrc, '规划', '图')],
      },
    },
    plan: {
      goal,
      currentMilestone,
      milestones,
      items,
    },
    tasks,
    events,
    reports: reportScan.changedReports,
    tokenUsage: reportScan.tokenUsage,
    pageProgress,
    fieldTestCards,
  };
}

function parseCliArgs(argv) {
  const args = { src: '', repo: '', out: '', dst: '', dryRun: false, maxEvents: 500, mdCards: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const cur = argv[i];
    if (cur === '--src') args.src = argv[++i] ?? '';
    else if (cur === '--repo') args.repo = argv[++i] ?? '';
    else if (cur === '--out') args.out = argv[++i] ?? '';
    else if (cur === '--dst') args.dst = argv[++i] ?? '';
    else if (cur === '--dry-run') args.dryRun = true;
    else if (cur === '--max-events') args.maxEvents = Number(argv[++i] ?? '500') || 500;
    else if (cur === '--md') args.mdCards.push(argv[++i] ?? '');
  }
  return args;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.src) {
    console.error('Usage: node convert-to-bundle.mjs --src <reviews-v3-dir> [--repo <git-root>] [--out <bundle.json>] [--dst <tmpa-dir>] [--dry-run]');
    process.exit(1);
  }
  const bundle = await buildTypePointBundle({
    srcDir: args.src,
    repoRoot: args.repo || null,
    maxEvents: args.maxEvents,
    mdCardPaths: args.mdCards.filter(Boolean),
  });

  if (args.out) {
    writeFileSync(resolve(args.out), JSON.stringify(bundle, null, 2), 'utf8');
  }

  let applySummary = null;
  if (args.dst) {
    const repoMod = await import(pathToFileURL(join(REPO_ROOT, 'dist/src/db/repository.js')).href);
    const importMod = await import(pathToFileURL(join(REPO_ROOT, 'dist/src/io/import.js')).href);
    const repo = repoMod.HubRepository.open(resolve(args.dst));
    try {
      applySummary = importMod.applyImportBundle(repo, bundle, { dryRun: args.dryRun });
    } finally {
      repo.close();
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        source: bundle.source,
        currentMilestone: bundle.currentMilestone,
        counts: {
          milestones: bundle.plan.milestones.length,
          planItems: bundle.plan.items.length,
          tasks: bundle.tasks.length,
          tasksWorking: bundle.tasks.filter((t) => t.step === 'working').length,
          tasksQueued: bundle.tasks.filter((t) => t.step === 'queued').length,
          tasksWithAssignee: bundle.tasks.filter((t) => Boolean(t.assignee)).length,
          pageProgress: bundle.pageProgress.length,
          reports: bundle.reports.length,
          tokenTotal: bundle.tokenUsage?.total
            ? (bundle.tokenUsage.total.input ?? 0) +
              (bundle.tokenUsage.total.cacheRead ?? 0) +
              (bundle.tokenUsage.total.cacheWrite ?? 0) +
              (bundle.tokenUsage.total.output ?? 0)
            : null,
          fieldTestCards: bundle.fieldTestCards.length,
          events: bundle.events.length,
        },
        ...(args.out ? { outFile: resolve(args.out) } : {}),
        ...(applySummary ? { applySummary } : {}),
      },
      null,
      2,
    ),
  );
}
