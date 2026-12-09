import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { HubRepository } from '../db/repository.js';
import type { AgentKind, AgentStatus, PaneSnapshot, Task, TeamState } from '../types.js';
import { RuntimeError, type RuntimeAdapter, type RuntimePane } from './adapter.js';
import {
  buildHeadlessInvocation,
  detectInstalledAgents,
  detectInteractiveBlock,
  estimateTokensFromText,
  resolveAgentBinaryPath,
} from './agents.js';

export interface HeadlessSlotSnapshot {
  paneId: string;
  name: string;
  kind: AgentKind;
  role: string;
  review: boolean;
  model: string | null;
  permission: 'default' | 'auto';
  cwd: string;
  sessionId: string;
  label: string | null;
  status: AgentStatus;
  pid: number | null;
  estimatedTokens: number;
  lastExitCode: number | null;
  lastError: string | null;
  logs: string[];
  brief: string | null;
}

export interface HeadlessAdapterOptions {
  maxConcurrentWorkers?: number;
  repo?: HubRepository | null;
  maxLogLines?: number;
  onSlotChange?: (slot: HeadlessSlotSnapshot) => void;
}

interface InternalSlot extends HeadlessSlotSnapshot {
  args: string[];
  since: number;
  child: ChildProcess | null;
  closed: boolean;
  interactiveBlocked: boolean;
}

interface PendingPrompt {
  slot: InternalSlot;
  text: string;
  env: NodeJS.ProcessEnv;
  taskId: number | null;
  repo: HubRepository | null;
}

const ACTIVE_TASK_STEPS = new Set<Task['step']>([
  'dispatched',
  'working',
  'delivered',
  'in_review',
  'reviewed',
  'accepted',
  'verify',
]);

function lastRegexInt(text: string, re: RegExp): number {
  let last = 0;
  let match: RegExpExecArray | null;
  re.lastIndex = 0;
  while ((match = re.exec(text)) !== null) {
    const parsed = Number(String(match[1] ?? '').replaceAll(',', ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      last = Math.round(parsed);
    }
  }
  return last;
}

export function parseCliTokenUsage(text: string): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
} | null {
  if (!text) return null;
  const input = lastRegexInt(
    text,
    /(?:^|[^a-zA-Z0-9_])"?(?:input_tokens|inputTokens|prompt_tokens)"?\s*[:=]\s*([\d,]+)/gi,
  );
  const output = lastRegexInt(
    text,
    /(?:^|[^a-zA-Z0-9_])"?(?:output_tokens|outputTokens|completion_tokens)"?\s*[:=]\s*([\d,]+)/gi,
  );
  const cacheRead = lastRegexInt(
    text,
    /(?:^|[^a-zA-Z0-9_])"?(?:cache_read_input_tokens|cached_input_tokens|cacheRead)"?\s*[:=]\s*([\d,]+)/gi,
  );
  const cacheWrite = lastRegexInt(
    text,
    /(?:^|[^a-zA-Z0-9_])"?(?:cache_creation_input_tokens|cacheWrite)"?\s*[:=]\s*([\d,]+)/gi,
  );
  if (input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0) {
    return { input, output, cacheRead, cacheWrite };
  }

  const codexTotal = lastRegexInt(text, /tokens\s+used\s*[\r\n:]+\s*([\d,]+)/gi);
  if (codexTotal > 0) {
    const estInput = Math.round(codexTotal * 0.72);
    return {
      input: estInput,
      output: Math.max(0, codexTotal - estInput),
      cacheRead: 0,
      cacheWrite: 0,
    };
  }
  return null;
}

export class HeadlessAdapter implements RuntimeAdapter {
  readonly kind = 'headless' as const;

  private maxConcurrentWorkers: number;
  private readonly defaultRepo: HubRepository | null;
  private readonly maxLogLines: number;
  private readonly onSlotChange?: (slot: HeadlessSlotSnapshot) => void;

  private slotSeq = 0;
  private readonly slots = new Map<string, InternalSlot>();
  private readonly pendingQueue: PendingPrompt[] = [];
  private activeRuns = 0;
  private peakConcurrent = 0;
  private readonly idleWaiters: Array<() => void> = [];

