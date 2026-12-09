import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { HubRepository, ImportSummary } from '../db/repository.js';
import type { EventKind, ImportBundleV1, Priority, Step } from '../types.js';

const execute = promisify(execFile);

const PRIORITIES = new Set<Priority>(['P0', 'P1', 'P2', 'P3']);

export class ImportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportValidationError';
  }
}

export function validateBundle(input: unknown): ImportBundleV1 {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ImportValidationError('Bundle must be a JSON object');
  }
  const obj = input as Record<string, unknown>;
  if (obj.version !== 1) {
    throw new ImportValidationError('Bundle version must be 1');
  }
  if (typeof obj.source !== 'string' || !obj.source.trim()) {
    throw new ImportValidationError('Bundle requires a non-empty source string');
  }
  if (obj.plan !== undefined && (!obj.plan || typeof obj.plan !== 'object' || Array.isArray(obj.plan))) {
    throw new ImportValidationError('Bundle plan must be an object');
  }
  const planObj = (obj.plan as Record<string, unknown> | undefined) ?? undefined;
  const milestones = obj.milestones ?? planObj?.milestones;
  const items = obj.items ?? planObj?.items;

  if (milestones !== undefined && !Array.isArray(milestones)) {
    throw new ImportValidationError('Bundle milestones must be an array');
  }
  if (items !== undefined && !Array.isArray(items)) {
    throw new ImportValidationError('Bundle items must be an array');
  }
  if (obj.tasks !== undefined && !Array.isArray(obj.tasks)) {
    throw new ImportValidationError('Bundle tasks must be an array');
  }
  if (obj.issues !== undefined && !Array.isArray(obj.issues)) {
    throw new ImportValidationError('Bundle issues must be an array');
  }
  if (obj.kb !== undefined && !Array.isArray(obj.kb)) {
    throw new ImportValidationError('Bundle kb must be an array');
  }
  if (obj.kbDocs !== undefined && !Array.isArray(obj.kbDocs)) {
    throw new ImportValidationError('Bundle kbDocs must be an array');
  }
  if (obj.reports !== undefined && !Array.isArray(obj.reports)) {
    throw new ImportValidationError('Bundle reports must be an array');
  }
  if (obj.pageProgress !== undefined && !Array.isArray(obj.pageProgress)) {
    throw new ImportValidationError('Bundle pageProgress must be an array');
  }
  if (obj.fieldTestCards !== undefined && !Array.isArray(obj.fieldTestCards)) {
    throw new ImportValidationError('Bundle fieldTestCards must be an array');
  }
  if (obj.prototypeReviews !== undefined && !Array.isArray(obj.prototypeReviews)) {
    throw new ImportValidationError('Bundle prototypeReviews must be an array');
  }
  if (obj.events !== undefined && !Array.isArray(obj.events)) {
    throw new ImportValidationError('Bundle events must be an array');
  }

  for (const item of ((items ?? []) as Array<Record<string, unknown>>)) {
    if (!item || typeof item.externalId !== 'string' || !item.externalId.trim() || typeof item.title !== 'string' || !item.title.trim()) {
      throw new ImportValidationError('Each plan item requires non-empty externalId and title');
    }
    if (item.priority !== undefined && !PRIORITIES.has(item.priority as Priority)) {
      throw new ImportValidationError(`Invalid priority on item ${item.externalId}`);
    }
  }
  return obj as unknown as ImportBundleV1;
}

export function scanMarkdownChecklist(
  filePath: string,
  options: { root?: string; sourceName?: string } = {},
): ImportBundleV1 {
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const relPath = options.root ? relative(options.root, filePath) || basename(filePath) : basename(filePath);
  const milestones: NonNullable<ImportBundleV1['milestones']> = [];
  const items: NonNullable<ImportBundleV1['items']> = [];
  let currentMilestone: string | null = null;
  let itemCounter = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const heading = /^#{1,3}\s+(.+)$/.exec(line.trim());
    if (heading) {
      const title = heading[1].trim();
      const id = `ms-${milestones.length + 1}`;
      milestones.push({ id, title, due: null });
      currentMilestone = id;
      continue;
    }

    const check = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line.trim());
    if (!check) continue;
    itemCounter += 1;
    const done = check[1].toLowerCase() === 'x';
    let rawTitle = check[2].trim();
    let priority: Priority = 'P1';
    const priMatch = /\b(P[0-3])\b/.exec(rawTitle);
    if (priMatch) {
      priority = priMatch[1] as Priority;
      rawTitle = rawTitle.replace(/\[?\bP[0-3]\b\]?/g, '').trim();
    }

    items.push({
      externalId: `${relPath}#${itemCounter}`,
      kind: 'task',
      title: rawTitle,
      priority,
      milestone: currentMilestone,
      source: `${relPath}#L${i + 1}`,
      status: done ? 'done' : 'open',
    });
  }

  return {
    version: 1,
    source: options.sourceName ?? `markdown:${relPath}`,
    milestones,
    items,
  };
}

