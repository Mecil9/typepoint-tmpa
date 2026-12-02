#!/usr/bin/env node
/**
 * Generic multi-file Markdown/JSON board migrator -> ImportBundle v1
 *
 * Usage:
 *   node examples/importers/markdown-board-migrator.mjs --input <board-dir> --output <bundle.json>
 *
 * Reads optional files if present inside <board-dir>:
 *   - ROADMAP.md / TODO.md (milestone headings + checklist items)
 *   - verify.json (array of { title, summary, urgency })
 *   - events.jsonl (JSON lines of { ts, who, kind, text, task })
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  let input = process.cwd();
  let output = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--input' && argv[i + 1]) input = resolve(argv[++i]);
    else if (argv[i] === '--output' && argv[i + 1]) output = resolve(argv[++i]);
  }
  return { input, output };
}

function parseChecklist(file, sourceTag) {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  const milestones = [];
  const items = [];
  let ms = null;
  let seq = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    const h = /^#{1,3}\s+(.+)$/.exec(line);
    if (h) {
      ms = `ms-${milestones.length + 1}`;
      milestones.push({ id: ms, title: h[1].trim(), due: null });
      continue;
    }
    const c = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (!c) continue;
    seq += 1;
    const done = c[1].toLowerCase() === 'x';
    const text = c[2].trim();
    const pri = /\b(P[0-3])\b/.exec(text)?.[1] ?? 'P1';
    items.push({
      externalId: `${sourceTag}:${seq}`,
      kind: 'feature',
      title: text.replace(/\[?\bP[0-3]\b\]?/g, '').trim(),
      priority: pri,
      milestone: ms,
      source: `${sourceTag}#L${i + 1}`,
      status: done ? 'done' : 'open',
    });
  }
  return { milestones, items };
}

function main() {
  const { input, output } = parseArgs(process.argv.slice(2));
  const bundle = {
    version: 1,
    source: 'markdown-board-migrator',
    milestones: [],
    items: [],
    verifyItems: [],
    events: [],
  };

  for (const candidate of ['ROADMAP.md', 'TODO.md']) {
    const file = join(input, candidate);
    if (existsSync(file)) {
      const parsed = parseChecklist(file, candidate);
      bundle.milestones.push(...parsed.milestones);
      bundle.items.push(...parsed.items);
    }
  }

  const verifyFile = join(input, 'verify.json');
  if (existsSync(verifyFile)) {
    const raw = JSON.parse(readFileSync(verifyFile, 'utf8'));
    if (Array.isArray(raw)) {
      bundle.verifyItems = raw.map((x) => ({
        title: String(x.title ?? 'Verify item'),
        summary: String(x.summary ?? ''),
        urgency: x.urgency === 'high' ? 'high' : 'normal',
      }));
    }
  }

  const eventsFile = join(input, 'events.jsonl');
  if (existsSync(eventsFile)) {
    bundle.events = readFileSync(eventsFile, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l));
  }

  const outJson = JSON.stringify(bundle, null, 2) + '\n';
  if (output) writeFileSync(output, outJson, 'utf8');
  else process.stdout.write(outJson);
}

main();
