import { HubRepository } from '../db/repository.js';
import { dispatchNotification } from '../notify/sink.js';
import { selectRuntime, type RuntimeAdapter } from '../runtime/adapter.js';
import { HeadlessAdapter } from '../runtime/headless.js';
import { provisionTaskWorktreeForDispatch } from '../runtime/orchestrator.js';
import type {
  Agent,
  DeputyActionRecord,
  DeputyPulse,
  Event,
  RuntimeKind,
  Task,
  TaskState,
  TeamState,
} from '../types.js';
import { QUIET_BAD_MINUTES, QUIET_WARN_MINUTES, derivePaneHealth } from './derive.js';
import { openTaskOf, readyQueuedTasks } from './tasks.js';

export interface TriageRequest {
  reason: 'repeated_errors' | 'blocked_timeout' | 'merge_conflict' | 'stale_bad';
  taskId: number | null;
  agent: string | null;
  summary: string;
  compressedLogs: string[];
  ts: number;
}

export interface TriageResult {
  summary: string;
  suggestedAction?: string;
  escalateToHuman?: boolean;
}

export type SemanticTriageHook = (req: TriageRequest) => Promise<TriageResult> | TriageResult;

export interface DeputyWatcherOptions {
  repo: HubRepository;
  intervalMs?: number;
  env?: NodeJS.ProcessEnv;
  adapterResolver?: (runtime: RuntimeKind) => RuntimeAdapter | null;
  nowFn?: () => number;
  triageHook?: SemanticTriageHook | null;
  blockedTriageMinutes?: number;
  repeatedErrorThreshold?: number;
  replyEndpoint?: string | null;
  onPulse?: (pulse: DeputyPulse) => void;
  fetchImpl?: typeof fetch;
}

const ACTIVE_EXEC_STEPS = new Set<Task['step']>(['dispatched', 'working', 'in_review']);

const TARGET_AGENT_TAG_RE = /(?:\[([a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+)\]|(?:^|\s)@([a-zA-Z0-9\u4e00-\u9fff\u3400-\u4dbf_-]+))/g;

export function extractTargetAgentFromTitle(title: string, agents: readonly Agent[]): string | null {
  if (!title || agents.length === 0) return null;
  const membersByLower = new Map<string, string>();
  for (const agent of agents) {
    membersByLower.set(agent.name.toLowerCase(), agent.name);
  }
  TARGET_AGENT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TARGET_AGENT_TAG_RE.exec(title)) !== null) {
    const candidate = (match[1] ?? match[2] ?? '').toLowerCase();
    const resolved = membersByLower.get(candidate);
    if (resolved) return resolved;
  }
  return null;
}

export class DeputyWatcher {
  private readonly repo: HubRepository;
  private readonly intervalMs: number;
  private readonly env: NodeJS.ProcessEnv;
  private readonly adapterResolver: (runtime: RuntimeKind) => RuntimeAdapter | null;
  private readonly nowFn: () => number;
  private readonly triageHook: SemanticTriageHook | null;
  private readonly blockedTriageMinutes: number;
  private readonly repeatedErrorThreshold: number;
  private readonly replyEndpoint: string | null;
  private readonly onPulse?: (pulse: DeputyPulse) => void;
  private readonly fetchImpl?: typeof fetch;

  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private wakeRequested = false;
  private stopped = false;
  private tickCount = 0;
  private llmTriageCalls = 0;
  private lastPulse: DeputyPulse | null = null;
  private readonly quietAlerts = new Map<string, 'warn' | 'bad'>();
  private readonly triagedKeys = new Set<string>();

  constructor(options: DeputyWatcherOptions) {
    this.repo = options.repo;
    this.intervalMs = Math.max(0, Math.trunc(options.intervalMs ?? 5000));
    this.env = options.env ?? process.env;
    this.adapterResolver =
      options.adapterResolver ??
      ((rt) => (rt === 'mcp' ? null : selectRuntime(rt, this.env)));
    this.nowFn = options.nowFn ?? (() => Date.now() / 1000);
    this.triageHook = options.triageHook ?? null;
    this.blockedTriageMinutes = Math.max(1, options.blockedTriageMinutes ?? 15);
    this.repeatedErrorThreshold = Math.max(2, options.repeatedErrorThreshold ?? 2);
    this.replyEndpoint = options.replyEndpoint ?? null;
    this.onPulse = options.onPulse;
    this.fetchImpl = options.fetchImpl;
  }

