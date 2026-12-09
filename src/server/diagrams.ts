import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import type { DiagramItem } from '../types.js';

const PREVIEW_ASSET_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

export function mimeTypeForPreviewAsset(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return PREVIEW_ASSET_MIME[ext] ?? 'application/octet-stream';
}

export function isAllowedPreviewAsset(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  return Object.prototype.hasOwnProperty.call(PREVIEW_ASSET_MIME, ext);
}

export interface DiagramSourceInput {
  id: string;
  label: string;
  path: string;
  category?: 'diagram' | 'prototype';
}

const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', '.DS_Store', '.next', 'dist', 'build', '.tmpa']);

function isInsideRoot(rootReal: string, targetReal: string): boolean {
  if (targetReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : `${rootReal}${sep}`;
  return targetReal.startsWith(prefix);
}

function toPosixPath(rel: string): string {
  return rel.split(sep).join('/');
}

function normalizeSources(inputs: ReadonlyArray<string | DiagramSourceInput>): DiagramSourceInput[] {
  const out: DiagramSourceInput[] = [];
  const usedIds = new Set<string>();
  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    if (typeof item === 'string') {
      if (!item) continue;
      let id = basename(item) || `dir-${i + 1}`;
      if (usedIds.has(id)) {
        let n = 2;
        while (usedIds.has(`${id}-${n}`)) n += 1;
        id = `${id}-${n}`;
      }
      usedIds.add(id);
      out.push({ id, label: basename(item) || id, path: item, category: 'diagram' });
    } else if (item && item.path) {
      let id = item.id || basename(item.path) || `dir-${i + 1}`;
      if (usedIds.has(id)) {
        let n = 2;
        while (usedIds.has(`${id}-${n}`)) n += 1;
        id = `${id}-${n}`;
      }
      usedIds.add(id);
      out.push({
        id,
        label: item.label || id,
        path: item.path,
        category: item.category ?? 'diagram',
      });
    }
  }
  return out;
}

function extractHtmlTitle(filePath: string, fallback: string): string {
  try {
    const head = readFileSync(filePath, 'utf8').slice(0, 4096);
    const m = head.match(/<title>([^<]+)<\/title>/i);
    return m ? m[1].trim() : fallback;
  } catch {
    return fallback;
  }
}

