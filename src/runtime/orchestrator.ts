import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDefaultAutoDispatchDisabled } from '../core/config.js';
import { taskWorktreeDir } from '../core/paths.js';
import { openTaskOf } from '../core/tasks.js';
import type { HubRepository } from '../db/repository.js';
import { PLAN_DOC_FILENAME, syncPlanToRepoDocs } from '../io/sync.js';
import type { AgentStatus, Event, PaneSnapshot, RuntimeKind, TeamState, VerifyItem } from '../types.js';
import { selectRuntime, type RuntimeAdapter, type StartAgentResult } from './adapter.js';
import { agentLaunchArgs, buildRoleIsolationPrompt, detectInstalledAgents } from './agents.js';
import { HeadlessAdapter } from './headless.js';
import {
  createTaskWorktree,
  inspectWorktreeStatus,
  mergeTaskWorktree,
  type WorktreeCreateResult,
  type WorktreeMergeResult,
} from './worktree.js';

export interface PlannedAction {
  member: string;
  action: 'create_pane' | 'attach_pane' | 'brief_pending' | 'preserve' | 'skip_mcp';
  detail: string;
}

export interface ApplyTeamResult {
  dryRun: boolean;
  team: TeamState;
  actions: PlannedAction[];
  warnings: string[];
}

export interface ContinueSummary {
  runtime: string;
  members: Array<{
    name: string;
    pane: string | null;
    status: AgentStatus;
    openTaskId: number | null;
    recoveredBrief: boolean;
    worktreePath?: string | null;
    worktreeBranch?: string | null;
    worktreeDirty?: number;
    worktreeAhead?: number;
    respawned?: boolean;
  }>;
  warnings: string[];
}

export function provisionTaskWorktreeForDispatch(
  repo: HubRepository,
  taskId: number,
  agentName: string,
  options: { adapter?: RuntimeAdapter | null; baseBranch?: string; env?: NodeJS.ProcessEnv } = {},
): WorktreeCreateResult {
  const res = createTaskWorktree(repo.root, taskId, options.baseBranch, options.env);
  if (res.ok) {
    repo.setTaskWorktree(taskId, res.path, res.branch);
    repo.updateTeamMemberRuntimeMeta(agentName, { worktree: res.branch, cwd: res.path });
    if (options.adapter instanceof HeadlessAdapter) {
      options.adapter.setSlotCwd(agentName, res.path);
    }
  }
  return res;
}

/** Runtime adapter that owns a member's pane (member runtime, or the project runtime for `mcp` members). */
export function resolveMemberRuntimeAdapter(
  repo: HubRepository,
  memberName: string,
  env: NodeJS.ProcessEnv = process.env,
): RuntimeAdapter | null {
  const project = repo.getProject();
  const member = repo.getTeam().agents.find((a) => a.name === memberName);
  return selectRuntime(member && member.runtime !== 'mcp' ? member.runtime : project.runtime, env);
}

/**
 * Deliver a recorded dispatch to the worker's runtime pane (shared by CLI `tmpa dispatch` and MCP
 * `tmpa_dispatch`). The DB event stays authoritative: a failed wake is reported, never thrown.
 */
