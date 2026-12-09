#!/usr/bin/env node
/**
 * TypePoint legacy Reports + Token Usage incremental importer for tmpa (part of D19).
 *
 * Reads:
 *   - <src>/报告/日报/*.md       -> kind = 'daily'
 *   - <src>/报告/周报/*.md       -> kind = 'weekly'
 *   - <src>/报告/月报/*.md       -> kind = 'monthly'
 *   - <src>/报告/项目进度/*.md   -> kind = 'progress'
 *   - <src>/报告/事件日报/*.md   -> kind = 'event_daily' (skips .data/ and dotfiles)
 *   - Skips 报告/自用 and hidden/draft directories (e.g. .周报草稿)
 *   - <src>/token用量.json (fallback: <src>/规划/token用量.json) -> token_usage table
 *
 * Incremental:
 *   Tracks file (mtimeMs, size) fingerprints in <dst>/.tmpa/import-reports-state.json so
 *   periodic sync runs (e.g. every 60s) only upsert files that actually changed.
 *
 * Usage:
 *   node examples/importers/typepoint-legacy/import-reports-tokens.mjs \
 *     --src /path/to/reviews-v3 --dst /path/to/tpma-workspace [--dry-run] [--force]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');

export const REPORT_DIR_MAP = [
  { subdir: '日报', kind: 'daily' },
  { subdir: '周报', kind: 'weekly' },
  { subdir: '月报', kind: 'monthly' },
  { subdir: '项目进度', kind: 'progress' },
  { subdir: '事件日报', kind: 'event_daily' },
];

function parsePeriodToEpochSec(period, fallbackMtimeSec) {
  // 1. YYYY-MM-DD
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(period);
  if (m) {
    const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0) / 1000;
    if (Number.isFinite(t)) return t;
  }
  // 2. YYYY-Www (ISO week -> approximate Monday + 6 days)
  m = /^(\d{4})-W(\d{1,2})/i.exec(period);
  if (m) {
    const year = Number(m[1]);
    const week = Number(m[2]);
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const dayOfWeek = jan4.getUTCDay() || 7;
    const week1Mon = jan4.getTime() - (dayOfWeek - 1) * 86400_000;
    const target = week1Mon + (week - 1) * 7 * 86400_000 + 6 * 86400_000;
    return Math.round(target / 1000);
  }
  // 3. YYYY-MM
  m = /^(\d{4})-(\d{2})$/.exec(period);
  if (m) {
    const t = Date.UTC(Number(m[1]), Number(m[2]), 0, 12, 0, 0) / 1000;
    if (Number.isFinite(t)) return t;
  }
  return fallbackMtimeSec;
}

function extractTitle(bodyMd, fallback) {
  for (const line of bodyMd.split('\n').slice(0, 12)) {
    const m = /^#\s+(.+)$/.exec(line.trim());
    if (m && m[1].trim()) return m[1].trim();
  }
  return fallback;
}

function collectMarkdownFiles(rootDir) {
  const out = [];
  if (!existsSync(rootDir)) return out;
  const walk = (dir, relPrefix = '') => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // Skip .data/, hidden dirs/files
      if (entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        out.push({ full, rel, name: entry.name });
      }
    }
  };
  walk(rootDir);
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

function mapTokenBucket(raw, fallbackName = 'unknown') {
  if (!raw || typeof raw !== 'object') {
    return { name: fallbackName, sessions: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  }
  const bucket = {
    name: String(raw.name ?? fallbackName),
    sessions: Number(raw.sessions ?? 0) || 0,
    input: Number(raw.input ?? 0) || 0,
    cacheRead: Number(raw.cache_read ?? raw.cacheRead ?? 0) || 0,
    cacheWrite: Number(raw.cache_write ?? raw.cacheWrite ?? 0) || 0,
    output: Number(raw.output ?? 0) || 0,
  };
  if (raw.inferred !== undefined) {
    bucket.inferred = Number(raw.inferred) || 0;
  }
  return bucket;
}

export function mapLegacyTokenUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const total = mapTokenBucket(raw.total, 'total');
  const byTool = Array.isArray(raw.by_tool ?? raw.byTool)
    ? (raw.by_tool ?? raw.byTool).map((b) => mapTokenBucket(b))
    : [];
  const byAgent = Array.isArray(raw.by_agent ?? raw.byAgent)
    ? (raw.by_agent ?? raw.byAgent).map((b) => mapTokenBucket(b))
    : [];
  const rawByDay = raw.by_day ?? raw.byDay;
  const byDay = Array.isArray(rawByDay) ? rawByDay.map((b) => mapTokenBucket(b)) : undefined;
  const rawByModel = raw.by_model ?? raw.byModel;
  const byModel = Array.isArray(rawByModel) ? rawByModel.map((b) => mapTokenBucket(b)) : undefined;

  return {
    generatedAt: Number(raw.generated_at ?? raw.generatedAt ?? Math.round(Date.now() / 1000)) || Math.round(Date.now() / 1000),
    total,
    ...(byDay && byDay.length > 0 ? { byDay } : {}),
    ...(byModel && byModel.length > 0 ? { byModel } : {}),
    byTool,
    byAgent,
  };
}

export function findTokenUsagePath(srcDir) {
  const candidates = [join(srcDir, 'token用量.json'), join(srcDir, '规划', 'token用量.json')];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function scanLegacyReportsAndTokens(srcDir, prevState = {}, options = {}) {
  const force = Boolean(options.force);
  const reportsRoot = join(srcDir, '报告');
  const countsByKind = {};
  const changedReports = [];
  const nextFilesState = {};
  let totalFiles = 0;
  let totalBytes = 0;

  for (const { subdir, kind } of REPORT_DIR_MAP) {
    const dirPath = join(reportsRoot, subdir);
    const files = collectMarkdownFiles(dirPath);
    countsByKind[kind] = files.length;
    totalFiles += files.length;

    for (const file of files) {
      const st = statSync(file.full);
      const stateKey = `${kind}/${file.rel}`;
      totalBytes += st.size;
      const fp = { mtimeMs: Math.round(st.mtimeMs), size: st.size };
      nextFilesState[stateKey] = fp;

      const prevFp = prevState.files?.[stateKey];
      if (!force && prevFp && prevFp.mtimeMs === fp.mtimeMs && prevFp.size === fp.size) {
        continue;
      }

      const bodyMd = readFileSync(file.full, 'utf8');
      const stem = basename(file.name, '.md');
      const relStem = file.rel.replace(/\.md$/i, '');
      const id = `${kind}:${relStem}`;
      const period = stem;
      const title = extractTitle(bodyMd, stem);
      const createdAt = parsePeriodToEpochSec(period, Math.round(st.mtimeMs / 1000));

      changedReports.push({
        id,
        kind,
        title,
        period,
        bodyMd,
        createdAt,
        dailyCounts: [],
      });
    }
  }

  // Token usage
  const tokenPath = findTokenUsagePath(srcDir);
  let tokenUsage = null;
  let tokenChanged = false;
  let nextTokenState = prevState.token ?? null;
  let tokenTotalBigInt = 0n;

  if (tokenPath) {
    const st = statSync(tokenPath);
    const fp = { path: tokenPath, mtimeMs: Math.round(st.mtimeMs), size: st.size };
    nextTokenState = fp;
    const unchanged =
      !force &&
      prevState.token &&
      prevState.token.mtimeMs === fp.mtimeMs &&
      prevState.token.size === fp.size;

    const raw = JSON.parse(readFileSync(tokenPath, 'utf8'));
    const mapped = mapLegacyTokenUsage(raw);
    if (mapped) {
      tokenTotalBigInt =
        BigInt(Math.trunc(mapped.total.input)) +
        BigInt(Math.trunc(mapped.total.cacheRead)) +
        BigInt(Math.trunc(mapped.total.cacheWrite)) +
        BigInt(Math.trunc(mapped.total.output));
      if (!unchanged) {
        tokenUsage = mapped;
        tokenChanged = true;
      }
    }
  }

  return {
    totalFiles,
    totalBytes,
    countsByKind,
    changedReports,
    tokenPath,
    tokenChanged,
    tokenUsage,
    tokenTotalBigInt,
    nextState: {
      version: 1,
      updatedAt: new Date().toISOString(),
      files: nextFilesState,
      token: nextTokenState,
    },
  };
}

export async function runImportReportsAndTokens({ srcDir, dstDir, dryRun = false, force = false, tmpaRoot = REPO_ROOT }) {
  const absSrc = resolve(srcDir);
  const absDst = dstDir ? resolve(dstDir) : null;
  const stateFile = absDst ? join(absDst, '.tmpa', 'import-reports-state.json') : null;

  let prevState = {};
  if (stateFile && existsSync(stateFile) && !force) {
    try {
      prevState = JSON.parse(readFileSync(stateFile, 'utf8')) || {};
    } catch {
      prevState = {};
    }
  }

  const scan = scanLegacyReportsAndTokens(absSrc, prevState, { force });

  if (dryRun || !absDst) {
    return {
      dryRun: true,
      srcDir: absSrc,
      dstDir: absDst,
      totalReports: scan.totalFiles,
      countsByKind: scan.countsByKind,
      changedReports: scan.changedReports.length,
      totalReportBytes: scan.totalBytes,
      tokenPath: scan.tokenPath,
      tokenChanged: scan.tokenChanged,
      tokenTotal: scan.tokenTotalBigInt.toString(),
      tokenTotalYi: (Number(scan.tokenTotalBigInt / 1_000_000n) / 100).toFixed(2),
    };
  }

  const repoModPath = join(tmpaRoot, 'dist', 'src', 'db', 'repository.js');
  const { HubRepository } = await import(pathToFileURL(repoModPath).href);
  const repo = HubRepository.open(absDst);
  try {
    let writtenReports = 0;
    if (scan.changedReports.length > 0) {
      writtenReports = repo.upsertReportsIncremental(scan.changedReports);
    }
    let writtenToken = false;
    if (scan.tokenChanged && scan.tokenUsage) {
      repo.setTokenUsage(scan.tokenUsage);
      writtenToken = true;
    }

    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, `${JSON.stringify(scan.nextState, null, 2)}\n`, 'utf8');

    const dbStats = repo.getReportStats();
    return {
      dryRun: false,
      srcDir: absSrc,
      dstDir: absDst,
      totalReports: dbStats.total,
      countsByKind: dbStats.countsByKind,
      writtenReports,
      skippedReports: scan.totalFiles - scan.changedReports.length,
      totalReportBytes: scan.totalBytes,
      tokenPath: scan.tokenPath,
      writtenToken,
      tokenTotal: scan.tokenTotalBigInt.toString(),
      tokenTotalYi: (Number(scan.tokenTotalBigInt / 1_000_000n) / 100).toFixed(2),
    };
  } finally {
    repo.close();
  }
}

function cliArg(flagName, fallback = null) {
  const idx = process.argv.indexOf(flagName);
  return idx > 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const srcDir = cliArg('--src', process.env.TYPEPOINT_REVIEWS_DIR || '');
  const dstDir = cliArg('--dst', null);
  const dryRun = process.argv.includes('--dry-run');
  const force = process.argv.includes('--force');
  const tmpaRoot = cliArg('--tmpa', process.env.TMPA_BUILD || REPO_ROOT);

  if (!srcDir) {
    console.error('Usage: node import-reports-tokens.mjs --src <reviews-v3-dir> [--dst <tpma-dir>] [--dry-run] [--force]');
    process.exit(1);
  }

  runImportReportsAndTokens({ srcDir, dstDir, dryRun, force, tmpaRoot })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