function encodeRoutePath(key: string): string {
  return key
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * D13: Recursively scan configured diagram and prototype roots for `.html` files.
 * Follows symlinks ONLY when their resolved realpath stays strictly inside the configured root directory,
 * and guards against directory symlink cycles.
 */
export function listDiagrams(
  dirsOrSources: ReadonlyArray<string | DiagramSourceInput>,
  options: { category?: 'diagram' | 'prototype' | 'all' } = {},
): DiagramItem[] {
  const sources = normalizeSources(dirsOrSources);
  const filterCat = options.category ?? 'all';
  const multiSource = sources.length > 1;
  const seenKeys = new Set<string>();
  const seenRealFiles = new Set<string>();
  const items: DiagramItem[] = [];

  for (const source of sources) {
    if (filterCat !== 'all' && source.category !== filterCat) continue;
    if (!source.path || !existsSync(source.path)) continue;

    let rootReal: string;
    try {
      rootReal = realpathSync(source.path);
      if (!statSync(rootReal).isDirectory()) continue;
    } catch {
      continue;
    }

    const visitedDirs = new Set<string>();

    const walk = (curDir: string) => {
      let curReal: string;
      try {
        curReal = realpathSync(curDir);
      } catch {
        return;
      }
      if (!isInsideRoot(rootReal, curReal)) return;
      if (visitedDirs.has(curReal)) return;
      visitedDirs.add(curReal);

      let entries;
      try {
        entries = readdirSync(curDir, { withFileTypes: true });
      } catch {
        return;
      }

      // Process real files/dirs before symlinks so canonical nested paths take precedence over in-root alias symlinks.
      entries.sort((a, b) => {
        const aLink = a.isSymbolicLink() ? 1 : 0;
        const bLink = b.isSymbolicLink() ? 1 : 0;
        if (aLink !== bLink) return aLink - bLink;
        return a.name.localeCompare(b.name);
      });

      for (const entry of entries) {
        const name = entry.name;
        if (!name || SKIP_DIR_NAMES.has(name) || name.startsWith('.')) continue;

        const fullPath = join(curDir, name);
        let targetReal: string;
        let st;
        try {
          targetReal = realpathSync(fullPath);
          if (!isInsideRoot(rootReal, targetReal)) {
            // Symlink escapes configured root — strictly rejected.
            continue;
          }
          st = statSync(targetReal);
        } catch {
          continue;
        }

        if (st.isDirectory()) {
          walk(fullPath);
          continue;
        }

        if (!st.isFile() || !name.toLowerCase().endsWith('.html')) continue;

        const relPath = toPosixPath(relative(source.path, fullPath));
        const routeKey = multiSource ? `${source.id}/${relPath}` : relPath;
        const displayName = seenKeys.has(relPath) ? routeKey : relPath;
        if (seenKeys.has(routeKey) || seenRealFiles.has(`${source.category}:${targetReal}`)) continue;
        seenKeys.add(routeKey);
        seenKeys.add(displayName);
        seenRealFiles.add(`${source.category}:${targetReal}`);

        const mtime = Math.round(st.mtimeMs / 1000);
        const fileDir = dirname(fullPath);
        const stem = name.slice(0, -'.html'.length);
        const folderRaw = toPosixPath(dirname(relPath));
        const folder = folderRaw === '.' ? '' : folderRaw;

        const sideSources: Array<{ name: string; mtime: number }> = [];
        let rendererType: string | null = null;
        for (const suffix of ['.json', '.architecture.json', '.sequence.json', '.dataflow.json', '.state.json']) {
          const candidate = `${stem}${suffix}`;
          const candidatePath = join(fileDir, candidate);
          if (existsSync(candidatePath)) {
            try {
              const candReal = realpathSync(candidatePath);
              if (!isInsideRoot(rootReal, candReal)) continue;
              const cst = statSync(candReal);
              if (cst.isFile()) {
                sideSources.push({ name: candidate, mtime: Math.round(cst.mtimeMs / 1000) });
                rendererType = suffix.includes('sequence')
                  ? 'sequence'
                  : suffix.includes('dataflow')
                    ? 'dataflow'
                    : suffix.includes('state')
                      ? 'state'
                      : 'architecture';
              }
            } catch {
              // Ignore unreadable source metadata.
            }
          }
        }

        const stale = sideSources.some((s) => s.mtime > mtime);
        items.push({
          name: displayName,
          relPath,
          title: extractHtmlTitle(targetReal, stem),
          path: `/api/diagrams/file/${encodeRoutePath(routeKey)}`,
          mtime,
          sources: sideSources,
          stale,
          rendererType,
          category: source.category ?? 'diagram',
          sourceId: source.id,
          sourceLabel: source.label,
          folder,
        });
      }
    };

    walk(source.path);
  }

  return items.sort((a, b) => b.mtime - a.mtime);
}

/**
 * D13: Resolve a diagram/prototype HTML file by relative path (with optional `<sourceId>/` prefix).
 * Rejects path traversal (`..`, null bytes, backslashes) and any symlink resolving outside the
 * configured root directory.
 */
export function resolveDiagramFile(
  dirsOrSources: ReadonlyArray<string | DiagramSourceInput>,
  requestedPath: string,
): string | null {
  if (!requestedPath || requestedPath.includes('\0') || requestedPath.includes('\\')) {
    return null;
  }

  let decodedSegments: string[];
  try {
    decodedSegments = requestedPath
      .split('/')
      .filter((s) => s.length > 0)
      .map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }

  if (decodedSegments.length === 0) return null;
  for (const seg of decodedSegments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\0')) {
      return null;
    }
  }

  const lastSeg = decodedSegments.at(-1)!;
  if (!isAllowedPreviewAsset(lastSeg)) return null;

  const sources = normalizeSources(dirsOrSources);

  const tryResolveInSource = (source: DiagramSourceInput, relSegments: string[]): string | null => {
    if (!source.path || !existsSync(source.path) || relSegments.length === 0) return null;
    try {
      const rootReal = realpathSync(source.path);
      const candidate = resolve(source.path, ...relSegments);
      const targetReal = realpathSync(candidate);
      if (isInsideRoot(rootReal, targetReal) && statSync(targetReal).isFile()) {
        return targetReal;
      }
    } catch {
      return null;
    }
    return null;
  };

  // 1. Check `<sourceId>/<relPath...>` match first when multi-segment.
  if (decodedSegments.length >= 2) {
    const [prefix, ...rest] = decodedSegments;
    const matchedSource = sources.find((s) => s.id === prefix);
    if (matchedSource) {
      const hit = tryResolveInSource(matchedSource, rest);
      if (hit) return hit;
    }
  }

  // 2. Fallback: match relative path directly inside any configured source (preserves single-source & flat links).
  for (const source of sources) {
    const hit = tryResolveInSource(source, decodedSegments);
    if (hit) return hit;
  }

  return null;
}

/**
 * Safely resolve the registered prototype HTML file or a relative sibling asset (images/CSS/JS)
 * strictly within the registered HTML file's parent directory.
 */
export function resolveRegisteredPrototypeAsset(
  registeredHtmlPath: string,
  requestedRelPath: string,
): string | null {
  if (!registeredHtmlPath || !requestedRelPath || requestedRelPath.includes('\0') || requestedRelPath.includes('\\')) {
    return null;
  }
  if (!existsSync(registeredHtmlPath)) return null;

  let decodedSegments: string[];
  try {
    decodedSegments = requestedRelPath
      .split('/')
      .filter((s) => s.length > 0)
      .map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  if (decodedSegments.length === 0) return null;
  for (const seg of decodedSegments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('/') || seg.includes('\\') || seg.includes('\0')) {
      return null;
    }
  }
  const lastSeg = decodedSegments.at(-1)!;
  if (!isAllowedPreviewAsset(lastSeg)) return null;

  try {
    const htmlReal = realpathSync(registeredHtmlPath);
    if (!statSync(htmlReal).isFile()) return null;
    const parentReal = dirname(htmlReal);
    const candidate = resolve(parentReal, ...decodedSegments);
    const targetReal = realpathSync(candidate);
    if (isInsideRoot(parentReal, targetReal) && statSync(targetReal).isFile()) {
      return targetReal;
    }
  } catch {
    return null;
  }
  return null;
}
