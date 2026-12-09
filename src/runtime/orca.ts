import { execFile, execFileSync } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { AgentKind, AgentStatus } from '../types.js';
import {
  RuntimeError,
  type RuntimeAdapter,
  type RuntimePane,
  type StartAgentOptions,
  type StartAgentResult,
} from './adapter.js';
import { resolveExecutablePath } from './agents.js';

/*
 * Orca runtime adapter.
 *
 * Drives the local Orca desktop runtime exclusively through its public `orca` CLI with `--json`
 * envelopes ({ ok, result } / { ok: false, error: { code, message, data } }).
 *
 * Pane model (how the herdr-style RuntimeAdapter contract maps onto Orca):
 *  - splitPane   -> resolves (or registers via `orca repo add`) the Orca workspace for `cwd` and
 *                   returns a *pending* slot id `orca-pending:<nonce>:<worktreeId>`. Orca has no
 *                   "empty pane, start agent later" primitive: the agent tab is created by
 *                   `orca agent launch`, so the real pane id only exists after startAgent.
 *  - startAgent  -> `orca agent launch --surface terminal` in that workspace and returns the real
 *                   terminal handle (`term_...`) so the orchestrator can persist it. The initial
 *                   brief is passed as `--prompt` so Orca journals it with the launch.
 *  - sendPrompt  -> `orca orchestration send` for terminal handles, `orca agent send` for chats
 *                   addressed as `orca_session_id:<id>`.
 *  - getStatus / listPanes -> `orca terminal show|list` joined with `orca agent list|show`.
 *  - renamePane  -> `orca terminal rename` (tab title) / `orca chat rename`.
 *  - closePane   -> `orca terminal close --terminal <handle>` (one terminal, never a workspace).
 *  - notify      -> Orca has no toast command; the sanctioned attention signal is the workspace
 *                   card: `orca worktree set --comment "<title>: <body>" --unread`.
 *
 * Anything Orca cannot do is reported as a RuntimeError instead of silently succeeding.
 */

type JSONObject = Record<string, unknown>;

export const ORCA_PENDING_PREFIX = 'orca-pending:';
export const ORCA_SESSION_PREFIX = 'orca_session_id:';
const DEFAULT_TIMEOUT_MS = 30000;
const LAUNCH_TIMEOUT_MS = 90000;

// tmpa agent kind -> Orca `--agent` id (see `orca agent installed --json`).
export const ORCA_AGENT_IDS: Readonly<Record<AgentKind, string>> = Object.freeze({
  claude: 'claude',
  codex: 'codex',
  deepseek: 'dsh',
  gemini: 'gemini',
  pi: 'pi',
  opencode: 'opencode',
  antigravity: 'antigravity',
  agy: 'agy',
  grok: 'grok',
});

function isObject(value: unknown): value is JSONObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function toEpochSec(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? Math.round((value / 1000) * 10) / 10 : Math.round(value * 10) / 10;
}

export function isOrcaTerminalHandle(paneId: string): boolean {
  return paneId.startsWith('term_');
}

export function isOrcaChatTarget(paneId: string): boolean {
  return paneId.startsWith(ORCA_SESSION_PREFIX);
}

export function isOrcaPendingSlot(paneId: string): boolean {
  return paneId.startsWith(ORCA_PENDING_PREFIX);
}

export function formatPendingSlot(worktreeId: string): string {
  return `${ORCA_PENDING_PREFIX}${randomUUID().slice(0, 8)}:${worktreeId}`;
}

export function parsePendingSlot(paneId: string): string | null {
  if (!isOrcaPendingSlot(paneId)) return null;
  const rest = paneId.slice(ORCA_PENDING_PREFIX.length);
  const idx = rest.indexOf(':');
  if (idx <= 0 || idx === rest.length - 1) return null;
  return rest.slice(idx + 1);
}