  constructor(options: HeadlessAdapterOptions = {}) {
    this.maxConcurrentWorkers = Math.max(1, Math.min(32, Math.trunc(options.maxConcurrentWorkers ?? 3)));
    this.defaultRepo = options.repo ?? null;
    this.maxLogLines = Math.max(20, Math.trunc(options.maxLogLines ?? 200));
    this.onSlotChange = options.onSlotChange;
  }

  isAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
    return detectInstalledAgents(env).some((a) => a.found);
  }

  inSession(): boolean {
    return false;
  }

  currentPane(): string | null {
    return null;
  }

  setMaxConcurrentWorkers(limit: number): void {
    if (Number.isFinite(limit) && limit >= 1) {
      this.maxConcurrentWorkers = Math.min(32, Math.trunc(limit));
      this.drainQueue();
    }
  }

  getMetrics(): {
    activeRuns: number;
    queuedRuns: number;
    peakConcurrent: number;
    maxConcurrentWorkers: number;
  } {
    return {
      activeRuns: this.activeRuns,
      queuedRuns: this.pendingQueue.length,
      peakConcurrent: this.peakConcurrent,
      maxConcurrentWorkers: this.maxConcurrentWorkers,
    };
  }

  private resolveSlot(target: string): InternalSlot | null {
    const byPane = this.slots.get(target);
    if (byPane && !byPane.closed) return byPane;
    for (const slot of this.slots.values()) {
      if (!slot.closed && slot.name === target) return slot;
    }
    return null;
  }

  getSlot(target: string): HeadlessSlotSnapshot | null {
    const slot = this.resolveSlot(target);
    if (!slot) return null;
    return this.toSnapshot(slot);
  }

  hydrateFromTeam(team: TeamState, root: string, env: NodeJS.ProcessEnv = process.env): void {
    const members = [...(team.orchestrator ? [team.orchestrator] : []), ...team.agents];
    const now = Math.round((Date.now() / 1000) * 10) / 10;
    for (const member of members) {
      if (member.runtime !== 'headless' || !member.pane) continue;
      const m = /^hl-(\d+)$/.exec(member.pane);
      if (m) {
        const seqNum = Number(m[1]);
        if (Number.isFinite(seqNum) && seqNum > this.slotSeq) {
          this.slotSeq = seqNum;
        }
      }
      const existing = this.slots.get(member.pane);
      if (existing && !existing.closed) continue;
      const bin = resolveAgentBinaryPath(member.kind, env);
      this.slots.set(member.pane, {
        paneId: member.pane,
        name: member.name,
        kind: member.kind,
        role: member.role,
        review: member.review,
        model: member.model,
        permission: member.permission,
        cwd: member.cwd ?? root,
        sessionId: member.session ?? randomUUID(),
        label: member.name,
        status: bin ? 'idle' : 'blocked',
        pid: null,
        estimatedTokens: member.estimatedTokens ?? 0,
        lastExitCode: member.lastExitCode ?? null,
        lastError: bin ? null : `Executable not found for ${member.kind}`,
        logs: [],
        brief: null,
        args: [],
        since: now,
        child: null,
        closed: false,
        interactiveBlocked: false,
      });
    }
  }

  private toSnapshot(slot: InternalSlot): HeadlessSlotSnapshot {
    return {
      paneId: slot.paneId,
      name: slot.name,
      kind: slot.kind,
      role: slot.role,
      review: slot.review,
      model: slot.model,
      permission: slot.permission,
      cwd: slot.cwd,
      sessionId: slot.sessionId,
      label: slot.label,
      status: slot.status,
      pid: slot.pid,
      estimatedTokens: slot.estimatedTokens,
      lastExitCode: slot.lastExitCode,
      lastError: slot.lastError,
      logs: [...slot.logs],
      brief: slot.brief,
    };
  }

  private emitSlot(slot: InternalSlot): void {
    if (this.onSlotChange) {
      this.onSlotChange(this.toSnapshot(slot));
    }
  }

  private syncSlotToRepo(slot: InternalSlot, repoOverride?: HubRepository | null, taskId?: number | null): void {
    const repo = repoOverride ?? this.defaultRepo;
    if (!repo) return;
    const now = Math.round((Date.now() / 1000) * 10) / 10;
    try {
      const snap: PaneSnapshot = {
        name: slot.name,
        paneId: slot.paneId,
        runtime: 'headless',
        kind: slot.kind,
        status: slot.status,
        interrupted: slot.status === 'blocked' ? slot.lastError : null,
        since: slot.since,
        lastHeartbeatAt: now,
      };
      repo.upsertPaneSnapshots([snap]);
      repo.updateTeamMemberRuntimeMeta(slot.name, {
        pid: slot.pid,
        cwd: slot.cwd,
        estimatedTokens: slot.estimatedTokens,
        lastExitCode: slot.lastExitCode,
        lastError: slot.lastError,
      });
      if (slot.status === 'working' && taskId != null) {
        const task = repo.getTasks().tasks.find((t) => t.id === taskId);
        if (task && task.step === 'dispatched' && task.agent === slot.name) {
          repo.recordEvent({
            who: slot.name,
            kind: 'start',
            task: taskId,
            text: `Headless worker @${slot.name} started${slot.pid ? ` (pid ${slot.pid})` : ''}`,
          });
        }
      }
      if (slot.status === 'blocked' && taskId != null) {
        const task = repo.getTasks().tasks.find((t) => t.id === taskId);
        if (task && ACTIVE_TASK_STEPS.has(task.step)) {
          const team = repo.getTeam();
          const actor =
            task.agent === slot.name || team.orchestrator?.name === slot.name
              ? slot.name
              : team.orchestrator?.name;
          if (actor) {
            repo.recordEvent({
              who: actor,
              kind: 'blocked',
              task: taskId,
              text: slot.lastError ?? `Headless worker ${slot.name} blocked`,
            });
          }
        }
      }
    } catch {
      // Ignore repository write failures if caller closed DB during teardown.
    }
  }

  private appendLogLines(slot: InternalSlot, chunk: string): void {
    const lines = chunk.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
    if (lines.length === 0) return;
    slot.logs.push(...lines);
    if (slot.logs.length > this.maxLogLines) {
      slot.logs.splice(0, slot.logs.length - this.maxLogLines);
    }
  }

  async listPanes(): Promise<RuntimePane[]> {
    const out: RuntimePane[] = [];
    for (const slot of this.slots.values()) {
      if (slot.closed) continue;
      out.push({
        paneId: slot.paneId,
        name: slot.label ?? slot.name,
        agent: slot.name,
        status: slot.status,
        cwd: slot.cwd,
        currentCommand: slot.kind,
      });
    }
    return out;
  }

  async splitPane(_parentPane: string, _direction: 'right' | 'down', cwd: string): Promise<string> {
    this.slotSeq += 1;
    const paneId = `hl-${this.slotSeq}`;
    const now = Math.round((Date.now() / 1000) * 10) / 10;
    this.slots.set(paneId, {
      paneId,
      name: paneId,
      kind: 'claude',
      role: 'worker',
      review: false,
      model: null,
      permission: 'default',
      cwd,
      sessionId: randomUUID(),
      label: null,
      status: 'idle',
      pid: null,
      estimatedTokens: 0,
      lastExitCode: null,
      lastError: null,
      logs: [],
      brief: null,
      args: [],
      since: now,
      child: null,
      closed: false,
      interactiveBlocked: false,
    });
    return paneId;
  }

  registerMemberMeta(
    target: string,
    meta: { role?: string; review?: boolean; model?: string | null; permission?: 'default' | 'auto' },
  ): void {
    const slot = this.resolveSlot(target);
    if (!slot) return;
    if (meta.role !== undefined) slot.role = meta.role;
    if (meta.review !== undefined) slot.review = meta.review;
    if (meta.model !== undefined) slot.model = meta.model;
    if (meta.permission !== undefined) slot.permission = meta.permission;
  }

  configureBrief(paneId: string, brief: string): void {
    const slot = this.resolveSlot(paneId);
    if (!slot) return;
    slot.brief = brief.trim() || null;
  }

  setSlotCwd(target: string, cwd: string): void {
    const slot = this.resolveSlot(target);
    if (!slot) return;
    slot.cwd = cwd;
  }

  async startAgent(
    name: string,
    kind: AgentKind,
    paneId: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<void> {
    const slot = this.resolveSlot(paneId);
    if (!slot) {
      throw new RuntimeError('unknown_pane', `Headless slot not found: ${paneId}`);
    }
    slot.name = name;
    slot.kind = kind;
    slot.args = [...args];
    slot.sessionId = randomUUID();

    // Infer model / auto-permission flags when called purely through RuntimeAdapter interface.
    const modelFlagIdx = args.indexOf('--model');
    if (modelFlagIdx !== -1 && args[modelFlagIdx + 1]) {
      slot.model = args[modelFlagIdx + 1];
    }
    if (args.includes('--permission-mode') || args.includes('--approve-for-me') || args.includes('--approval-mode') || args.includes('--auto')) {
      slot.permission = 'auto';
    }

    const bin = resolveAgentBinaryPath(kind, env);
    if (!bin) {
      slot.status = 'blocked';
      slot.lastError = `Executable not found for ${kind}`;
    } else {
      slot.status = 'idle';
      slot.lastError = null;
    }
    this.emitSlot(slot);
    this.syncSlotToRepo(slot);
  }

  async sendPrompt(
    target: string,
    text: string,
    env: NodeJS.ProcessEnv = process.env,
    options?: { taskId?: number | null; repo?: HubRepository | null },
  ): Promise<void> {
    const slot = this.resolveSlot(target);
    if (!slot) {
      throw new RuntimeError('unknown_pane', `Headless slot not found: ${target}`);
    }
    const bin = resolveAgentBinaryPath(slot.kind, env);
    if (!bin) {
      slot.status = 'blocked';
      slot.lastError = `Executable not found for ${slot.kind}`;
      this.emitSlot(slot);
      this.syncSlotToRepo(slot, options?.repo, options?.taskId);
      throw new RuntimeError('missing_binary', slot.lastError);
    }

    const job: PendingPrompt = {
      slot,
      text,
      env,
      taskId: options?.taskId ?? null,
      repo: options?.repo ?? null,
    };

    if (this.activeRuns < this.maxConcurrentWorkers && !slot.child) {
      this.launchPrompt(job);
    } else {
      this.pendingQueue.push(job);
    }
  }

  private launchPrompt(job: PendingPrompt): void {
    const { slot, text, env, taskId, repo } = job;
    if (slot.closed) {
      this.drainQueue();
      this.maybeResolveIdleWaiters();
      return;
    }

    const composedPrompt = slot.brief && !text.startsWith(slot.brief) ? `${slot.brief}\n\n${text}` : text;
    const invocation = buildHeadlessInvocation(
      {
        name: slot.name,
        role: slot.role,
        kind: slot.kind,
        model: slot.model,
        permission: slot.permission,
        review: slot.review,
      },
      composedPrompt,
      { env, sessionId: slot.sessionId },
    );

    const promptTokensEst = estimateTokensFromText(composedPrompt);
    let outputTokensEst = 0;
    let outputTail = '';
    slot.estimatedTokens += promptTokensEst;
    slot.status = 'working';
    slot.lastError = null;
    slot.lastExitCode = null;
    slot.interactiveBlocked = false;
    slot.since = Math.round((Date.now() / 1000) * 10) / 10;

    let child: ChildProcess;
    try {
      child = spawn(invocation.command, invocation.args, {
        cwd: slot.cwd,
        env: { ...env, ...invocation.envPatch },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      });
    } catch (error) {
      slot.status = 'blocked';
      slot.pid = null;
      slot.lastError = (error as Error).message;
      this.emitSlot(slot);
      this.syncSlotToRepo(slot, repo, taskId);
      this.drainQueue();
      this.maybeResolveIdleWaiters();
      return;
    }

    slot.child = child;
    slot.pid = child.pid ?? null;
    this.activeRuns += 1;
    if (this.activeRuns > this.peakConcurrent) {
      this.peakConcurrent = this.activeRuns;
    }

    this.emitSlot(slot);
    this.syncSlotToRepo(slot, repo, taskId);

    const handleChunk = (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      this.appendLogLines(slot, str);
      const outEst = estimateTokensFromText(str);
      outputTokensEst += outEst;
      slot.estimatedTokens += outEst;
      if (str.length >= 65536) {
        outputTail = str.slice(-65536);
      } else {
        outputTail = (outputTail + str).slice(-65536);
      }
      if (!slot.interactiveBlocked) {
        const blockReason = detectInteractiveBlock(str);
        if (blockReason) {
          slot.interactiveBlocked = true;
          slot.status = 'blocked';
          slot.lastError = blockReason;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore kill error if child already exited
          }
          this.emitSlot(slot);
          this.syncSlotToRepo(slot, repo, taskId);
        }
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    let settled = false;
    const finish = (code: number | null, spawnErr?: Error) => {
      if (settled) return;
      settled = true;
      this.activeRuns = Math.max(0, this.activeRuns - 1);
      slot.child = null;
      slot.pid = null;
      slot.lastExitCode = code;

      if (spawnErr) {
        slot.status = 'blocked';
        slot.lastError = spawnErr.message;
      } else if (!slot.interactiveBlocked) {
        if (code === 0) {
          slot.status = 'idle';
          slot.lastError = null;
        } else {
          slot.status = 'blocked';
          const tail = slot.logs.slice(-2).join(' | ');
          slot.lastError = tail
            ? `Process exited with code ${String(code)}: ${tail}`
            : `Process exited with code ${String(code)}`;
        }
      }

      const targetRepo = repo ?? this.defaultRepo;
      const parsedTokens = parseCliTokenUsage(outputTail);
      const tokenDelta = parsedTokens ?? {
        input: promptTokensEst,
        output: outputTokensEst,
        cacheRead: 0,
        cacheWrite: 0,
      };
      if (
        targetRepo &&
        tokenDelta.input + tokenDelta.output + tokenDelta.cacheRead + tokenDelta.cacheWrite > 0
      ) {
        try {
          targetRepo.recordTokenDelta({
            agent: slot.name,
            tool: slot.kind,
            input: tokenDelta.input,
            output: tokenDelta.output,
            cacheRead: tokenDelta.cacheRead,
            cacheWrite: tokenDelta.cacheWrite,
            sessions: 1,
          });
        } catch {
          // Ignore token persistence failure if DB is already closed.
        }
      }

      this.emitSlot(slot);
      this.syncSlotToRepo(slot, repo, taskId);
      this.drainQueue();
      this.maybeResolveIdleWaiters();
    };

    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
  }

  private drainQueue(): void {
    while (this.activeRuns < this.maxConcurrentWorkers && this.pendingQueue.length > 0) {
      const nextIdx = this.pendingQueue.findIndex(
        (job) => !job.slot.closed && job.slot.child === null,
      );
      if (nextIdx === -1) break;
      const [job] = this.pendingQueue.splice(nextIdx, 1);
      this.launchPrompt(job);
    }
  }

  private maybeResolveIdleWaiters(): void {
    if (this.activeRuns === 0 && this.pendingQueue.length === 0) {
      while (this.idleWaiters.length > 0) {
        const resolve = this.idleWaiters.shift()!;
        resolve();
      }
    }
  }

  async waitForAllIdle(timeoutMs = 10000): Promise<void> {
    if (this.activeRuns === 0 && this.pendingQueue.length === 0) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.idleWaiters.indexOf(onIdle);
        if (idx !== -1) this.idleWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for headless workers (active=${this.activeRuns}, queued=${this.pendingQueue.length})`));
      }, timeoutMs);
      timer.unref();
      const onIdle = () => {
        clearTimeout(timer);
        resolve();
      };
      this.idleWaiters.push(onIdle);
    });
  }

  async getStatus(target: string): Promise<AgentStatus> {
    const slot = this.resolveSlot(target);
    return slot ? slot.status : 'unknown';
  }

  async renamePane(paneId: string, label: string): Promise<void> {
    const slot = this.resolveSlot(paneId);
    if (slot) {
      slot.label = label;
    }
  }

  async closePane(paneId: string): Promise<void> {
    const slot = this.resolveSlot(paneId);
    if (!slot) return;
    slot.closed = true;
    for (let i = this.pendingQueue.length - 1; i >= 0; i -= 1) {
      if (this.pendingQueue[i].slot.paneId === slot.paneId) {
        this.pendingQueue.splice(i, 1);
      }
    }
    if (slot.child) {
      try {
        slot.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      slot.child = null;
      slot.pid = null;
    }
    this.slots.delete(slot.paneId);
    this.maybeResolveIdleWaiters();
  }

  async notify(): Promise<void> {
    // Headless runtime uses DB / SSE / Webhook notifications handled by sink.ts.
  }
}
