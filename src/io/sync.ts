import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { validatePlanDag } from '../core/tasks.js';
import { HubRepository, RepositoryError } from '../db/repository.js';
import type { Plan, PlanItem, PlanItemKind, Priority, Task } from '../types.js';

export const PLAN_DOC_FILENAME = 'PROJECT-PLAN.md';
export const ARCHITECTURE_DOC_FILENAME = 'ARCHITECTURE.md';

export const GOAL_START_MARKER = '<!-- tmpa:managed:start:goal -->';
export const GOAL_END_MARKER = '<!-- tmpa:managed:end:goal -->';
export const PLAN_START_MARKER = '<!-- tmpa:managed:start:plan -->';
export const PLAN_END_MARKER = '<!-- tmpa:managed:end:plan -->';

export interface SyncToDocsResult {
  file: string;
  created: boolean;
  changed: boolean;
  milestonesWritten: number;
  itemsWritten: number;
}

export interface SyncFromDocsResult {
  file: string;
  found: boolean;
  goalUpdated: boolean;
  milestonesAdded: number;
  milestonesUpdated: number;
  itemsAdded: number;
  itemsUpdated: number;
  tasksTitleSynced: number;
  unchanged: number;
}

export interface KickoffSeedInput {
  goal: string;
  milestones: Array<{ id: string; title: string; due?: string | null }>;
  items: Array<{
    id: string;
    title: string;
    priority?: Priority;
    kind?: PlanItemKind;
    milestone?: string | null;
    acceptanceCriteria?: string | null;
    dependsOn?: string[];
    status?: PlanItem['status'];
  }>;
  architectureMd?: string;
  overwriteArchitecture?: boolean;
}

export interface SeedArtifactsResult {
  planFile: string;
  architectureFile: string | null;
  architectureCreated: boolean;
  planSync: SyncToDocsResult;
}

export interface ParsedPlanItem {
  id: string | null;
  title: string;
  priority: Priority;
  milestone: string | null;
  status: 'open' | 'done';
  dependsOn: string[];
  taskIdHint: number | null;
}

export interface ParsedPlanMarkdown {
  goal: string | null;
  milestones: Array<{ id: string; title: string; due: string | null }>;
  items: ParsedPlanItem[];
}

function defaultDocsDir(repo: HubRepository, docsDir?: string): string {
  return resolve(docsDir ?? join(repo.root, 'docs'));
}

function repoRelativePath(repoRoot: string, absFile: string): string {
  const rel = relative(repoRoot, absFile).replaceAll('\\', '/');
  return rel || PLAN_DOC_FILENAME;
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export function renderManagedGoalBlock(goal: string): string {
  const cleanGoal = goal.trim();
  const goalLine = cleanGoal ? `> Goal: ${cleanGoal}` : '> Goal: (not set)';
  return [GOAL_START_MARKER, goalLine, GOAL_END_MARKER].join('\n');
}

function formatPlanItemLine(item: PlanItem): string {
  const box = item.status === 'done' ? 'x' : ' ';
  const deps = item.dependsOn && item.dependsOn.length > 0 ? ` (depends: ${item.dependsOn.join(', ')})` : '';
  const taskTag = item.taskId != null ? ` <!-- task:#${item.taskId} -->` : '';
  return `- [${box}] [${item.id}] [${item.priority}] ${item.title}${deps}${taskTag}`;
}

export function renderManagedPlanBlock(plan: Plan, _tasks: readonly Task[] = []): string {
  const lines: string[] = [PLAN_START_MARKER];
  const milestoneIds = new Set(plan.milestones.map((m) => m.id));

  if (plan.milestones.length === 0 && plan.items.length === 0) {
    lines.push('_No milestones or plan items yet._');
    lines.push(PLAN_END_MARKER);
    return lines.join('\n');
  }

  for (const ms of plan.milestones) {
    const duePart = ms.due ? ` (Due: ${ms.due})` : '';
    lines.push(`## [${ms.id}] ${ms.title}${duePart}`);
    lines.push('');
    const msItems = plan.items.filter((item) => item.milestone === ms.id);
    if (msItems.length === 0) {
      lines.push('_No items_');
    } else {
      for (const item of msItems) {
        lines.push(formatPlanItemLine(item));
      }
    }
    lines.push('');
  }

  const unassigned = plan.items.filter((item) => !item.milestone || !milestoneIds.has(item.milestone));
  if (unassigned.length > 0) {
    lines.push('## [_unassigned] Backlog');
    lines.push('');
    for (const item of unassigned) {
      lines.push(formatPlanItemLine(item));
    }
    lines.push('');
  }

  while (lines.length > 1 && lines.at(-1) === '') {
    lines.pop();
  }
  lines.push(PLAN_END_MARKER);
  return lines.join('\n');
}

export function replaceOrInsertManagedBlock(
  existing: string,
  startMarker: string,
  endMarker: string,
  blockContent: string,
): string {
  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);
  if (startIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx);
    const after = existing.slice(endIdx + endMarker.length);
    return `${before}${blockContent}${after}`;
  }
  const trimmedEnd = existing.replace(/\s+$/, '');
  const trailing = existing.endsWith('\n') ? '\n' : '';
  if (!trimmedEnd) {
    return `${blockContent}\n`;
  }
  return `${trimmedEnd}\n\n${blockContent}${trailing || '\n'}`;
}

