import type { AgentKind, AgentStatus, RuntimeKind } from '../types.js';
import { detectInstalledAgents, executableExists } from './agents.js';
import { HeadlessAdapter } from './headless.js';
import { HerdrAdapter } from './herdr.js';
import { OrcaAdapter } from './orca.js';
import { TmuxAdapter } from './tmux.js';

export interface RuntimePane {
  paneId: string;
  name: string | null;
  agent: string | null;
  status: AgentStatus;
  cwd?: string | null;
  currentCommand?: string | null;
  /** Unix timestamp (seconds) of the session's last real message/output activity reported by the runtime. */
  lastActivityAt?: number | null;
}

export class RuntimeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'RuntimeError';
  }
}

export interface StartAgentOptions {
  /** Initial brief; runtimes that can deliver it atomically with the launch (Orca `--prompt`) use it. */
  initialPrompt?: string;
}

export interface StartAgentResult {
  /** Canonical pane id when the runtime only assigns one at launch (Orca terminal handle). */
  paneId?: string;
  /** True when `initialPrompt` was accepted by the runtime together with the launch. */
  promptDelivered?: boolean;
  /** Non-fatal launch caveats the orchestrator should surface to the user. */
  warnings?: string[];
}

export interface RuntimeAdapter {
  readonly kind: 'headless' | 'herdr' | 'tmux' | 'orca';
  isAvailable(env?: NodeJS.ProcessEnv): boolean;
  inSession(env?: NodeJS.ProcessEnv): boolean;
  currentPane(env?: NodeJS.ProcessEnv): string | null;
  listPanes(env?: NodeJS.ProcessEnv): Promise<RuntimePane[]>;
  splitPane(
    parentPane: string,
    direction: 'right' | 'down',
    cwd: string,
    env?: NodeJS.ProcessEnv,
  ): Promise<string>;
  startAgent(
    name: string,
    kind: AgentKind,
    paneId: string,
    args: readonly string[],
    env?: NodeJS.ProcessEnv,
    options?: StartAgentOptions,
  ): Promise<void | StartAgentResult>;
  sendPrompt(target: string, text: string, env?: NodeJS.ProcessEnv): Promise<void>;
  getStatus(target: string, env?: NodeJS.ProcessEnv): Promise<AgentStatus>;
  renamePane(paneId: string, label: string, env?: NodeJS.ProcessEnv): Promise<void>;
  closePane(paneId: string, env?: NodeJS.ProcessEnv): Promise<void>;
  notify(title: string, body: string, env?: NodeJS.ProcessEnv): Promise<void>;
  configureBrief?(paneId: string, brief: string): void;
  setMaxConcurrentWorkers?(limit: number): void;
}

let sharedHeadlessAdapter: HeadlessAdapter | null = null;

export function getSharedHeadlessAdapter(): HeadlessAdapter {
  if (!sharedHeadlessAdapter) {
    sharedHeadlessAdapter = new HeadlessAdapter();
  }
  return sharedHeadlessAdapter;
}

export function selectRuntime(
  preferred: RuntimeKind = 'mcp',
  env: NodeJS.ProcessEnv = process.env,
): RuntimeAdapter | null {
  const herdr = new HerdrAdapter();
  const tmux = new TmuxAdapter();
  const orca = new OrcaAdapter();

  if (preferred === 'headless') {
    return getSharedHeadlessAdapter();
  }
  if (preferred === 'herdr') {
    return executableExists('herdr', env) ? herdr : null;
  }
  if (preferred === 'tmux') {
    return executableExists('tmux', env) ? tmux : null;
  }
  if (preferred === 'orca') {
    return orca.isAvailable(env) ? orca : null;
  }

  // Auto-detect when project is in MCP / auto mode: active session wins, then PATH multiplexers, then headless CLI fallback.
  if (herdr.inSession(env) && executableExists('herdr', env)) return herdr;
  if (tmux.inSession(env) && executableExists('tmux', env)) return tmux;
  if (executableExists('herdr', env)) return herdr;
  if (executableExists('tmux', env)) return tmux;
  if (detectInstalledAgents(env).some((a) => a.found)) return getSharedHeadlessAdapter();
  return null;
}
