import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  readProjectConfig,
  resolveConfiguredDiagramSources,
  resolveWorkflowGatePaths,
  type ProjectConfig,
} from './config.js';
import { HubRepository, RepositoryError } from '../db/repository.js';
import { syncPlanToRepoDocs } from '../io/sync.js';
import type {
  Agent,
  Language,
  PlanItem,
  Priority,
  ProjectState,
  Task,
  WorkflowGateItem,
  WorkflowGatesReport,
} from '../types.js';
import { validatePlanDag } from './tasks.js';

const PRIORITY_RANK: Record<Priority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function hasNonEmptyFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    return readFileSync(filePath, 'utf8').trim().length > 0;
  } catch {
    return false;
  }
}

function findMatchingDoc(dir: string, predicate: (name: string) => boolean): string | null {
  if (!existsSync(dir)) return null;
  try {
    for (const entry of readdirSync(dir)) {
      if (predicate(entry)) {
        const full = join(dir, entry);
        if (hasNonEmptyFile(full)) return full;
      }
    }
  } catch {
    // ignore read errors
  }
  return null;
}

function findConfiguredGateHit(
  paths: readonly string[],
  dirPredicate: (name: string) => boolean,
): string | null {
  for (const p of paths) {
    if (!existsSync(p)) continue;
    try {
      const st = statSync(p);
      if (st.isFile() && hasNonEmptyFile(p)) return p;
      if (st.isDirectory()) {
        const hit = findMatchingDoc(p, dirPredicate);
        if (hit) return hit;
      }
    } catch {
      // Ignore unreadable configured gate path
    }
  }
  return null;
}

function formatGatePath(root: string, filePath: string): string {
  const rel = relative(root, filePath);
  return rel && !rel.startsWith('..') ? rel : filePath;
}

export function inspectWorkflowGates(
  root: string,
  state: ProjectState,
  config?: ProjectConfig | null,
): WorkflowGatesReport {
  const cfg = config ?? readProjectConfig(root);
  const { prdPaths, archPaths } = resolveWorkflowGatePaths(root, cfg);
  const { sources: diagramSources } = resolveConfiguredDiagramSources(root, cfg);
  const docsDir = join(root, 'docs');
  const diagramsDir = join(root, 'diagrams');

  const prdHit =
    findConfiguredGateHit(prdPaths, (name) => name.toLowerCase().endsWith('.md')) ??
    findMatchingDoc(docsDir, (name) => /^(?:prd|requirements?).*\.md$/i.test(name)) ??
    findMatchingDoc(root, (name) => /^(?:prd|requirements?).*\.md$/i.test(name));

  const configuredDiagramDirs = diagramSources
    .filter((s) => s.category === 'diagram' && s.exists)
    .map((s) => s.path);
  const archHit =
    findConfiguredGateHit(archPaths, (name) => /\.(?:md|html)$/i.test(name)) ??
    findMatchingDoc(docsDir, (name) => /^architecture.*\.md$/i.test(name)) ??
    findMatchingDoc(root, (name) => /^architecture.*\.md$/i.test(name)) ??
    findConfiguredGateHit(configuredDiagramDirs, (name) => name.toLowerCase().endsWith('.html')) ??
    findMatchingDoc(diagramsDir, (name) => name.toLowerCase().endsWith('.html')) ??
    findMatchingDoc(docsDir, (name) => name.toLowerCase().endsWith('.html'));

  const hasMilestones = state.plan.milestones.length > 0;
  const hasItems = state.plan.items.length > 0;
  const featuresDone = hasMilestones && hasItems;

  const hasTeam = state.team.agents.length > 0;
  const hasReviewer = state.team.agents.some((a) => a.review === true);

  const uncompiledPlanItemIds: string[] = [];
  for (const item of state.plan.items) {
    if (item.status === 'done') continue;
    const hasLinkedTask =
      item.taskId !== null ||
      state.tasks.tasks.some(
        (t) =>
          t.planItemId === item.id ||
          (item.externalId !== null && t.planItemId === item.externalId) ||
          t.externalId === `plan:${item.id}:dev`,
      );
    if (!hasLinkedTask) {
      uncompiledPlanItemIds.push(item.id);
    }
  }
  const tasksCompiledDone = hasItems && uncompiledPlanItemIds.length === 0;

  const gates: WorkflowGateItem[] = [
    {
      key: 'project_init',
      done: true,
      detail: `${state.project.name} (${state.project.runtime})`,
    },
    {
      key: 'prd_ready',
      done: Boolean(prdHit),
      detail: prdHit ? formatGatePath(root, prdHit) : 'Missing docs/PRD.md (or workflowGates.prdPaths)',
    },
    {
      key: 'arch_ready',
      done: Boolean(archHit),
      detail: archHit ? formatGatePath(root, archHit) : 'Missing docs/ARCHITECTURE.md or workflowGates.archPaths',
    },
    {
      key: 'features_ready',
      done: featuresDone,
      detail: featuresDone
        ? `${state.plan.milestones.length} milestone(s), ${state.plan.items.length} item(s)`
        : 'Run tmpa_plan_set with milestones & V1 features',
    },
    {
      key: 'team_staffed',
      done: hasTeam,
      detail: hasTeam
        ? `${state.team.agents.length} subagent(s)${hasReviewer ? ', reviewer ready' : ' (missing review:true)'}`
        : 'Assign specialist subagents via tmpa_team_apply',
    },
    {
      key: 'tasks_compiled',
      done: tasksCompiledDone,
      detail: tasksCompiledDone
        ? `${state.tasks.tasks.length} task(s) synced`
        : hasItems
        ? `${uncompiledPlanItemIds.length} feature(s) need plan compile`
        : 'Define V1 features first',
    },
  ];

  let nextStep: WorkflowGatesReport['nextStep'] = 'execute_tasks';
  if (!prdHit) nextStep = 'write_prd';
  else if (!archHit) nextStep = 'draw_architecture';
  else if (!featuresDone) nextStep = 'define_features';
  else if (!hasTeam) nextStep = 'staff_team';
  else if (!tasksCompiledDone) nextStep = 'compile_plan_tasks';

  return {
    gates,
    nextStep,
    readyForExecution: gates.every((g) => g.done),
    uncompiledPlanItemIds,
    hasReviewer,
  };
}