function extractManagedSpan(content: string, startMarker: string, endMarker: string): string | null {
  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);
  if (startIdx === -1 || endIdx <= startIdx) return null;
  return content.slice(startIdx + startMarker.length, endIdx);
}

export function parsePlanMarkdown(content: string): ParsedPlanMarkdown {
  let goal: string | null = null;
  const goalSpan = extractManagedSpan(content, GOAL_START_MARKER, GOAL_END_MARKER);
  if (goalSpan !== null) {
    const goalLines = goalSpan
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (goalLines.length > 0) {
      const rawGoal = goalLines[0].replace(/^>\s*(?:Goal|目标)\s*[:：]\s*/i, '').trim();
      goal = rawGoal === '(not set)' ? '' : rawGoal;
    }
  }

  const planSection = extractManagedSpan(content, PLAN_START_MARKER, PLAN_END_MARKER) ?? content;
  const lines = planSection.split(/\r?\n/);

  const milestones: Array<{ id: string; title: string; due: string | null }> = [];
  const milestoneIdSet = new Set<string>();
  const items: ParsedPlanItem[] = [];
  let currentMilestone: string | null = null;
  let autoMsCounter = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = /^#{2,3}\s+(.+)$/.exec(line);
    if (headingMatch) {
      let headingBody = headingMatch[1].trim();
      let due: string | null = null;
      const dueMatch = /\(Due:\s*([^)]+)\)\s*$/i.exec(headingBody);
      if (dueMatch) {
        due = dueMatch[1].trim() || null;
        headingBody = headingBody.slice(0, dueMatch.index).trim();
      }

      const idMatch = /^\[([^\]]+)\]\s*(.+)$/.exec(headingBody);
      if (idMatch) {
        const msId = idMatch[1].trim();
        const msTitle = idMatch[2].trim();
        if (msId === '_unassigned') {
          currentMilestone = null;
          continue;
        }
        if (msId && msTitle) {
          if (!milestoneIdSet.has(msId)) {
            milestones.push({ id: msId, title: msTitle, due });
            milestoneIdSet.add(msId);
          }
          currentMilestone = msId;
        }
        continue;
      }

      autoMsCounter += 1;
      const slug =
        headingBody
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || `ms-${autoMsCounter}`;
      let msId = slug;
      let suffix = 2;
      while (milestoneIdSet.has(msId)) {
        msId = `${slug}-${suffix}`;
        suffix += 1;
      }
      milestones.push({ id: msId, title: headingBody, due });
      milestoneIdSet.add(msId);
      currentMilestone = msId;
      continue;
    }

    const checkMatch = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (!checkMatch) continue;

    const status: 'open' | 'done' = checkMatch[1].toLowerCase() === 'x' ? 'done' : 'open';
    let rest = checkMatch[2].trim();

    let taskIdHint: number | null = null;
    const taskCommentMatch = /<!--\s*task:#(\d+)\s*-->\s*$/i.exec(rest);
    if (taskCommentMatch) {
      const parsedTaskId = Number(taskCommentMatch[1]);
      if (Number.isSafeInteger(parsedTaskId) && parsedTaskId > 0) {
        taskIdHint = parsedTaskId;
      }
      rest = rest.slice(0, taskCommentMatch.index).trim();
    }

    let dependsOn: string[] = [];
    const depsMatch = /\((?:depends|deps):\s*([^)]+)\)\s*$/i.exec(rest);
    if (depsMatch) {
      const seenDeps = new Set<string>();
      for (const part of depsMatch[1].split(',')) {
        const depId = part.trim();
        if (depId && !seenDeps.has(depId)) {
          seenDeps.add(depId);
          dependsOn.push(depId);
        }
      }
      rest = rest.slice(0, depsMatch.index).trim();
    }

    let id: string | null = null;
    const leadingBracket = /^\[([^\]]+)\]\s*(.*)$/.exec(rest);
    if (leadingBracket && !/^P[0-3]$/i.test(leadingBracket[1].trim())) {
      id = leadingBracket[1].trim() || null;
      rest = leadingBracket[2].trim();
    }

    let priority: Priority = 'P1';
    const bracketPri = /^\[(P[0-3])\]\s*(.*)$/i.exec(rest);
    if (bracketPri) {
      priority = bracketPri[1].toUpperCase() as Priority;
      rest = bracketPri[2].trim();
    } else {
      const barePri = /\b(P[0-3])\b/.exec(rest);
      if (barePri) {
        priority = barePri[1].toUpperCase() as Priority;
        rest = rest.replace(/\[?\bP[0-3]\b\]?/g, '').replace(/\s{2,}/g, ' ').trim();
      }
    }

    if (!rest) continue;

    items.push({
      id,
      title: rest,
      priority,
      milestone: currentMilestone,
      status,
      dependsOn,
      taskIdHint,
    });
  }

  return { goal, milestones, items };
}

