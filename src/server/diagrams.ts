import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { DiagramItem } from '../types.js';

function extractHtmlTitle(filePath: string, fallback: string): string {
  try {
    const head = readFileSync(filePath, 'utf8').slice(0, 4096);
    const m = head.match(/<title>([^<]+)<\/title>/i);
    return m ? m[1].trim() : fallback;
  } catch {
    return fallback;
  }
}

export function listDiagrams(dirs: string[]): DiagramItem[] {
  const seen = new Set<string>();
  const items: DiagramItem[] = [];

  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.endsWith('.html') || seen.has(entry)) continue;
      const fullPath = join(dir, entry);
      let mtime = 0;
      try {
        const st = statSync(fullPath);
        if (!st.isFile()) continue;
        mtime = Math.round(st.mtimeMs / 1000);
      } catch {
        continue;
      }
      seen.add(entry);

      const stem = entry.slice(0, -'.html'.length);
      const sources: Array<{ name: string; mtime: number }> = [];
      let rendererType: string | null = null;
      for (const suffix of ['.json', '.architecture.json', '.sequence.json', '.dataflow.json', '.state.json']) {
        const candidate = `${stem}${suffix}`;
        const candidatePath = join(dir, candidate);
        if (existsSync(candidatePath)) {
          try {
            const st = statSync(candidatePath);
            if (st.isFile()) {
              sources.push({ name: candidate, mtime: Math.round(st.mtimeMs / 1000) });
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

      const stale = sources.some((s) => s.mtime > mtime);
      items.push({
        name: entry,
        title: extractHtmlTitle(fullPath, stem),
        path: `/api/diagrams/file/${encodeURIComponent(entry)}`,
        mtime,
        sources,
        stale,
        rendererType,
      });
    }
  }

  return items.sort((a, b) => b.mtime - a.mtime);
}

export function resolveDiagramFile(dirs: string[], requestedName: string): string | null {
  if (!requestedName || requestedName.includes('/') || requestedName.includes('\\') || requestedName.includes('..')) {
    return null;
  }
  const safeName = basename(requestedName);
  if (!safeName.endsWith('.html')) return null;

  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    try {
      const base = realpathSync(dir);
      const target = realpathSync(resolve(base, safeName));
      if (target.startsWith(base) && statSync(target).isFile()) {
        return target;
      }
    } catch {
      continue;
    }
  }
  return null;
}