  start(): void {
    this.stopped = false;
    if (this.timer || this.intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    this.wakeRequested = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  wake(): void {
    if (this.stopped) return;
    if (this.ticking) {
      this.wakeRequested = true;
      return;
    }
    void this.tick();
  }

  getLastPulse(): DeputyPulse | null {
    return this.lastPulse;
  }

  getStats(): { ticks: number; llmTriageCalls: number } {
    return { ticks: this.tickCount, llmTriageCalls: this.llmTriageCalls };
  }

  private countActiveSlots(tasks: readonly Task[]): number {
    return tasks.filter((t) => ACTIVE_EXEC_STEPS.has(t.step)).length;
  }

  private hasPendingDecision(title: string, taskId: number | null): boolean {
    const pending = this.repo.listVerifyQueue('pending');
    return pending.some((item) => item.title === title && (item.taskId ?? null) === (taskId ?? null));
  }

  private async promptMemberBestEffort(
    member: Agent,
    prompt: string,
    taskId: number,
  ): Promise<void> {
    if (!this.repo.isAutoDispatchEnabled()) return;
    if (!member.pane) return;
    const adapter = this.adapterResolver(member.runtime);
    if (!adapter) return;
    try {
      if (adapter instanceof HeadlessAdapter) {
        await adapter.sendPrompt(member.pane, prompt, this.env, { taskId, repo: this.repo });
      } else {
        await adapter.sendPrompt(member.pane, prompt, this.env);
      }
    } catch {
      // Event transition is authoritative in DB even if runtime wake fails.
    }
  }

  async tick(): Promise<DeputyPulse> {
    if (this.ticking) {
      this.wakeRequested = true;
      return (
        this.lastPulse ?? {
          ts: Math.round(this.nowFn() * 10) / 10,
          mode: this.triageHook ? 'hybrid' : 'deterministic',
          ticks: this.tickCount,
          llmTriageCalls: this.llmTriageCalls,
          activeWorkers: 0,
          maxConcurrentWorkers: 3,
          queuedReady: 0,
          staleWarn: [],
          staleBad: [],
          pendingMailbox: 0,
          lastActions: [],
        }
      );
    }

    this.ticking = true;
    try {
      let project;
      let team: TeamState;
      try {
        project = this.repo.getProject();
        team = this.repo.getTeam();
      } catch {
        const fallbackPulse: DeputyPulse = {
          ts: Math.round(this.nowFn() * 10) / 10,
          mode: this.triageHook ? 'hybrid' : 'deterministic',
          ticks: this.tickCount,
          llmTriageCalls: this.llmTriageCalls,
          activeWorkers: 0,
          maxConcurrentWorkers: 3,
          queuedReady: 0,
          staleWarn: [],
          staleBad: [],
          pendingMailbox: 0,
          lastActions: [],
        };
        this.lastPulse = fallbackPulse;
        return fallbackPulse;
      }

      this.tickCount += 1;
      const now = Math.round(this.nowFn() * 10) / 10;
      const maxConcurrentWorkers = project.maxConcurrentWorkers ?? 3;
      const actions: DeputyActionRecord[] = [];

      // Phase 1: Structured Inter-Agent Mailbox (worker_done / escalation / question)
      const pendingMail = this.repo.listMailbox('pending');
      for (const msg of pendingMail) {
        if (msg.kind === 'worker_done') {
          if (msg.taskId != null) {
            const currentTasks = this.repo.getTasks();
            const target = currentTasks.tasks.find((t) => t.id === msg.taskId);
            if (target && (target.step === 'working' || target.step === 'dispatched') && target.agent === msg.fromAgent) {
              if (target.step === 'dispatched') {
                this.repo.recordEvent({
                  ts: now,
                  who: msg.fromAgent,
                  kind: 'start',
                  task: msg.taskId,
                  text: 'auto-start before deliver',
                });
              }
              this.repo.recordEvent({
                ts: now,
                who: msg.fromAgent,
                kind: 'deliver',
                task: msg.taskId,
                text: msg.summary,
              });
            }
          }
          this.repo.resolveMailbox(msg.id, 'handled', 'deputy', now);
          actions.push({
            kind: 'mailbox',
            taskId: msg.taskId,
            agent: msg.fromAgent,
            detail: `Handled worker_done from @${msg.fromAgent}${msg.taskId ? ` (#${msg.taskId})` : ''}`,
          });
        } else {
          const title = `[${msg.kind}] ${msg.fromAgent}${msg.taskId ? ` (#${msg.taskId})` : ''}`;
          if (!this.hasPendingDecision(title, msg.taskId)) {
            const options =
              msg.options.length > 0
                ? msg.options
                : msg.kind === 'question'
                  ? ['Reply', 'Approve']
                  : ['Unblock', 'Reassign'];
            const askRes = this.repo.askHuman({
              title,
              summary: msg.summary,
              taskId: msg.taskId,
              sourceAgent: msg.fromAgent,
              options,
              urgency: 'high',
            });
            await dispatchNotification(
              {
                source: 'typepoint-tmpa',
                kind: 'decision',
                project: project.name,
                taskId: msg.taskId,
                verifyId: askRes.item.id,
                title: askRes.item.title,
                summary: askRes.item.summary,
                urgency: 'high',
                replyEndpoint: this.replyEndpoint,
                ts: now,
              },
              project.notifications,
              { env: this.env, fetchImpl: this.fetchImpl },
            );
          }
          this.repo.resolveMailbox(msg.id, 'handled', 'deputy', now);
          actions.push({
            kind: 'mailbox',
            taskId: msg.taskId,
            agent: msg.fromAgent,
            detail: `Escalated ${msg.kind} from @${msg.fromAgent} to Decision Gate`,
          });
        }
      }

      // Phase 2: Pipeline auto-progression (delivered -> independent review:true agent)
      let taskState: TaskState = this.repo.getTasks();
      let panes = this.repo.listPaneSnapshots();
      let snapByName = new Map(panes.map((s) => [s.name, s]));
      let activeSlots = this.countActiveSlots(taskState.tasks);
      const autoDispatchEnabled = this.repo.isAutoDispatchEnabled();

      if (autoDispatchEnabled && team.orchestrator !== null) {
        const deliveredTasks = taskState.tasks.filter((t) => t.step === 'delivered');
        for (const dTask of deliveredTasks) {
          if (activeSlots >= maxConcurrentWorkers) break;
          const reviewer = team.agents.find(
            (a) =>
              a.review === true &&
              a.name !== dTask.agent &&
              !openTaskOf(taskState, a.name) &&
              snapByName.get(a.name)?.status !== 'blocked',
          );
          if (!reviewer) continue;

          try {
            const res = this.repo.recordEvent({
              ts: now,
              who: reviewer.name,
              kind: 'review',
              task: dTask.id,
              text: 'begin review',
            });
            taskState = res.state;
            activeSlots = this.countActiveSlots(taskState.tasks);
            await this.promptMemberBestEffort(
              reviewer,
              `Review Task #${dTask.id}: "${dTask.title}" delivered by @${dTask.agent ?? 'worker'}. Inspect diff and report review pass/fail via tmpa_event.`,
              dTask.id,
            );
            actions.push({
              kind: 'review_assign',
              taskId: dTask.id,
              agent: reviewer.name,
              detail: `Assigned independent reviewer @${reviewer.name} to Task #${dTask.id}`,
            });
          } catch {
            // Preserve invariant if state changed concurrently.
          }
        }

        // Phase 3: Deterministic bubble scheduling (readyQueuedTasks -> idle developer)
        taskState = this.repo.getTasks();
        activeSlots = this.countActiveSlots(taskState.tasks);
        const ready = readyQueuedTasks(taskState);

        for (const qTask of ready) {
          if (activeSlots >= maxConcurrentWorkers) break;
          const targetName = extractTargetAgentFromTitle(qTask.title, team.agents);
          const worker = targetName
            ? team.agents.find(
                (a) =>
                  a.name === targetName &&
                  !openTaskOf(taskState, a.name) &&
                  snapByName.get(a.name)?.status !== 'blocked',
              )
            : team.agents.find(
                (a) =>
                  !a.review &&
                  !openTaskOf(taskState, a.name) &&
                  snapByName.get(a.name)?.status !== 'blocked',
              );
          if (!worker) {
            if (targetName) continue;
            break;
          }

          try {
            const res = this.repo.recordEvent({
              ts: now,
              who: team.orchestrator.name,
              kind: 'dispatch',
              to: worker.name,
              task: qTask.id,
              text: `Auto-dispatched by @deputy: ${qTask.title}`,
            });
            taskState = res.state;
            activeSlots = this.countActiveSlots(taskState.tasks);
            const wt = provisionTaskWorktreeForDispatch(this.repo, qTask.id, worker.name, {
              adapter: this.adapterResolver(worker.runtime),
              env: this.env,
            });
            const wtSuffix = wt.ok ? ` Worktree: ${wt.path} (branch ${wt.branch}).` : '';
            await this.promptMemberBestEffort(
              worker,
              `Task #${qTask.id}: ${qTask.title}${qTask.acceptanceCriteria ? ` (Criteria: ${qTask.acceptanceCriteria})` : ''}.${wtSuffix} Report start/progress/deliver via tmpa_event.`,
              qTask.id,
            );
            actions.push({
              kind: 'dispatch',
              taskId: qTask.id,
              agent: worker.name,
              detail: `Dispatched Task #${qTask.id} to @${worker.name}${wt.ok ? ` in ${wt.branch}` : ''}`,
            });
          } catch {
            // Respect deps_unmet / busy / bad_step without crashing tick loop.
          }
        }
      }

      // Phase 4: Honest Quiet-Time Patrol & On-Demand Triage Hook
      taskState = this.repo.getTasks();
      const events: Event[] = this.repo.readLatestEvents(500).items;
      panes = this.repo.listPaneSnapshots();
      snapByName = new Map(panes.map((s) => [s.name, s]));
      const paneHealth = derivePaneHealth(team, taskState.tasks, events, panes, now);

      const staleWarn: string[] = [];
      const staleBad: string[] = [];
      const triageCandidates: TriageRequest[] = [];

      const compressTaskLogs = (taskId: number | null): string[] => {
        const filtered = taskId == null ? events.slice(-8) : events.filter((e) => e.task === taskId).slice(-8);
        return filtered.map((e) => `#${e.n} [${e.kind}] ${e.who}: ${e.text}`);
      };

      for (const row of paneHealth) {
        if (row.currentTaskId === null || row.quietMinutes === null) continue;
        const alertKey = `${row.name}:${row.currentTaskId}`;
        const timeLevel: 'ok' | 'warn' | 'bad' =
          row.quietMinutes >= QUIET_BAD_MINUTES
            ? 'bad'
            : row.quietMinutes >= QUIET_WARN_MINUTES
              ? 'warn'
              : 'ok';

        if (timeLevel === 'warn' || timeLevel === 'bad') {
          if (timeLevel === 'warn') staleWarn.push(row.name);
          else staleBad.push(row.name);

          const prev = this.quietAlerts.get(alertKey);
          const shouldAlert =
            prev === undefined || (prev === 'warn' && timeLevel === 'bad');

          if (shouldAlert) {
            this.quietAlerts.set(alertKey, timeLevel);
            const noteText = `[stale:${timeLevel}] @${row.name} quiet for ${row.quietMinutes}m on Task #${row.currentTaskId}`;
            this.repo.recordEvent({
              ts: now,
              who: 'deputy',
              kind: 'note',
              task: row.currentTaskId,
              text: noteText,
            });
            await dispatchNotification(
              {
                source: 'typepoint-tmpa',
                kind: 'alert',
                project: project.name,
                taskId: row.currentTaskId,
                verifyId: null,
                title: `Quiet alert (${timeLevel}): @${row.name}`,
                summary: noteText,
                urgency: timeLevel === 'bad' ? 'high' : 'normal',
                replyEndpoint: this.replyEndpoint,
                ts: now,
              },
              project.notifications,
              { env: this.env, fetchImpl: this.fetchImpl },
            );
            actions.push({
              kind: 'stale',
              taskId: row.currentTaskId,
              agent: row.name,
              detail: noteText,
            });
          }

          if (timeLevel === 'bad') {
            triageCandidates.push({
              reason: 'stale_bad',
              taskId: row.currentTaskId,
              agent: row.name,
              summary: `@${row.name} exceeded ${QUIET_BAD_MINUTES}m quiet threshold (${row.quietMinutes}m) on Task #${row.currentTaskId}`,
              compressedLogs: compressTaskLogs(row.currentTaskId),
              ts: now,
            });
          }
        } else {
          this.quietAlerts.delete(alertKey);
        }
      }

      for (const task of taskState.tasks) {
        if (task.step !== 'blocked') continue;
        const logs = compressTaskLogs(task.id);
        const blockedCount = task.history.filter((h) => h.step === 'blocked').length;
        const blockedMinutes = Math.max(0, (now - task.since) / 60);
        const hasConflict = logs.some((line) => /merge conflict|conflict/i.test(line));

        let reason: TriageRequest['reason'] | null = null;
        if (hasConflict) reason = 'merge_conflict';
        else if (blockedCount >= this.repeatedErrorThreshold) reason = 'repeated_errors';
        else if (blockedMinutes >= this.blockedTriageMinutes) reason = 'blocked_timeout';

        if (reason) {
          triageCandidates.push({
            reason,
            taskId: task.id,
            agent: task.agent,
            summary: `Task #${task.id} (${task.title}) blocked (${reason})`,
            compressedLogs: logs,
            ts: now,
          });
        }
      }

      for (const cand of triageCandidates) {
        const dedupKey = `${cand.taskId ?? 'none'}:${cand.reason}`;
        if (this.triagedKeys.has(dedupKey)) continue;
        this.triagedKeys.add(dedupKey);

        let triageSummary = cand.summary;
        let escalate = true;
        if (this.triageHook) {
          try {
            const res = await this.triageHook(cand);
            this.llmTriageCalls += 1;
            triageSummary = res.suggestedAction
              ? `${res.summary} (Action: ${res.suggestedAction})`
              : res.summary;
            escalate = res.escalateToHuman !== false;
          } catch (error) {
            triageSummary = `${cand.summary} (triage fallback: ${(error as Error).message})`;
            escalate = true;
          }
        }

        const noteText = `[triage:${cand.reason}] ${triageSummary}`;
        this.repo.recordEvent({
          ts: now,
          who: 'deputy',
          kind: 'note',
          task: cand.taskId,
          text: noteText,
        });

        if (escalate) {
          const gateTitle = `[triage:${cand.reason}]${cand.taskId ? ` Task #${cand.taskId}` : ''}`;
          if (!this.hasPendingDecision(gateTitle, cand.taskId)) {
            const askRes = this.repo.askHuman({
              title: gateTitle,
              summary: triageSummary,
              taskId: cand.taskId,
              sourceAgent: cand.agent ?? 'deputy',
              options: ['Inspect Logs', 'Reassign', 'Unblock'],
              urgency: 'high',
            });
            await dispatchNotification(
              {
                source: 'typepoint-tmpa',
                kind: 'blocked',
                project: project.name,
                taskId: cand.taskId,
                verifyId: askRes.item.id,
                title: askRes.item.title,
                summary: askRes.item.summary,
                urgency: 'high',
                replyEndpoint: this.replyEndpoint,
                ts: now,
              },
              project.notifications,
              { env: this.env, fetchImpl: this.fetchImpl },
            );
          }
        }

        actions.push({
          kind: 'triage',
          taskId: cand.taskId,
          agent: cand.agent,
          detail: noteText,
        });
      }

      const finalTasks = this.repo.getTasks();
      const pulse: DeputyPulse = {
        ts: now,
        mode: this.triageHook ? 'hybrid' : 'deterministic',
        ticks: this.tickCount,
        llmTriageCalls: this.llmTriageCalls,
        activeWorkers: this.countActiveSlots(finalTasks.tasks),
        maxConcurrentWorkers,
        queuedReady: readyQueuedTasks(finalTasks).length,
        staleWarn,
        staleBad,
        pendingMailbox: this.repo.listMailbox('pending').length,
        lastActions: actions,
      };
      this.lastPulse = pulse;
      this.onPulse?.(pulse);
      return pulse;
    } finally {
      this.ticking = false;
      if (this.wakeRequested && !this.stopped) {
        this.wakeRequested = false;
        void this.tick();
      }
    }
  }
}
