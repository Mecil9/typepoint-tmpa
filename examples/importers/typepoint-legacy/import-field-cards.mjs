#!/usr/bin/env node
/**
 * TypePoint legacy Field Test Cards importer for tmpa (D26 / part of D19).
 *
 * Reads:
 *   - <src>/现场.json `now[]` (skips `hidden === true` or `status === '暂停'`)
 *   - Optional extra Markdown test card files (`--md <file.md>`, repeatable) using tmpa's generic
 *     `# Title` / `## Group` / `1. Step` Markdown parser.
 *
 * Incremental & progress-safe:
 *   Tracks (mtimeMs, size) in <dst>/.tmpa/import-field-cards-state.json and merges via
 *   `repo.upsertFieldTestCards()` so user step checkmarks and pass/fail verdicts are NEVER wiped.
 *
 * Usage:
 *   node examples/importers/typepoint-legacy/import-field-cards.mjs \
 *     --src /path/to/reviews-v3 --dst /path/to/tpma-workspace [--md /path/to/card.md] [--dry-run] [--force]
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');

function findFieldJsonPath(srcDir) {
  for (const cand of [join(srcDir, '现场.json'), join(srcDir, '规划', '现场.json')]) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

function mapLegacyFieldStatus(raw) {
  const s = String(raw ?? '').trim();
  if (s === '通过' || s === '已过' || s === 'passed' || s === 'done') return 'passed';
  if (s === '有问题' || s === '失败' || s === 'failed') return 'failed';
  if (s === '暂停' || s === 'paused') return 'paused';
  return 'pending';
}

export function mapFieldJsonNowCards(rawJson, parseMarkdown, srcDir) {
  const nowList = Array.isArray(rawJson?.now) ? rawJson.now : [];
  const cards = [];

  for (const item of nowList) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? '').trim();
    if (!id) continue;
    const hidden = Boolean(item.hidden);
    const status = mapLegacyFieldStatus(item.status);
    if (hidden || status === 'paused') continue;

    const rawSteps = Array.isArray(item.steps) ? item.steps : [];
    const steps = rawSteps
      .map((s) => String(s ?? '').trim())
      .filter(Boolean)
      .map((action) => ({ group: '', action }));

    // If `steps` is empty or generic and `card` points to a Markdown test card inside `srcDir`, parse it
    let intro = null;
    let parsedSteps = steps;
    const refPath = typeof item.card === 'string' && item.card.trim() ? item.card.trim() : null;
    if (parsedSteps.length === 0 && refPath && refPath.toLowerCase().endsWith('.md')) {
      const fullMd = join(srcDir, refPath);
      if (existsSync(fullMd)) {
        const mdCard = parseMarkdown(readFileSync(fullMd, 'utf8'), { id, refPath });
        intro = mdCard.intro;
        parsedSteps = mdCard.steps;
      }
    }

    const version =
      (typeof item.pkg === 'string' && item.pkg.trim()) ||
      (typeof item.device === 'string' && item.device.trim()) ||
      null;

    cards.push({
      id,
      title: String(item.title ?? id).trim(),
      version,
      intro,
      status,
      hidden: false,
      steps: parsedSteps,
      passCriteria: typeof item.pass === 'string' && item.pass.trim() ? item.pass.trim() : null,
      stopHint: typeof item.stop === 'string' && item.stop.trim() ? item.stop.trim() : null,
      note: typeof item.note === 'string' && item.note.trim() ? item.note.trim() : null,
      refPath,
      updatedAt: Number(item.status_at) || Math.round(Date.now() / 1000),
    });
  }

  return cards;
}

export async function runImportFieldCards({
  srcDir,
  dstDir,
  mdFiles = [],
  dryRun = false,
  force = false,
  tmpaRoot = REPO_ROOT,
}) {
  const absSrc = srcDir ? resolve(srcDir) : null;
  const absDst = dstDir ? resolve(dstDir) : null;
  const parserMod = await import(pathToFileURL(join(tmpaRoot, 'dist', 'src', 'core', 'fieldTestCards.js')).href);
  const { parseFieldTestCardMarkdown } = parserMod;

  const stateFile = absDst ? join(absDst, '.tmpa', 'import-field-cards-state.json') : null;
  let prevState = {};
  if (stateFile && existsSync(stateFile) && !force) {
    try {
      prevState = JSON.parse(readFileSync(stateFile, 'utf8')) || {};
    } catch {
      prevState = {};
    }
  }

  const nextFiles = {};
  const toUpsert = [];
  let totalScanned = 0;

  // 1. Scan 现场.json
  const fieldJsonPath = absSrc ? findFieldJsonPath(absSrc) : null;
  if (fieldJsonPath) {
    const st = statSync(fieldJsonPath);
    const fp = { mtimeMs: Math.round(st.mtimeMs), size: st.size };
    nextFiles[fieldJsonPath] = fp;
    const prev = prevState.files?.[fieldJsonPath];
    const unchanged = !force && prev && prev.mtimeMs === fp.mtimeMs && prev.size === fp.size;

    const raw = JSON.parse(readFileSync(fieldJsonPath, 'utf8'));
    const cards = mapFieldJsonNowCards(raw, parseFieldTestCardMarkdown, absSrc);
    totalScanned += cards.length;
    if (!unchanged) {
      toUpsert.push(...cards);
    }
  }

  // 2. Optional standalone Markdown test cards (--md)
  for (const rawMdPath of mdFiles) {
    const full = resolve(rawMdPath);
    if (!existsSync(full)) continue;
    const st = statSync(full);
    const fp = { mtimeMs: Math.round(st.mtimeMs), size: st.size };
    nextFiles[full] = fp;
    const prev = prevState.files?.[full];
    const unchanged = !force && prev && prev.mtimeMs === fp.mtimeMs && prev.size === fp.size;
    totalScanned += 1;
    if (!unchanged) {
      const md = readFileSync(full, 'utf8');
      const stem = basename(full, '.md');
      const parentTag = basename(dirname(full));
      const id = `md:${parentTag}:${stem}`;
      toUpsert.push(
        parseFieldTestCardMarkdown(md, {
          id,
          refPath: full,
          updatedAt: Math.round(st.mtimeMs / 1000),
        }),
      );
    }
  }

  if (dryRun || !absDst) {
    return {
      dryRun: true,
      fieldJsonPath,
      totalScanned,
      changedCards: toUpsert.length,
      cards: toUpsert.map((c) => ({ id: c.id, title: c.title, version: c.version, steps: c.steps.length })),
    };
  }

  const { HubRepository } = await import(pathToFileURL(join(tmpaRoot, 'dist', 'src', 'db', 'repository.js')).href);
  const repo = HubRepository.open(absDst);
  try {
    const saved = toUpsert.length > 0 ? repo.upsertFieldTestCards(toUpsert) : [];
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(
      stateFile,
      `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), files: nextFiles }, null, 2)}\n`,
      'utf8',
    );
    const all = repo.listFieldTestCards();
    return {
      dryRun: false,
      fieldJsonPath,
      totalScanned,
      writtenCards: saved.length,
      totalInDb: all.length,
      pendingInDb: all.filter((c) => c.status === 'pending' && !c.hidden).length,
      cards: all.map((c) => ({
        id: c.id,
        title: c.title,
        version: c.version,
        status: c.status,
        checked: c.steps.filter((s) => s.checked).length,
        totalSteps: c.steps.length,
      })),
    };
  } finally {
    repo.close();
  }
}

function collectFlagValues(flagName) {
  const out = [];
  for (let i = 0; i < process.argv.length - 1; i += 1) {
    if (process.argv[i] === flagName) out.push(process.argv[i + 1]);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const srcDir = collectFlagValues('--src')[0] ?? process.env.TYPEPOINT_REVIEWS_DIR ?? '';
  const dstDir = collectFlagValues('--dst')[0] ?? null;
  const mdFiles = collectFlagValues('--md');
  const dryRun = process.argv.includes('--dry-run');
  const force = process.argv.includes('--force');
  const tmpaRoot = collectFlagValues('--tmpa')[0] ?? process.env.TMPA_BUILD ?? REPO_ROOT;

  if (!srcDir && mdFiles.length === 0) {
    console.error(
      'Usage: node import-field-cards.mjs --src <reviews-v3-dir> [--md <card.md>] [--dst <tpma-dir>] [--dry-run] [--force]',
    );
    process.exit(1);
  }

  runImportFieldCards({ srcDir, dstDir, mdFiles, dryRun, force, tmpaRoot })
    .then((res) => console.log(JSON.stringify(res, null, 2)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