export async function promptMemberForDispatch(
  repo: HubRepository,
  input: {
    taskId: number;
    to: string;
    message: string;
    worktree?: WorktreeCreateResult | null;
    adapter: RuntimeAdapter | null;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ prompted: boolean; error?: string; skippedReason?: string }> {
  if (!repo.isAutoDispatchEnabled()) {
    return { prompted: false, skippedReason: 'auto_dispatch_disabled' };
  }
  const env = input.env ?? process.env;
  const team = repo.getTeam();
  if (!team.orchestrator) return { prompted: false };
  const member = team.agents.find((a) => a.name === input.to);
  if (!member?.pane || !input.adapter) return { prompted: false };
  try {
    input.adapter.setMaxConcurrentWorkers?.(repo.getProject().maxConcurrentWorkers ?? 3);
    const wtHint = input.worktree?.ok ? ` Worktree: ${input.worktree.path} (${input.worktree.branch}).` : '';
    const promptText = `Task #${input.taskId}: ${input.message}.${wtHint} (Report start/progress/deliver with task=${input.taskId} who=${input.to})`;
    if (input.adapter instanceof HeadlessAdapter) {
      await input.adapter.sendPrompt(member.pane, promptText, env, { taskId: input.taskId, repo });
    } else {
      await input.adapter.sendPrompt(member.pane, promptText, env);
    }
    return { prompted: true };
  } catch (error) {
    return { prompted: false, error: (error as Error).message };
  }
}

function syncPlanDocsIfPresent(repo: HubRepository): void {
  if (!existsSync(join(repo.root, 'docs', PLAN_DOC_FILENAME))) return;
  try {
    syncPlanToRepoDocs(repo);
  } catch {
    // Best-effort docs sync should not fail human verification.
  }
}

export function verifyAndMergeTask(
  repo: HubRepository,
  input: {
    id: number;
    decision: 'pass' | 'reject' | 'skip';
    note?: string;
    attachments?: string[];
    by?: string;
  },
  options: { targetBranch?: string; env?: NodeJS.ProcessEnv } = {},
): {
  item: VerifyItem;
  events: Event[];
  mergeResult?: WorktreeMergeResult;
  blockedByConflict?: boolean;
} {
  const verifyItem = repo.getVerifyItem(input.id);
  if (input.decision === 'pass' && verifyItem?.kind === 'verify' && verifyItem.taskId != null) {
    const task = repo.getTasks().tasks.find((t) => t.id === verifyItem.taskId);
    if (
      task &&
      task.step === 'verify' &&
      (task.worktreeBranch || existsSync(taskWorktreeDir(repo.root, task.id)))
    ) {
      const mergeResult = mergeTaskWorktree(repo.root, task.id, options.targetBranch, options.env);
      if (!mergeResult.ok && !mergeResult.skipped) {
        const team = repo.getTeam();
        const actor = team.orchestrator?.name ?? task.agent ?? 'lead';
        const conflictDetail = mergeResult.conflictFiles.length
          ? `${mergeResult.branch} conflicts in: ${mergeResult.conflictFiles.join(', ')}`
          : mergeResult.message;
        const blockedRes = repo.recordEvent({
          who: actor,
          kind: 'blocked',
          task: task.id,
          text: `Merge conflict on ${conflictDetail}`,
        });
        repo.askHuman({
          title: `Merge conflict on Task #${task.id}`,
          summary: mergeResult.message,
          taskId: task.id,
          sourceAgent: task.agent,
          options: ['Resolve & Retry Merge', 'Keep Branch'],
          urgency: 'high',
        });
        return {
          item: verifyItem,
          events: blockedRes.events,
          mergeResult,
          blockedByConflict: true,
        };
      }

      const verified = repo.submitVerify(input);
      if (mergeResult.merged) {
        repo.setTaskWorktree(task.id, null, null);
        if (task.agent) {
          repo.updateTeamMemberRuntimeMeta(task.agent, { worktree: null, cwd: repo.root });
        }
        const noteRes = repo.recordEvent({
          who: input.by ?? 'user',
          kind: 'note',
          task: task.id,
          text: mergeResult.message,
        });
        syncPlanDocsIfPresent(repo);
        return {
          item: verified.item,
          events: [...verified.events, ...noteRes.events],
          mergeResult,
          blockedByConflict: false,
        };
      }
      syncPlanDocsIfPresent(repo);
      return { ...verified, mergeResult, blockedByConflict: false };
    }
  }
  const verified = repo.submitVerify(input);
  if (input.decision === 'pass' && verifyItem?.kind === 'verify') {
    syncPlanDocsIfPresent(repo);
  }
  return verified;
}

export async function applyTeamProposal(
  repo: HubRepository,
  proposal: TeamState,
  options: {
    adapter?: RuntimeAdapter | null;
    env?: NodeJS.ProcessEnv;
    dryRun?: boolean;
    cwd?: string;
  } = {},
): Promise<ApplyTeamResult> {
  const env = options.env ?? process.env;
  const project = repo.getProject();
  const defaultAdapter = options.adapter === undefined ? selectRuntime(project.runtime, env) : options.adapter;
  const cwd = options.cwd ?? repo.root;
  const actions: PlannedAction[] = [];
  const warnings: string[] = [];

  if (proposal.orchestrator === null) {
    if (!options.dryRun) repo.upsertTeam(proposal);
    return { dryRun: Boolean(options.dryRun), team: proposal, actions, warnings };
  }

  const nextTeam: TeamState = {
    orchestrator: { ...proposal.orchestrator },
    agents: proposal.agents.map((a) => ({ ...a })),
  };

  const maxConcurrentWorkers = project.maxConcurrentWorkers ?? 3;
  const workerKinds = new Set(nextTeam.agents.map((a) => a.kind));
  const installedCount = detectInstalledAgents(env).filter((a) => a.found).length;
  const singleModelMode = (nextTeam.agents.length > 1 && workerKinds.size === 1) || installedCount === 1;
  let activeSlotWorkers = 0;

  const parentPane = nextTeam.orchestrator.pane ?? defaultAdapter?.currentPane(env) ?? '';

  for (const member of nextTeam.agents) {
    const memberAdapter =
      member.runtime === 'mcp'
        ? null
        : options.adapter !== undefined
          ? options.adapter
          : selectRuntime(member.runtime, env) ?? defaultAdapter;

    if (!memberAdapter) {
      if (member.runtime !== 'mcp') {
        warnings.push(`No terminal or headless runtime available for ${member.name}; keeping in MCP/manual mode.`);
      }
      actions.push({
        member: member.name,
        action: 'skip_mcp',
        detail: `${member.kind} (${member.role}) runs via MCP / manual session`,
      });
      continue;
    }

    activeSlotWorkers += 1;
    memberAdapter.setMaxConcurrentWorkers?.(maxConcurrentWorkers);

    const brief = buildRoleIsolationPrompt(member, nextTeam.orchestrator.name, {
      singleModelMode,
      sessionId: member.session ?? `${member.name}-session`,
      lang: project.lang,
    });

    if (member.pane && member.setup !== 'brief') {
      if (memberAdapter.configureBrief) {
        memberAdapter.configureBrief(member.pane, brief);
      }
      actions.push({
        member: member.name,
        action: 'preserve',
        detail: `Preserve pane ${member.pane}`,
      });
      continue;
    }

    if (member.pane && member.setup === 'brief') {
      actions.push({
        member: member.name,
        action: 'brief_pending',
        detail: `Send pending brief to pane ${member.pane}`,
      });
      if (!options.dryRun) {
        try {
          const st = await memberAdapter.getStatus(member.pane, env);
          if (st === 'blocked') {
            warnings.push(`Pane ${member.pane} (${member.name}) is blocked (e.g. trust dialog); confirm in terminal first.`);
          } else if (memberAdapter instanceof HeadlessAdapter) {
            memberAdapter.configureBrief(member.pane, brief);
            delete member.setup;
          } else if (!repo.isAutoDispatchEnabled()) {
            warnings.push(`Skipped briefing ${member.name} on ${member.pane}: autoDispatch is disabled.`);
          } else {
            await memberAdapter.sendPrompt(member.pane, brief, env);
            delete member.setup;
          }
        } catch (error) {
          warnings.push(`Failed to brief ${member.name} on ${member.pane}: ${(error as Error).message}`);
        }
      }
      continue;
    }

    actions.push({
      member: member.name,
      action: 'create_pane',
      detail: `Split ${memberAdapter.kind} pane and start ${member.kind}${member.model ? ` (${member.model})` : ''}`,
    });

    if (!options.dryRun) {
      let paneId = await memberAdapter.splitPane(parentPane, 'right', cwd, env);
      member.pane = paneId;
      member.createdBy = 'tmpa';
      member.cwd = cwd;
      const args = agentLaunchArgs(member);
      try {
        if (memberAdapter instanceof HeadlessAdapter) {
          memberAdapter.registerMemberMeta(paneId, {
            role: member.role,
            review: member.review,
            model: member.model,
            permission: member.permission,
          });
        }
        const launched = ((await memberAdapter.startAgent(member.name, member.kind, paneId, args, env, {
          initialPrompt: memberAdapter instanceof HeadlessAdapter ? undefined : brief,
        })) as StartAgentResult | undefined) ?? {};
        if (launched.paneId && launched.paneId !== paneId) {
          // Runtimes such as Orca only assign the real pane id at launch time.
          paneId = launched.paneId;
          member.pane = paneId;
        }
        for (const w of launched.warnings ?? []) {
          warnings.push(`${member.name}: ${w}`);
        }
        await memberAdapter.renamePane(paneId, `${member.name} · ${member.kind}`, env);
        const st = await memberAdapter.getStatus(paneId, env);
        if (launched.promptDelivered) {
          delete member.setup;
          if (st === 'blocked') {
            warnings.push(
              `Pane ${paneId} (${member.name}) is waiting on a person (trust/permission prompt); the brief is queued in ${memberAdapter.kind} and arrives once it is answered.`,
            );
          }
        } else if (st === 'blocked') {
          member.setup = 'brief';
          warnings.push(`Pane ${paneId} (${member.name}) is blocked (missing CLI binary or trust prompt).`);
        } else if (memberAdapter instanceof HeadlessAdapter) {
          memberAdapter.configureBrief(paneId, brief);
          delete member.setup;
        } else if (!repo.isAutoDispatchEnabled()) {
          member.setup = 'brief';
        } else {
          await memberAdapter.sendPrompt(paneId, brief, env);
        }
      } catch (error) {
        member.setup = 'brief';
        warnings.push(`Started pane ${paneId} for ${member.name}, brief queued: ${(error as Error).message}`);
      }
    }
  }

  if (activeSlotWorkers > maxConcurrentWorkers) {
    warnings.push(
      `Concurrency cap maxConcurrentWorkers=${maxConcurrentWorkers} active: extra workers remain in standby queue until slots free up.`,
    );
  }

  const saved = options.dryRun ? nextTeam : repo.upsertTeam(nextTeam);
  return {
    dryRun: Boolean(options.dryRun),
    team: saved,
    actions,
    warnings,
  };
}

export function attachMemberPane(repo: HubRepository, memberName: string, paneId: string): TeamState {
  const team = repo.getTeam();
  if (team.orchestrator === null) {
    throw new Error('No active team configured');
  }
  const all = [team.orchestrator, ...team.agents];
  const target = all.find((a) => a.name === memberName);
  if (!target) {
    throw new Error(`Unknown member: ${memberName}`);
  }
  target.pane = paneId;
  target.createdBy = 'user';
  target.setup = 'brief';
  const saved = repo.upsertTeam(team);
  try {
    ensureDefaultAutoDispatchDisabled(repo.root);
  } catch {
    // Ignore config write failures on read-only filesystems; createdBy='user' still enforces false.
  }
  return saved;
}

export async function removeTeamMember(
  repo: HubRepository,
  memberName: string,
  options: { adapter?: RuntimeAdapter | null; env?: NodeJS.ProcessEnv; dryRun?: boolean } = {},
): Promise<{ dryRun: boolean; removed: string; closedPane: string | null }> {
  const team = repo.getTeam();
  if (team.orchestrator === null) {
    throw new Error('No active team configured');
  }
  if (team.orchestrator.name === memberName) {
    throw new Error('Cannot remove the orchestrator');
  }
  const member = team.agents.find((a) => a.name === memberName);
  if (!member) {
    throw new Error(`Unknown member: ${memberName}`);
  }
  const tasks = repo.getTasks();
  if (openTaskOf(tasks, memberName)) {
    throw new Error(`Member ${memberName} has an active open task`);
  }

  const closedPane = member.createdBy === 'tmpa' && member.pane ? member.pane : null;
  if (!options.dryRun) {
    if (closedPane) {
      const env = options.env ?? process.env;
      const adapter = options.adapter === undefined ? selectRuntime(member.runtime, env) : options.adapter;
      if (adapter) {
        try {
          await adapter.closePane(closedPane, env);
        } catch {
          // Pane may already be closed by the user.
        }
      }
    }
    repo.upsertTeam({
      orchestrator: team.orchestrator,
      agents: team.agents.filter((a) => a.name !== memberName),
    });
  }
  return { dryRun: Boolean(options.dryRun), removed: memberName, closedPane };
}

export async function continueSession(
  repo: HubRepository,
  options: { adapter?: RuntimeAdapter | null; env?: NodeJS.ProcessEnv } = {},
): Promise<ContinueSummary> {
  const env = options.env ?? process.env;
  const project = repo.getProject();
  const team = repo.getTeam();
  const tasks = repo.getTasks();
  const defaultAdapter = options.adapter === undefined ? selectRuntime(project.runtime, env) : options.adapter;
  const warnings: string[] = [];

  if (team.orchestrator === null) {
    return { runtime: defaultAdapter?.kind ?? 'mcp', members: [], warnings: ['No team configured yet.'] };
  }

  // Memoize per runtime kind: selectRuntime() returns a fresh adapter instance per call, and the
  // live-pane map below is keyed by adapter instance.
  const adapterByRuntime = new Map<RuntimeKind, RuntimeAdapter | null>();
  const resolveMemberAdapter = (rt: RuntimeKind): RuntimeAdapter | null => {
    if (rt === 'mcp') return null;
    if (options.adapter !== undefined) return options.adapter;
    if (!adapterByRuntime.has(rt)) {
      adapterByRuntime.set(rt, selectRuntime(rt, env) ?? defaultAdapter);
    }
    return adapterByRuntime.get(rt) ?? null;
  };

  const paneStatusByAdapter = new Map<RuntimeAdapter, Map<string, AgentStatus>>();
  const all = [team.orchestrator, ...team.agents];
  for (const member of all) {
    const ad = resolveMemberAdapter(member.runtime);
    if (!ad || paneStatusByAdapter.has(ad)) continue;
    try {
      const list = await ad.listPanes(env);
      paneStatusByAdapter.set(ad, new Map(list.map((p) => [p.paneId, p.status])));
    } catch (error) {
      warnings.push(`Could not query ${ad.kind}: ${(error as Error).message}`);
      paneStatusByAdapter.set(ad, new Map());
    }
  }

  const now = Math.round((Date.now() / 1000) * 10) / 10;
  const snapshots: PaneSnapshot[] = [];
  const membersSummary: ContinueSummary['members'] = [];
  let teamDirty = false;

  for (const member of all) {
    const memberAdapter = resolveMemberAdapter(member.runtime);
    const openTask = openTaskOf(tasks, member.name);
    const wtStatus = openTask ? inspectWorktreeStatus(repo.root, openTask.id, undefined, env) : null;

    let status: AgentStatus = 'unknown';
    let interrupted: string | null = null;
    let recoveredBrief = false;
    let respawned = false;

    const wtSummaryNote =
      openTask && wtStatus?.exists
        ? `Resuming Task #${openTask.id} (${openTask.step}) in worktree ${wtStatus.branch} (${wtStatus.path}): ${wtStatus.aheadCount} ahead commit(s), ${wtStatus.dirtyFiles.length} dirty file(s).`
        : openTask
          ? `Resuming Task #${openTask.id} (${openTask.step}): ${openTask.title}.`
          : '';

    if (memberAdapter instanceof HeadlessAdapter) {
      const livePanes = paneStatusByAdapter.get(memberAdapter) ?? new Map<string, AgentStatus>();
      const liveStatus = member.pane ? livePanes.get(member.pane) : undefined;
      if (liveStatus) {
        status = liveStatus;
        if (wtStatus?.exists) {
          memberAdapter.setSlotCwd(member.pane!, wtStatus.path);
        }
        if (member.setup === 'brief' || wtSummaryNote) {
          const baseBrief = buildRoleIsolationPrompt(member, team.orchestrator.name, { lang: project.lang });
          memberAdapter.configureBrief(member.pane!, wtSummaryNote ? `${baseBrief}\n${wtSummaryNote}` : baseBrief);
          if (member.setup === 'brief') {
            delete member.setup;
            teamDirty = true;
            recoveredBrief = true;
          }
        }
      } else {
        const targetCwd = wtStatus?.exists ? wtStatus.path : member.cwd ?? repo.root;
        try {
          const newPaneId = await memberAdapter.splitPane('', 'right', targetCwd);
          memberAdapter.registerMemberMeta(newPaneId, {
            role: member.role,
            review: member.review,
            model: member.model,
            permission: member.permission,
          });
          await memberAdapter.startAgent(member.name, member.kind, newPaneId, agentLaunchArgs(member), env);
          await memberAdapter.renamePane(newPaneId, `${member.name} · ${member.kind}`);
          const baseBrief = buildRoleIsolationPrompt(member, team.orchestrator.name, { lang: project.lang });
          memberAdapter.configureBrief(newPaneId, wtSummaryNote ? `${baseBrief}\n${wtSummaryNote}` : baseBrief);
          member.pane = newPaneId;
          member.cwd = targetCwd;
          if (wtStatus?.exists) member.worktree = wtStatus.branch;
          delete member.setup;
          teamDirty = true;
          respawned = true;
          recoveredBrief = true;
          status = await memberAdapter.getStatus(newPaneId);
          interrupted = null;
        } catch (error) {
          status = 'unknown';
          interrupted = `Failed to respawn headless slot for ${member.name}: ${(error as Error).message}`;
          warnings.push(interrupted);
        }
      }
    } else if (member.pane && memberAdapter) {
      const livePanes = paneStatusByAdapter.get(memberAdapter) ?? new Map<string, AgentStatus>();
      const liveStatus = livePanes.get(member.pane);
      if (liveStatus) {
        status = liveStatus;
        if (member.setup === 'brief' && liveStatus !== 'blocked' && repo.isAutoDispatchEnabled()) {
          const baseBrief = buildRoleIsolationPrompt(member, team.orchestrator.name, { lang: project.lang });
          const fullBrief = wtSummaryNote ? `${baseBrief}\n${wtSummaryNote}` : baseBrief;
          try {
            await memberAdapter.sendPrompt(member.pane, fullBrief, env);
            delete member.setup;
            teamDirty = true;
            recoveredBrief = true;
          } catch {
            // Keep brief pending.
          }
        }
      } else {
        status = 'unknown';
        interrupted = `Pane ${member.pane} not found in ${memberAdapter.kind}`;
        warnings.push(`${member.name}: ${interrupted}`);
      }
    } else if (member.runtime === 'mcp') {
      status = openTask ? 'working' : 'idle';
    }

    snapshots.push({
      name: member.name,
      paneId: member.pane,
      runtime: member.runtime,
      kind: member.kind,
      status,
      interrupted,
      since: now,
      lastHeartbeatAt: now,
    });

    membersSummary.push({
      name: member.name,
      pane: member.pane,
      status,
      openTaskId: openTask?.id ?? null,
      recoveredBrief,
      ...(wtStatus?.exists
        ? {
            worktreePath: wtStatus.path,
            worktreeBranch: wtStatus.branch,
            worktreeDirty: wtStatus.dirtyFiles.length,
            worktreeAhead: wtStatus.aheadCount,
          }
        : {}),
      ...(respawned ? { respawned: true } : {}),
    });
  }

  if (teamDirty) repo.upsertTeam(team);
  repo.upsertPaneSnapshots(snapshots);

  return {
    runtime: defaultAdapter?.kind ?? 'mcp',
    members: membersSummary,
    warnings,
  };
}