export function importLegacyTpmaDir(dir: string): ImportBundleV1 {
  const legacyDir = existsSync(join(dir, '.tpma')) ? join(dir, '.tpma') : dir;
  const planFile = join(legacyDir, 'plan.json');
  const tasksFile = join(legacyDir, 'tasks.json');
  const eventsFile = join(legacyDir, 'events.jsonl');

  const bundle: ImportBundleV1 = {
    version: 1,
    source: 'legacy-tpma',
    milestones: [],
    items: [],
    tasks: [],
    events: [],
  };

  if (existsSync(planFile)) {
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
      goal?: string;
      milestones?: Array<{ id: string; title: string; due?: string | null }>;
      items?: Array<{ id: string; title: string; milestone?: string | null; source?: string | null }>;
    };
    bundle.goal = plan.goal;
    bundle.milestones = (plan.milestones ?? []).map((m) => ({
      id: m.id,
      title: m.title,
      due: m.due ?? null,
    }));
    bundle.items = (plan.items ?? []).map((item) => ({
      id: item.id,
      externalId: `legacy-item:${item.id}`,
      kind: 'feature',
      title: item.title,
      priority: 'P1',
      milestone: item.milestone ?? null,
      source: item.source ?? null,
      status: 'open',
    }));
  }

  if (existsSync(tasksFile)) {
    const tState = JSON.parse(readFileSync(tasksFile, 'utf8')) as {
      tasks?: Array<{ id: number; title: string; agent?: string | null; step?: Step; since?: number }>;
    };
    bundle.tasks = (tState.tasks ?? []).map((task) => ({
      externalId: `legacy-task:${task.id}`,
      title: task.title,
      agent: task.agent ?? null,
      step: task.step ?? 'queued',
      ts: task.since,
    }));
  }

  if (existsSync(eventsFile)) {
    const lines = readFileSync(eventsFile, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    bundle.events = lines.map((line) => {
      const rec = JSON.parse(line) as {
        ts: number;
        who: string;
        kind: EventKind;
        text: string;
        task?: number | null;
        to?: string | null;
        file?: string | null;
      };
      return {
        ts: rec.ts,
        who: rec.who,
        kind: rec.kind,
        text: rec.text,
        task: rec.task ?? null,
        to: rec.to ?? null,
        file: rec.file ?? null,
      };
    });
  }

  return bundle;
}

export async function importGithubIssues(
  cwd: string,
  options: { env?: NodeJS.ProcessEnv; limit?: number } = {},
): Promise<ImportBundleV1> {
  const { stdout } = await execute(
    'gh',
    ['issue', 'list', '--limit', String(options.limit ?? 100), '--json', 'number,title,state,labels,milestone,url'],
    { cwd, env: options.env ?? process.env, shell: false, timeout: 15000 },
  );
  const issues = JSON.parse(stdout) as Array<{
    number: number;
    title: string;
    state: string;
    labels?: Array<{ name: string }>;
    milestone?: { title: string; dueOn?: string | null } | null;
    url?: string;
  }>;

  const milestonesMap = new Map<string, { id: string; title: string; due: string | null }>();
  const items: NonNullable<ImportBundleV1['items']> = [];

  for (const issue of issues) {
    let milestoneId: string | null = null;
    if (issue.milestone?.title) {
      milestoneId = issue.milestone.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'gh-ms';
      if (!milestonesMap.has(milestoneId)) {
        milestonesMap.set(milestoneId, {
          id: milestoneId,
          title: issue.milestone.title,
          due: issue.milestone.dueOn ? issue.milestone.dueOn.slice(0, 10) : null,
        });
      }
    }
    const labelNames = (issue.labels ?? []).map((l) => l.name.toUpperCase());
    const priority: Priority =
      labelNames.includes('P0') || labelNames.includes('CRITICAL')
        ? 'P0'
        : labelNames.includes('P2')
          ? 'P2'
          : labelNames.includes('P3')
            ? 'P3'
            : 'P1';

    items.push({
      externalId: `GH-${issue.number}`,
      kind: 'issue',
      title: issue.title,
      priority,
      milestone: milestoneId,
      source: issue.url ?? null,
      status: issue.state === 'CLOSED' ? 'done' : 'open',
    });
  }

  return {
    version: 1,
    source: 'github-issues',
    milestones: [...milestonesMap.values()],
    items,
  };
}

export function applyImportBundle(
  repo: HubRepository,
  input: unknown,
  options: { dryRun?: boolean } = {},
): ImportSummary {
  const bundle = validateBundle(input);
  return repo.importBundle(bundle, { dryRun: Boolean(options.dryRun) });
}