export function syncPlanToRepoDocs(repo: HubRepository, docsDir?: string): SyncToDocsResult {
  const dir = defaultDocsDir(repo, docsDir);
  const file = join(dir, PLAN_DOC_FILENAME);
  const project = repo.getProject();
  const plan = repo.getPlan();
  const tasks = repo.getTasks().tasks;

  const goalBlock = renderManagedGoalBlock(plan.goal);
  const planBlock = renderManagedPlanBlock(plan, tasks);

  const existed = existsSync(file);
  let nextContent: string;
  let changed: boolean;

  if (!existed) {
    nextContent = [
      `# ${project.name} — Project Plan`,
      '',
      goalBlock,
      '',
      planBlock,
      '',
      '## Notes',
      '',
      '<!-- Write free-form notes, design rationale, or links below. Managed blocks above are synced with .tmpa/hub.db. -->',
      '',
    ].join('\n');
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, nextContent, 'utf8');
    changed = true;
  } else {
    const existing = readFileSync(file, 'utf8');
    let updated = replaceOrInsertManagedBlock(existing, GOAL_START_MARKER, GOAL_END_MARKER, goalBlock);
    updated = replaceOrInsertManagedBlock(updated, PLAN_START_MARKER, PLAN_END_MARKER, planBlock);
    nextContent = updated;
    changed = existing !== nextContent;
    if (changed) {
      writeFileSync(file, nextContent, 'utf8');
    }
  }

  repo.upsertKbDoc({
    id: 'doc-project-plan',
    title: `${project.name} Project Plan`,
    kind: 'spec',
    path: repoRelativePath(repo.root, file),
    summary: plan.goal ? `Goal: ${plan.goal}` : `${plan.milestones.length} milestones, ${plan.items.length} plan items`,
    tags: ['plan', 'roadmap', 'sync'],
    refs: plan.milestones.map((m) => m.id),
    updatedAt: Math.round(Date.now() / 1000),
    citedCount: 1,
  });

  return {
    file,
    created: !existed,
    changed,
    milestonesWritten: plan.milestones.length,
    itemsWritten: plan.items.length,
  };
}

