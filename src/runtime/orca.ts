import type { AgentKind, AgentStatus } from '../types.js';
import { RuntimeError, type RuntimeAdapter, type RuntimePane } from './adapter.js';
import { executableExists } from './agents.js';

export class OrcaAdapter implements RuntimeAdapter {
  readonly kind = 'orca' as const;

  isAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
    return (
      executableExists('orca', env) ||
      executableExists('orca-mcp', env) ||
      Boolean(env.ORCA_MCP_URL || env.ORCA_WORKSPACE_ID)
    );
  }

  inSession(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env.ORCA_WORKSPACE_ID || env.ORCA_SESSION_ID);
  }

  currentPane(env: NodeJS.ProcessEnv = process.env): string | null {
    return env.ORCA_WORKSPACE_ID ?? null;
  }

  async listPanes(): Promise<RuntimePane[]> {
    return [];
  }

  private reservedError(): RuntimeError {
    return new RuntimeError(
      'orca_adapter_reserved',
      'Orca (orca-mcp) runtime adapter slot is reserved for P0.5/P1. Use headless, herdr, tmux, or mcp for P0.',
    );
  }

  async splitPane(
    _parentPane?: string,
    _direction?: 'right' | 'down',
    _cwd?: string,
    _env?: NodeJS.ProcessEnv,
  ): Promise<string> {
    throw this.reservedError();
  }

  async startAgent(
    _name: string,
    _kind: AgentKind,
    _paneId?: string,
    _args?: readonly string[],
    _env?: NodeJS.ProcessEnv,
  ): Promise<void> {
    throw this.reservedError();
  }

  async sendPrompt(_target: string, _text: string, _env?: NodeJS.ProcessEnv): Promise<void> {
    throw this.reservedError();
  }

  async getStatus(_target?: string, _env?: NodeJS.ProcessEnv): Promise<AgentStatus> {
    return 'unknown';
  }

  async renamePane(_paneId?: string, _label?: string, _env?: NodeJS.ProcessEnv): Promise<void> {
    throw this.reservedError();
  }

  async closePane(_paneId?: string, _env?: NodeJS.ProcessEnv): Promise<void> {
    throw this.reservedError();
  }

  async notify(_title?: string, _body?: string, _env?: NodeJS.ProcessEnv): Promise<void> {
    // No-op while reserved.
  }
}