/** Map Orca agent states (working | blocked | waiting | done) onto tmpa AgentStatus. */
export function mapOrcaAgentState(state: unknown): AgentStatus {
  switch (state) {
    case 'working':
      return 'working';
    case 'blocked':
    case 'waiting':
      // Both mean the agent needs a person (permission / trust / startup menu).
      return 'blocked';
    case 'done':
    case 'idle':
      // Orca reports a terminal agent sitting at its prompt as `done`; for tmpa it is ready for work.
      return 'idle';
    default:
      return 'unknown';
  }
}

function envelopeError(parsed: JSONObject): RuntimeError {
  const err = parsed.error;
  const code = isObject(err) && typeof err.code === 'string' ? err.code : 'command_failed';
  let message = isObject(err) && typeof err.message === 'string' ? err.message : 'orca reported an error';
  const data = isObject(err) && isObject(err.data) ? err.data : null;
  const nextSteps = data && Array.isArray(data.nextSteps) ? data.nextSteps.filter((s) => typeof s === 'string') : [];
  if ((message === code || message.length < 24) && nextSteps.length > 0) {
    message = `${message}: ${nextSteps.slice(0, 2).join(' ')}`;
  }
  return new RuntimeError(code, `orca: ${message}`);
}

function parseEnvelope(text: string): JSONObject | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function canonicalDir(dir: string): string {
  const abs = isAbsolute(dir) ? dir : resolve(dir);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function gitTopLevel(dir: string, env: NodeJS.ProcessEnv): string | null {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    return out ? canonicalDir(out) : null;
  } catch {
    return null;
  }
}

interface WorkspaceRef {
  worktreeId: string;
  path: string;
}

export class OrcaAdapter implements RuntimeAdapter {
  readonly kind = 'orca' as const;
  private readonly workspaceByRoot = new Map<string, WorkspaceRef>();
  private lastWorkspace: WorkspaceRef | null = null;

  /** Resolve the Orca CLI: TMPA_ORCA_BIN override, then `orca` on PATH, then ORCA_CLI_COMMAND. */
  resolveBinary(env: NodeJS.ProcessEnv = process.env): string | null {
    const override = env.TMPA_ORCA_BIN;
    if (override) {
      if (isAbsolute(override)) return existsSync(override) ? override : null;
      return resolveExecutablePath(override, env);
    }
    const onPath = resolveExecutablePath('orca', env);
    if (onPath) return onPath;
    const fromOrca = env.ORCA_CLI_COMMAND;
    if (fromOrca && isAbsolute(fromOrca) && existsSync(fromOrca)) return fromOrca;
    return null;
  }

  isAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
    return this.resolveBinary(env) !== null;
  }

  /** True when tmpa itself runs inside an Orca terminal or Orca chat session. */
  inSession(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env.ORCA_TERMINAL_HANDLE || env.ORCA_AGENT_SESSION_ID);
  }

  currentPane(env: NodeJS.ProcessEnv = process.env): string | null {
    if (env.ORCA_TERMINAL_HANDLE) return env.ORCA_TERMINAL_HANDLE;
    if (env.ORCA_AGENT_SESSION_ID) return `${ORCA_SESSION_PREFIX}${env.ORCA_AGENT_SESSION_ID}`;
    return null;
  }

  private call(
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
    options: { timeoutMs?: number; cwd?: string } = {},
  ): Promise<JSONObject> {
    const bin = this.resolveBinary(env);
    if (!bin) {
      return Promise.reject(
        new RuntimeError('not_found', 'orca executable was not found (PATH, ORCA_CLI_COMMAND or TMPA_ORCA_BIN)'),
      );
    }
    const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const fullArgs = [...args, '--json'];
    return new Promise((resolvePromise, reject) => {
      execFile(
        bin,
        fullArgs,
        {
          encoding: 'utf8',
          shell: false,
          env,
          cwd: options.cwd,
          timeout,
          killSignal: 'SIGKILL',
          maxBuffer: 8 * 1024 * 1024,
        },
        (error: ExecFileException | null, stdout: string, stderr: string) => {
          // Orca prints its JSON error envelope on stdout and exits non-zero, so parse first.
          const parsed = parseEnvelope(stdout);
          if (parsed && parsed.ok === false) {
            reject(envelopeError(parsed));
            return;
          }
          if (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
              reject(new RuntimeError('not_found', `orca executable not found: ${bin}`));
              return;
            }
            if (error.killed && error.signal === 'SIGKILL') {
              reject(new RuntimeError('timeout', `orca ${args.slice(0, 2).join(' ')} timed out after ${timeout} ms`));
              return;
            }
            const errEnvelope = parseEnvelope(stderr);
            if (errEnvelope && errEnvelope.ok === false) {
              reject(envelopeError(errEnvelope));
              return;
            }
            reject(new RuntimeError('command_failed', stderr.trim() || stdout.trim() || error.message));
            return;
          }
          if (!parsed) {
            reject(new RuntimeError('invalid_json', `orca ${args.slice(0, 2).join(' ')} returned invalid JSON`));
            return;
          }
          if (parsed.ok !== true || !isObject(parsed.result)) {
            reject(new RuntimeError('invalid_response', 'orca returned an invalid result envelope'));
            return;
          }
          resolvePromise(parsed.result);
        },
      );
    });
  }

  private async showWorkspace(selector: string, env: NodeJS.ProcessEnv): Promise<WorkspaceRef | null> {
    try {
      const res = await this.call(['worktree', 'show', '--worktree', selector], env);
      const wt = isObject(res.worktree) ? res.worktree : null;
      const id = wt ? str(wt.id) : null;
      if (!wt || !id) throw new RuntimeError('invalid_response', 'orca worktree show returned no worktree id');
      return { worktreeId: id, path: str(wt.path) ?? '' };
    } catch (error) {
      if (error instanceof RuntimeError && error.code === 'selector_not_found') return null;
      throw error;
    }
  }

  /**
   * Find the Orca workspace whose path is exactly the project root (git top-level, else cwd).
   * When `register` is true and none exists, add the root to Orca as a project (`orca repo add`).
   */
  async resolveWorkspace(
    cwd: string,
    env: NodeJS.ProcessEnv = process.env,
    options: { register?: boolean } = {},
  ): Promise<WorkspaceRef> {
    const dir = canonicalDir(cwd);
    const top = gitTopLevel(dir, env);
    const root = top ?? dir;
    const cached = this.workspaceByRoot.get(root);
    if (cached) return cached;

    let ws = await this.showWorkspace(`path:${root}`, env);
    if (!ws && options.register) {
      await this.call(['repo', 'add', '--path', root, '--kind', top ? 'git' : 'folder'], env);
      ws = await this.showWorkspace(`path:${root}`, env);
    }
    if (!ws) {
      throw new RuntimeError(
        'workspace_not_found',
        `No Orca workspace is registered at ${root}. Run \`orca repo add --path ${root}\` or apply a team with runtime "orca" first.`,
      );
    }
    this.workspaceByRoot.set(root, ws);
    this.lastWorkspace = ws;
    return ws;
  }

  async splitPane(
    _parentPane: string,
    _direction: 'right' | 'down',
    cwd: string,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<string> {
    // Orca decides tab/split placement from the workspace's own settings; parent/direction do not apply.
    const ws = await this.resolveWorkspace(cwd, env, { register: true });
    return formatPendingSlot(ws.worktreeId);
  }

  async startAgent(
    name: string,
    kind: AgentKind,
    paneId: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
    options: StartAgentOptions = {},
  ): Promise<StartAgentResult> {
    const worktreeId = parsePendingSlot(paneId);
    if (!worktreeId) {
      throw new RuntimeError(
        'unsupported',
        `Orca cannot start an agent inside existing pane ${paneId}; \`orca agent launch\` always opens a new tab. Use splitPane first.`,
      );
    }
    const agentId = ORCA_AGENT_IDS[kind];
    if (!agentId) throw new RuntimeError('unsupported', `No Orca agent id for tmpa agent kind "${kind}"`);

    const installed = await this.call(['agent', 'installed', '--worktree', `id:${worktreeId}`], env);
    const ids = Array.isArray(installed.agents)
      ? installed.agents.map((a) => (isObject(a) ? str(a.id) : null)).filter((id): id is string => id !== null)
      : [];
    if (!ids.includes(agentId)) {
      throw new RuntimeError(
        'agent_not_installed',
        `Orca cannot launch "${agentId}" for ${name} on this host (installed: ${ids.join(', ') || 'none'})`,
      );
    }

    // Orca launches agents with the user's own per-agent settings; only --model maps across.
    const warnings: string[] = [];
    let model: string | null = null;
    const dropped: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--model' && i + 1 < args.length) {
        model = args[i + 1];
        i += 1;
      } else {
        dropped.push(args[i]);
      }
    }
    if (dropped.length > 0) {
      warnings.push(
        `Orca agent launch cannot forward CLI flags (${dropped.join(' ')}); ${agentId} uses its Orca Settings → Agents configuration instead.`,
      );
    }

    const launchArgs = ['agent', 'launch', '--agent', agentId, '--worktree', `id:${worktreeId}`, '--surface', 'terminal'];
    if (model) launchArgs.push('--model', model);
    if (options.initialPrompt) launchArgs.push('--prompt', options.initialPrompt);

    const res = await this.call(launchArgs, env, { timeoutMs: LAUNCH_TIMEOUT_MS });
    const outcome = isObject(res.outcome) ? res.outcome : null;
    const handle = (outcome && str(outcome.handle)) ?? str(res.agentTerminalHandle);
    if (!handle) {
      throw new RuntimeError('invalid_response', `orca agent launch returned no agent handle for ${name}`);
    }
    if (outcome && outcome.kind !== undefined && outcome.kind !== 'terminal') {
      warnings.push(`Orca started ${name} as "${String(outcome.kind)}" instead of a terminal.`);
    }
    const prompt = isObject(res.prompt) ? res.prompt : null;
    const promptOutcome = prompt ? str(prompt.outcome) : null;
    const promptDelivered = promptOutcome === 'journaled' || promptOutcome === 'handed-to-terminal';
    if (options.initialPrompt && !promptDelivered) {
      warnings.push(`Orca did not confirm the launch prompt for ${name} (prompt.outcome=${promptOutcome ?? 'missing'}).`);
    }
    const pane = outcome?.kind === 'structured' && !isOrcaTerminalHandle(handle) && !isOrcaChatTarget(handle)
      ? `${ORCA_SESSION_PREFIX}${handle}`
      : handle;
    return { paneId: pane, promptDelivered, warnings };
  }

  private requireLaunched(paneId: string, action: string): void {
    if (isOrcaPendingSlot(paneId)) {
      throw new RuntimeError('agent_not_started', `Cannot ${action} ${paneId}: no Orca agent has been launched in this slot yet`);
    }
  }

  async sendPrompt(target: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    this.requireLaunched(target, 'send a prompt to');
    if (isOrcaChatTarget(target)) {
      await this.call(['agent', 'send', target, text], env);
      return;
    }
    const firstLine = text.split('\n').find((line) => line.trim().length > 0)?.trim() ?? 'tmpa';
    const subject = firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
    await this.call(
      ['orchestration', 'send', '--to', target, '--type', 'dispatch', '--subject', `tmpa: ${subject}`, '--body', text],
      env,
    );
  }

  private async agentRows(env: NodeJS.ProcessEnv, worktreeId?: string): Promise<JSONObject[]> {
    const args = ['agent', 'list'];
    if (worktreeId) args.push('--worktree', `id:${worktreeId}`);
    const res = await this.call(args, env);
    if (!Array.isArray(res.agents)) throw new RuntimeError('invalid_response', 'orca agent list returned no agents array');
    return res.agents.filter(isObject);
  }

  async getStatus(target: string, env: NodeJS.ProcessEnv = process.env): Promise<AgentStatus> {
    if (isOrcaPendingSlot(target)) return 'unknown';
    if (isOrcaChatTarget(target)) {
      const res = await this.call(['agent', 'show', target], env);
      const agent = isObject(res.agent) ? res.agent : res;
      return mapOrcaAgentState(agent.state);
    }
    const res = await this.call(['terminal', 'show', '--terminal', target], env);
    const term = isObject(res.terminal) ? res.terminal : null;
    if (!term) throw new RuntimeError('invalid_response', `orca terminal show returned no terminal for ${target}`);
    if (isObject(term.agentWait) && str(term.agentWait.reason)) return 'blocked';
    if (term.connected === false) return 'unknown';
    const paneKey = str(term.tabId) && str(term.leafId) ? `${term.tabId}:${term.leafId}` : null;
    const worktreeId = str(term.worktreeId) ?? undefined;
    if (!paneKey) return 'unknown';
    const rows = await this.agentRows(env, worktreeId);
    const row = rows.find((a) => a.paneKey === paneKey);
    // A terminal agent has no Orca agent row until it first reports; until then its state is unknown.
    return row ? mapOrcaAgentState(row.state) : 'unknown';
  }

  async listPanes(env: NodeJS.ProcessEnv = process.env): Promise<RuntimePane[]> {
    const [termRes, agents] = await Promise.all([
      this.call(['terminal', 'list', '--limit', '1000'], env),
      this.agentRows(env),
    ]);
    if (!Array.isArray(termRes.terminals)) {
      throw new RuntimeError('invalid_response', 'orca terminal list returned no terminals array');
    }
    const byPaneKey = new Map<string, JSONObject>();
    for (const a of agents) {
      const key = str(a.paneKey);
      if (key) byPaneKey.set(key, a);
    }
    const panes: RuntimePane[] = [];
    for (const t of termRes.terminals) {
      if (!isObject(t)) continue;
      const handle = str(t.handle);
      if (!handle) continue;
      const paneKey = str(t.tabId) && str(t.leafId) ? `${t.tabId}:${t.leafId}` : null;
      const agent = paneKey ? byPaneKey.get(paneKey) : undefined;
      panes.push({
        paneId: handle,
        name: str(t.title),
        agent: (agent && str(agent.agent)) ?? str(t.agentIdentity),
        status: t.connected === false ? 'unknown' : agent ? mapOrcaAgentState(agent.state) : 'unknown',
        cwd: str(t.worktreePath),
        currentCommand: str(t.agentIdentity),
        lastActivityAt: agent ? toEpochSec(agent.lastActivityAt ?? agent.updatedAt) : null,
      });
    }
    for (const a of agents) {
      const sessionId = str(a.orcaSessionId);
      if (a.kind !== 'chat' || !sessionId) continue;
      panes.push({
        paneId: `${ORCA_SESSION_PREFIX}${sessionId}`,
        name: str(a.title),
        agent: str(a.agent),
        status: mapOrcaAgentState(a.state),
        cwd: null,
        currentCommand: null,
        lastActivityAt: toEpochSec(a.lastActivityAt ?? a.updatedAt),
      });
    }
    return panes;
  }

  async renamePane(paneId: string, label: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    this.requireLaunched(paneId, 'rename');
    if (isOrcaChatTarget(paneId)) {
      await this.call(['chat', 'rename', '--session', paneId.slice(ORCA_SESSION_PREFIX.length), '--name', label], env);
      return;
    }
    await this.call(['terminal', 'rename', '--terminal', paneId, '--title', label], env);
  }

  async closePane(paneId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    // A pending slot never opened anything in Orca, so there is nothing to close.
    if (isOrcaPendingSlot(paneId)) return;
    if (isOrcaChatTarget(paneId)) {
      throw new RuntimeError('unsupported', `Orca CLI cannot close chat ${paneId}; close the chat tab in Orca`);
    }
    await this.call(['terminal', 'close', '--terminal', paneId], env);
  }

  async notify(title: string, body: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    // The mission-control server runs with cwd = project root, so cwd identifies the workspace.
    const ws = this.lastWorkspace ?? (await this.resolveWorkspace(process.cwd(), env));
    const text = `${title}: ${body}`.replace(/\s+/g, ' ').trim();
    const comment = text.length > 240 ? `${text.slice(0, 237)}...` : text;
    await this.call(['worktree', 'set', '--worktree', `id:${ws.worktreeId}`, '--comment', comment, '--unread'], env);
  }
}