function allocatePlanItemId(usedIds: Set<string>, startNum: { value: number }): string {
  while (true) {
    const candidate = `P-${String(startNum.value).padStart(3, '0')}`;
    startNum.value += 1;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

export function syncRepoDocsToHub(repo: HubRepository, docsDir?: string): SyncFromDocsResult {
  const dir = defaultDocsDir(repo, docsDir);
  const file = join(dir, PLAN_DOC_FILENAME);
  if (!existsSync(file)) {
    return {
      file,
      found: false,
      goalUpdated: false,
      milestonesAdded: 0,
      milestonesUpdated: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      tasksTitleSynced: 0,
      unchanged: 0,
    };
  }

  const content = readFileSync(file, 'utf8');
  const parsed = parsePlanMarkdown(content);

  return repo.transaction(() => {
    repo.getProject();
    const currentPlan = repo.getPlan();
    const currentTasks = repo.getTasks().tasks;
    const taskById = new Map(currentTasks.map((t) => [t.id, t]));

    let goalUpdated = false;
    const nextGoal = parsed.goal !== null ? parsed.goal : currentPlan.goal;
    if (parsed.goal !== null && parsed.goal !== currentPlan.goal) {
      goalUpdated = true;
    }

    const msMap = new Map(currentPlan.milestones.map((m) => [m.id, { ...m }]));
    const msOrder = currentPlan.milestones.map((m) => m.id);
    let milestonesAdded = 0;
    let milestonesUpdated = 0;

    for (const ms of parsed.milestones) {
      const existing = msMap.get(ms.id);
      if (existing) {
        if (existing.title !== ms.title || (existing.due ?? null) !== (ms.due ?? null)) {
          existing.title = ms.title;
          existing.due = ms.due;
          milestonesUpdated += 1;
        }
      } else {
        msMap.set(ms.id, { id: ms.id, title: ms.title, due: ms.due, order: msOrder.length });
        msOrder.push(ms.id);
        milestonesAdded += 1;
      }
    }

    const existingItems = currentPlan.items.map((item) => ({ ...item, dependsOn: [...(item.dependsOn ?? [])] }));
    const itemById = new Map<string, PlanItem>();
    const itemByExt = new Map<string, PlanItem>();
    const usedItemIds = new Set<string>();
    for (const item of existingItems) {
      itemById.set(item.id, item);
      if (item.externalId) itemByExt.set(item.externalId, item);
      usedItemIds.add(item.id);
    }

    const autoCounter = { value: existingItems.length + 1 };
    let itemsAdded = 0;
    let itemsUpdated = 0;
    let tasksTitleSynced = 0;
    let unchanged = 0;

    const updateTaskStmt = repo.db.prepare(
      `UPDATE tasks SET title = ?, priority = ?, milestone_id = ? WHERE id = ?`,
    );

    for (const pItem of parsed.items) {
      if (pItem.milestone && !msMap.has(pItem.milestone)) {
        msMap.set(pItem.milestone, {
          id: pItem.milestone,
          title: pItem.milestone,
          due: null,
          order: msOrder.length,
        });
        msOrder.push(pItem.milestone);
        milestonesAdded += 1;
      }

      const existing = pItem.id ? itemById.get(pItem.id) ?? itemByExt.get(pItem.id) : undefined;
      if (existing) {
        const boundTask = existing.taskId != null ? taskById.get(existing.taskId) ?? null : null;
        const nextStatus: PlanItem['status'] =
          pItem.status === 'done'
            ? 'done'
            : boundTask && boundTask.step !== 'done'
              ? 'in_progress'
              : 'open';

        const changed =
          existing.title !== pItem.title ||
          existing.priority !== pItem.priority ||
          (existing.milestone ?? null) !== (pItem.milestone ?? null) ||
          existing.status !== nextStatus ||
          !sameStringArray(existing.dependsOn, pItem.dependsOn);

        if (changed) {
          existing.title = pItem.title;
          existing.priority = pItem.priority;
          existing.milestone = pItem.milestone;
          existing.status = nextStatus;
          existing.dependsOn = [...pItem.dependsOn];
          itemsUpdated += 1;
        } else {
          unchanged += 1;
        }

        if (
          boundTask &&
          (boundTask.title !== pItem.title ||
            boundTask.priority !== pItem.priority ||
            (boundTask.milestoneId ?? null) !== (pItem.milestone ?? null))
        ) {
          updateTaskStmt.run(pItem.title, pItem.priority, pItem.milestone, boundTask.id);
          boundTask.title = pItem.title;
          boundTask.priority = pItem.priority;
          boundTask.milestoneId = pItem.milestone;
          tasksTitleSynced += 1;
        }
      } else {
        const newId = pItem.id && !usedItemIds.has(pItem.id) ? pItem.id : allocatePlanItemId(usedItemIds, autoCounter);
        usedItemIds.add(newId);
        const created = {
          id: newId,
          externalId: null as string | null,
          kind: 'feature' as PlanItemKind,
          title: pItem.title,
          priority: pItem.priority,
          milestone: pItem.milestone,
          source: repoRelativePath(repo.root, file) as string | null,
          acceptanceCriteria: null as string | null,
          dependsOn: [...pItem.dependsOn],
          status: pItem.status,
          taskId: null as number | null,
        };
        existingItems.push(created);
        itemById.set(newId, created);
        itemsAdded += 1;
      }
    }

    const dagCheck = validatePlanDag(existingItems);
    if (!dagCheck.ok) {
      throw new RepositoryError('invalid_plan_dag', dagCheck.detail);
    }

    repo.db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('plan_goal', ?)`).run(nextGoal);
    repo.db.exec(`DELETE FROM plan_items; DELETE FROM milestones;`);

    const insertMs = repo.db.prepare(
      `INSERT INTO milestones (id, title, due, sort_order) VALUES (?, ?, ?, ?)`,
    );
    msOrder.forEach((msId, idx) => {
      const ms = msMap.get(msId)!;
      insertMs.run(ms.id, ms.title, ms.due ?? null, idx);
    });

    const insertItem = repo.db.prepare(
      `INSERT INTO plan_items (id, external_id, kind, title, priority, milestone_id, source, acceptance_criteria, depends_on_json, status, task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of existingItems) {
      insertItem.run(
        item.id,
        item.externalId,
        item.kind,
        item.title,
        item.priority,
        item.milestone,
        item.source,
        item.acceptanceCriteria,
        JSON.stringify(item.dependsOn ?? []),
        item.status,
        item.taskId,
      );
    }

    return {
      file,
      found: true,
      goalUpdated,
      milestonesAdded,
      milestonesUpdated,
      itemsAdded,
      itemsUpdated,
      tasksTitleSynced,
      unchanged,
    };
  });
}

export function seedInitialArtifacts(
  repo: HubRepository,
  docsDir: string | undefined,
  kickoff: KickoffSeedInput,
): SeedArtifactsResult {
  const dir = defaultDocsDir(repo, docsDir);
  repo.setPlan({
    goal: kickoff.goal,
    milestones: kickoff.milestones,
    items: kickoff.items,
  });

  const planSync = syncPlanToRepoDocs(repo, dir);

  let architectureFile: string | null = null;
  let architectureCreated = false;
  if (typeof kickoff.architectureMd === 'string' && kickoff.architectureMd.trim()) {
    const archPath = join(dir, ARCHITECTURE_DOC_FILENAME);
    const existed = existsSync(archPath);
    if (!existed || kickoff.overwriteArchitecture === true) {
      mkdirSync(dir, { recursive: true });
      const normalized = kickoff.architectureMd.endsWith('\n')
        ? kickoff.architectureMd
        : `${kickoff.architectureMd}\n`;
      writeFileSync(archPath, normalized, 'utf8');
      architectureCreated = !existed;
    }
    architectureFile = archPath;
    const project = repo.getProject();
    repo.upsertKbDoc({
      id: 'doc-architecture',
      title: `${project.name} Architecture`,
      kind: 'spec',
      path: repoRelativePath(repo.root, archPath),
      summary: 'Initial architecture draft seeded during kickoff',
      tags: ['architecture', 'kickoff'],
      refs: kickoff.milestones.map((m) => m.id),
      updatedAt: Math.round(Date.now() / 1000),
      citedCount: 1,
    });
  }

  return {
    planFile: planSync.file,
    architectureFile,
    architectureCreated,
    planSync,
  };
}