export interface CompilePlanOptions {
  ownerMap?: Record<string, string>;
  includeDesign?: boolean;
  includeMilestoneTest?: boolean;
  milestoneId?: string | null;
  dryRun?: boolean;
  syncDocs?: boolean;
  lang?: Language;
}

export interface CompiledTaskPreview {
  id: number;
  phase: 'design' | 'dev' | 'test';
  planItemId: string | null;
  milestoneId: string | null;
  owner: string | null;
  title: string;
  priority: Priority;
  dependsOn: number[];
  externalId: string;
}

export interface CompilePlanResult {
  dryRun: boolean;
  created: CompiledTaskPreview[];
  updated: CompiledTaskPreview[];
  skipped: Array<{ externalId: string; reason: string; taskId?: number | null }>;
  warnings: string[];
  workflowGatesAfter: WorkflowGatesReport;
  syncedDocs: boolean;
}

function sameNumberSet(a: readonly number[], b: readonly number[]): boolean {
  const sa = Array.from(new Set(a)).sort((x, y) => x - y);
  const sb = Array.from(new Set(b)).sort((x, y) => x - y);
  return sa.length === sb.length && sa.every((v, idx) => v === sb[idx]);
}

function stripLeadingAgentTag(title: string): string {
  return (
    title.replace(/^(?:\[[a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+\]|@[a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+)\s*/g, '').trim() ||
    title.trim()
  );
}

function extractInlineAgentTag(title: string, agents: readonly Agent[]): string | null {
  const byLower = new Map<string, string>();
  for (const ag of agents) {
    if (!ag.review) byLower.set(ag.name.toLowerCase(), ag.name);
  }
  const re = /\[([a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+)\]|@([a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(title)) !== null) {
    const candidate = (match[1] ?? match[2] ?? '').toLowerCase();
    const hit = byLower.get(candidate);
    if (hit) return hit;
  }
  return null;
}

function topoSortItems(items: readonly PlanItem[]): PlanItem[] {
  const idxMap = new Map<string, number>();
  items.forEach((it, idx) => idxMap.set(it.id, idx));
  const idSet = new Set(items.map((it) => it.id));
  const remaining = new Map(items.map((it) => [it.id, it]));
  const result: PlanItem[] = [];

  while (remaining.size > 0) {
    const ready: PlanItem[] = [];
    for (const item of remaining.values()) {
      const depsReady = (item.dependsOn ?? []).every((depId) => !idSet.has(depId) || !remaining.has(depId));
      if (depsReady) ready.push(item);
    }
    if (ready.length === 0) {
      // Fallback safeguard if subset had cycle (validatePlanDag already guards full plan).
      const next = Array.from(remaining.values())[0];
      result.push(next);
      remaining.delete(next.id);
      continue;
    }
    ready.sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        (idxMap.get(a.id) ?? 0) - (idxMap.get(b.id) ?? 0),
    );
    const chosen = ready[0];
    result.push(chosen);
    remaining.delete(chosen.id);
  }

  return result;
}

export function compilePlanToTasks(
  repo: HubRepository,
  options: CompilePlanOptions = {},
): CompilePlanResult {
  const state = repo.getProjectState();
  const dagCheck = validatePlanDag(state.plan.items);
  if (!dagCheck.ok) {
    throw new RepositoryError('invalid_plan_dag', dagCheck.detail);
  }

  const lang = options.lang ?? state.project.lang;
  const includeDesign = options.includeDesign !== false;
  const includeMilestoneTest = options.includeMilestoneTest !== false;
  const dryRun = Boolean(options.dryRun);
  const ownerMap = options.ownerMap ?? {};

  const gatesBefore = inspectWorkflowGates(repo.root, state);
  const warnings: string[] = [];
  if (!gatesBefore.gates.find((g) => g.key === 'prd_ready')?.done) {
    warnings.push('PRD document missing (docs/PRD.md). Write PRD during grill-me kickoff.');
  }
  if (!gatesBefore.gates.find((g) => g.key === 'arch_ready')?.done) {
    warnings.push('Architecture doc/diagram missing (docs/ARCHITECTURE.md or docs/*.html).');
  }
  if (state.team.agents.length === 0) {
    warnings.push('No worker subagents configured yet (tmpa_team_apply); tasks will be queued without [agent] tags.');
  } else if (!gatesBefore.hasReviewer) {
    warnings.push('No independent reviewer (review=true) configured; add an independent reviewer before dispatching.');
  }

  const devAgents = state.team.agents.filter((a) => !a.review);
  const reviewAgents = state.team.agents.filter((a) => a.review === true);
  const designAgent =
    devAgents.find((a) => /ui|ux|design|arch|设计|架构/i.test(`${a.name} ${a.role}`)) ?? devAgents[0] ?? null;
  const qaAgents = devAgents.filter((a) => /qa|test|verify|测试|验收/i.test(`${a.name} ${a.role}`));
  // D4: Round-robin pool across testers & reviewers so milestone test tasks are never all piled onto one reviewer.
  const testPool: Agent[] = [];
  const seenTestNames = new Set<string>();
  const pushTestCandidate = (a: Agent) => {
    if (!seenTestNames.has(a.name)) {
      seenTestNames.add(a.name);
      testPool.push(a);
    }
  };
  for (const a of qaAgents) pushTestCandidate(a);
  for (const a of reviewAgents) pushTestCandidate(a);
  if (testPool.length === 0) {
    for (const a of devAgents) pushTestCandidate(a);
  }
  const testLoadCount = new Map<string, number>(testPool.map((a) => [a.name, 0]));
  for (const existingTask of state.tasks.tasks) {
    if (existingTask.externalId?.endsWith(':test')) {
      const assignedName =
        existingTask.agent ??
        state.team.agents.find((a) => existingTask.title.includes(`[${a.name}]`))?.name ??
        null;
      if (assignedName && testLoadCount.has(assignedName)) {
        testLoadCount.set(assignedName, (testLoadCount.get(assignedName) ?? 0) + 1);
      }
    }
  }
  const pickNextTestAgent = (): Agent | null => {
    if (testPool.length === 0) return null;
    let best = testPool[0];
    let bestLoad = testLoadCount.get(best.name) ?? 0;
    for (let i = 1; i < testPool.length; i += 1) {
      const c = testPool[i];
      const load = testLoadCount.get(c.name) ?? 0;
      if (load < bestLoad) {
        best = c;
        bestLoad = load;
      }
    }
    testLoadCount.set(best.name, bestLoad + 1);
    return best;
  };
  const validAgentByLower = new Map<string, string>(
    state.team.agents.map((a) => [a.name.toLowerCase(), a.name]),
  );

  const existingById = new Map<number, Task>();
  const existingByExternalId = new Map<string, Task>();
  const devTaskIdByPlanItem = new Map<string, number>();
  const designTaskIdByPlanItem = new Map<string, number>();

  for (const task of state.tasks.tasks) {
    existingById.set(task.id, task);
    if (task.externalId) {
      existingByExternalId.set(task.externalId, task);
      if (task.externalId.startsWith('plan:') && task.externalId.endsWith(':design')) {
        designTaskIdByPlanItem.set(task.externalId.slice(5, -7), task.id);
      }
      if (task.externalId.startsWith('plan:') && task.externalId.endsWith(':dev')) {
        devTaskIdByPlanItem.set(task.externalId.slice(5, -4), task.id);
      }
    }
    if (task.planItemId && !devTaskIdByPlanItem.has(task.planItemId)) {
      devTaskIdByPlanItem.set(task.planItemId, task.id);
    }
  }
  for (const item of state.plan.items) {
    if (item.taskId !== null && !devTaskIdByPlanItem.has(item.id)) {
      devTaskIdByPlanItem.set(item.id, item.taskId);
    }
  }

  let previewNextId = state.tasks.next;
  const created: CompiledTaskPreview[] = [];
  const updated: CompiledTaskPreview[] = [];
  const skipped: Array<{ externalId: string; reason: string; taskId?: number | null }> = [];

  const emitTask = (spec: {
    phase: 'design' | 'dev' | 'test';
    planItemId: string | null;
    milestoneId: string | null;
    owner: string | null;
    title: string;
    priority: Priority;
    dependsOn: number[];
    externalId: string;
    acceptanceCriteria: string | null;
  }): number => {
    const depIds = Array.from(new Set(spec.dependsOn.filter((id) => Number.isSafeInteger(id) && id > 0)));
    if (dryRun) {
      const id = previewNextId;
      previewNextId += 1;
      created.push({
        id,
        phase: spec.phase,
        planItemId: spec.planItemId,
        milestoneId: spec.milestoneId,
        owner: spec.owner,
        title: spec.title,
        priority: spec.priority,
        dependsOn: depIds,
        externalId: spec.externalId,
      });
      return id;
    }

    const realDepIds = depIds.filter((id) => id < repo.getTasks().next);
    const task = repo.addTask(spec.title, {
      planItemId: spec.planItemId,
      milestoneId: spec.milestoneId,
      priority: spec.priority,
      acceptanceCriteria: spec.acceptanceCriteria,
      externalId: spec.externalId,
      dependsOn: realDepIds,
    });
    created.push({
      id: task.id,
      phase: spec.phase,
      planItemId: spec.planItemId,
      milestoneId: spec.milestoneId,
      owner: spec.owner,
      title: task.title,
      priority: task.priority,
      dependsOn: task.dependsOn ?? [],
      externalId: spec.externalId,
    });
    return task.id;
  };

  const orderedMilestones: Array<{ id: string | null; title: string }> = [
    ...state.plan.milestones.map((m) => ({ id: m.id, title: m.title })),
  ];
  const milestoneIdSet = new Set(state.plan.milestones.map((m) => m.id));
  if (state.plan.items.some((it) => !it.milestone || !milestoneIdSet.has(it.milestone))) {
    orderedMilestones.push({ id: null, title: 'Backlog' });
  }

  for (const ms of orderedMilestones) {
    if (options.milestoneId !== undefined && options.milestoneId !== ms.id) continue;

    const rawItems = state.plan.items.filter((it) =>
      ms.id === null ? !it.milestone || !milestoneIdSet.has(it.milestone) : it.milestone === ms.id,
    );
    const msItems = topoSortItems(rawItems);
    const milestoneDevIds: number[] = [];

    for (const item of msItems) {
      if (item.status === 'done') {
        skipped.push({ externalId: `plan:${item.id}:dev`, reason: 'plan_item_done', taskId: item.taskId });
        continue;
      }

      const devExtId = `plan:${item.id}:dev`;
      const existingDevId =
        existingByExternalId.get(devExtId)?.id ??
        (item.taskId !== null ? item.taskId : null) ??
        devTaskIdByPlanItem.get(item.id) ??
        null;
      const existingDevTask = existingDevId !== null ? existingById.get(existingDevId) : undefined;
      const existingOwnerTag = existingDevTask
        ? extractInlineAgentTag(existingDevTask.title, state.team.agents)
        : null;

      const explicitOwner = ownerMap[item.id]
        ? validAgentByLower.get(ownerMap[item.id].toLowerCase()) ?? ownerMap[item.id]
        : null;
      const devOwner =
        explicitOwner ??
        extractInlineAgentTag(item.title, state.team.agents) ??
        existingOwnerTag ??
        devAgents[0]?.name ??
        null;

      const isUiLike =
        /\b(?:ui|ux|design|page|pages|frontend|web|html|css)\b|画面|前端|原型|交互|界面/i.test(item.title);
      const designOwner = isUiLike && designAgent ? designAgent.name : devOwner ?? designAgent?.name ?? null;
      const cleanTitle = stripLeadingAgentTag(item.title);

      const featureDeps = (item.dependsOn ?? [])
        .map((depPlanId) => devTaskIdByPlanItem.get(depPlanId))
        .filter((id): id is number => id !== undefined);

      // 1. Design Task (optional, default true)
      let designTaskId: number | null = designTaskIdByPlanItem.get(item.id) ?? null;
      if (includeDesign) {
        const designExtId = `plan:${item.id}:design`;
        const existingDesign = existingByExternalId.get(designExtId);
        if (existingDesign) {
          designTaskId = existingDesign.id;
          skipped.push({ externalId: designExtId, reason: 'already_exists', taskId: existingDesign.id });
        } else if (devTaskIdByPlanItem.has(item.id)) {
          skipped.push({
            externalId: designExtId,
            reason: 'dev_task_already_exists',
            taskId: devTaskIdByPlanItem.get(item.id) ?? null,
          });
        } else {
          const designTitle =
            lang === 'zh'
              ? `${designOwner ? `[${designOwner}] ` : ''}[设计] ${cleanTitle}`
              : `${designOwner ? `[${designOwner}] ` : ''}[Design] ${cleanTitle}`;
          const designCriteria =
            lang === 'zh'
              ? `输出 ${item.id} 接口/模块设计说明与验收边界，确认后再进入开发实现。`
              : `Produce design & contract specification for ${item.id} before implementation.`;
          designTaskId = emitTask({
            phase: 'design',
            planItemId: null,
            milestoneId: ms.id,
            owner: designOwner,
            title: designTitle,
            priority: item.priority,
            dependsOn: featureDeps,
            externalId: designExtId,
            acceptanceCriteria: designCriteria,
          });
          designTaskIdByPlanItem.set(item.id, designTaskId);
        }
      }

      // 2. Development (+ Independent Review Gate) Task
      const reviewerListLabel = reviewAgents.map((a) => `@${a.name}`).join(' / ');
      const reviewNote =
        reviewAgents.length > 0
          ? lang === 'zh'
            ? `完成后提交 ${reviewerListLabel} 独立审查 pass 再进入人类验收。`
            : `Requires independent review pass by ${reviewerListLabel} before accept.`
          : '';
      const compiledCriteria = [item.acceptanceCriteria?.trim(), reviewNote].filter(Boolean).join('\n') || null;
      const expectedDeps = Array.from(
        new Set([...featureDeps, ...(designTaskId !== null ? [designTaskId] : [])]),
      );

      if (existingDevId !== null) {
        milestoneDevIds.push(existingDevId);
        const filteredDeps = expectedDeps.filter((id) => id !== existingDevId && (dryRun || id < state.tasks.next || existingById.has(id) || created.some((c) => c.id === id)));
        const hasCompiledPrefix =
          existingDevTask?.externalId === devExtId ||
          /^(?:\[[a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+\]\s*)?\[(?:开发|Dev)\]\s*/i.test(existingDevTask?.title ?? '');
        const expectedDevTitle = hasCompiledPrefix
          ? lang === 'zh'
            ? `${devOwner ? `[${devOwner}] ` : ''}[开发] ${cleanTitle}`
            : `${devOwner ? `[${devOwner}] ` : ''}[Dev] ${cleanTitle}`
          : `${devOwner ? `[${devOwner}] ` : ''}${cleanTitle}`;
        const targetCriteria =
          existingDevTask?.externalId === devExtId || item.acceptanceCriteria != null
            ? compiledCriteria
            : existingDevTask?.acceptanceCriteria ?? null;

        const needsSync =
          existingDevTask !== undefined &&
          (existingDevTask.title !== expectedDevTitle ||
            (existingDevTask.milestoneId ?? null) !== (ms.id ?? null) ||
            existingDevTask.priority !== item.priority ||
            !sameNumberSet(existingDevTask.dependsOn ?? [], filteredDeps) ||
            (existingDevTask.acceptanceCriteria ?? null) !== (targetCriteria ?? null));

        if (needsSync && existingDevTask?.step === 'queued') {
          if (!dryRun) {
            repo.updateQueuedTask(existingDevId, {
              title: expectedDevTitle,
              milestoneId: ms.id,
              priority: item.priority,
              dependsOn: filteredDeps,
              acceptanceCriteria: targetCriteria,
            });
          }
          updated.push({
            id: existingDevId,
            phase: 'dev',
            planItemId: item.id,
            milestoneId: ms.id,
            owner: devOwner,
            title: expectedDevTitle,
            priority: item.priority,
            dependsOn: filteredDeps,
            externalId: existingDevTask.externalId ?? devExtId,
          });
        } else {
          skipped.push({
            externalId: devExtId,
            reason: needsSync ? 'already_in_progress' : 'already_exists',
            taskId: existingDevId,
          });
        }
      } else {
        const devTitle =
          lang === 'zh'
            ? `${devOwner ? `[${devOwner}] ` : ''}[开发] ${cleanTitle}`
            : `${devOwner ? `[${devOwner}] ` : ''}[Dev] ${cleanTitle}`;
        const devId = emitTask({
          phase: 'dev',
          planItemId: item.id,
          milestoneId: ms.id,
          owner: devOwner,
          title: devTitle,
          priority: item.priority,
          dependsOn: expectedDeps,
          externalId: devExtId,
          acceptanceCriteria: compiledCriteria,
        });
        devTaskIdByPlanItem.set(item.id, devId);
        milestoneDevIds.push(devId);
      }
    }

    // 3. Milestone Integration & Test Gate Task
    if (includeMilestoneTest && ms.id !== null && milestoneDevIds.length > 0) {
      const testExtId = `milestone:${ms.id}:test`;
      const existingTest = existingByExternalId.get(testExtId);
      if (existingTest) {
        const expectedTestDeps = Array.from(new Set(milestoneDevIds.filter((id) => id !== existingTest.id)));
        const testDepsChanged = !sameNumberSet(existingTest.dependsOn ?? [], expectedTestDeps);
        if (testDepsChanged && existingTest.step === 'queued') {
          if (!dryRun) {
            repo.updateQueuedTask(existingTest.id, { dependsOn: expectedTestDeps });
          }
          const existingTestOwner =
            existingTest.agent ??
            state.team.agents.find((a) => existingTest.title.includes(`[${a.name}]`))?.name ??
            testPool[0]?.name ??
            null;
          updated.push({
            id: existingTest.id,
            phase: 'test',
            planItemId: null,
            milestoneId: ms.id,
            owner: existingTestOwner,
            title: existingTest.title,
            priority: existingTest.priority,
            dependsOn: expectedTestDeps,
            externalId: testExtId,
          });
        } else {
          skipped.push({
            externalId: testExtId,
            reason: testDepsChanged ? 'already_in_progress' : 'already_exists',
            taskId: existingTest.id,
          });
        }
      } else {
        const chosenTestAgent = pickNextTestAgent();
        const testTitle =
          lang === 'zh'
            ? `${chosenTestAgent ? `[${chosenTestAgent.name}] ` : ''}[测试] 里程碑 ${ms.title} 集成测试与联调验收`
            : `${chosenTestAgent ? `[${chosenTestAgent.name}] ` : ''}[Test] Milestone ${ms.title} Integration & QA Gate`;
        const testCriteria =
          lang === 'zh'
            ? `验证里程碑 ${ms.title} 下全部功能单测/端到端测试通过且独立审查全绿后，提交人类聚焦验收。`
            : `Verify unit + integration tests pass across all features in ${ms.title} before human verification.`;
        emitTask({
          phase: 'test',
          planItemId: null,
          milestoneId: ms.id,
          owner: chosenTestAgent?.name ?? null,
          title: testTitle,
          priority: 'P0',
          dependsOn: milestoneDevIds,
          externalId: testExtId,
          acceptanceCriteria: testCriteria,
        });
      }
    }
  }

  let syncedDocs = false;
  if (!dryRun && options.syncDocs !== false && (created.length > 0 || updated.length > 0)) {
    syncPlanToRepoDocs(repo);
    syncedDocs = true;
  }

  const workflowGatesAfter = inspectWorkflowGates(repo.root, repo.getProjectState());
  return {
    dryRun,
    created,
    updated,
    skipped,
    warnings,
    workflowGatesAfter,
    syncedDocs,
  };
}
