import { execFile } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentKind, AgentStatus } from '../types.js';
import { RuntimeError, type RuntimeAdapter, type RuntimePane } from './adapter.js';
import { buildShellLaunchCommand, executableExists } from './agents.js';

const execute = promisify(execFile);

const AGENT_SHELLS = new Set(['bash', 'zsh', 'sh', 'fish', 'dash']);

export function inferTmuxPaneStatus(command: string | null, outputTail: string): AgentStatus {
  const tail = outputTail.trim();
  const lastLines = tail.split('\n').slice(-10).join('\n');

  if (
    /trust this folder|do you trust|allow this tool|approve|press enter to confirm|\[y\/n\]|\(y\/N\)/i.test(
      lastLines,
    )
  ) {
    return 'blocked';
  }
  if (/thinking|working|running|executing|generating|⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏/i.test(lastLines)) {
    return 'working';
  }
  if (command && !AGENT_SHELLS.has(command.toLowerCase())) {
    if (/(?:^|\n)\s*[>❯›$%]\s*$/.test(lastLines)) {
      return 'idle';
    }
    return 'working';
  }
  if (tail.length === 0) return 'idle';
  return 'idle';
}

export class TmuxAdapter implements RuntimeAdapter {
  readonly kind = 'tmux' as const;

  isAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
    return executableExists('tmux', env);
  }

  inSession(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env.TMUX);
  }

  currentPane(env: NodeJS.ProcessEnv = process.env): string | null {
    return env.TMUX_PANE || null;
  }

  private async run(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
    try {
      const { stdout } = await execute('tmux', [...args], {
        encoding: 'utf8',
        shell: false,
        env,
        timeout: 15000,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      const failure = error as ExecFileException & { stderr?: string };
      if (failure.code === 'ENOENT') {
        throw new RuntimeError('not_found', 'tmux executable was not found on PATH');
      }
      if (failure.killed && failure.signal === 'SIGKILL') {
        throw new RuntimeError('timeout', 'tmux timed out');
      }
      throw new RuntimeError('command_failed', failure.stderr?.trim() || failure.message);
    }
  }

  async listPanes(env: NodeJS.ProcessEnv = process.env): Promise<RuntimePane[]> {
    const out = await this.run(
      ['list-panes', '-a', '-F', '#{pane_id}\t#{pane_title}\t#{pane_current_command}\t#{pane_current_path}'],
      env,
    );
    const lines = out.split('\n').filter((line) => line.trim().length > 0);
    const panes: RuntimePane[] = [];
    for (const line of lines) {
      const [paneId, title, command, cwd] = line.split('\t');
      if (!paneId) continue;
      let tail = '';
      try {
        tail = await this.run(['capture-pane', '-p', '-t', paneId, '-S', '-25'], env);
      } catch {
        // Ignore transient capture failure.
      }
      panes.push({
        paneId,
        name: title && title !== command ? title : null,
        agent: command || null,
        status: inferTmuxPaneStatus(command || null, tail),
        cwd: cwd || null,
        currentCommand: command || null,
      });
    }
    return panes;
  }

  async splitPane(
    parentPane: string,
    direction: 'right' | 'down',
    cwd: string,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<string> {
    const args = parentPane
      ? ['split-window', '-d', '-P', '-F', '#{pane_id}', direction === 'right' ? '-h' : '-v', '-t', parentPane, '-c', cwd]
      : ['new-window', '-d', '-P', '-F', '#{pane_id}', '-c', cwd];
    const paneId = (await this.run(args, env)).trim();
    if (!paneId) {
      throw new RuntimeError('invalid_response', 'tmux did not return a pane id');
    }
    return paneId;
  }

  async startAgent(
    name: string,
    kind: AgentKind,
    paneId: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<void> {
    await this.renamePane(paneId, name, env);
    const cmd = buildShellLaunchCommand(kind, args, env);
    await this.run(['send-keys', '-t', paneId, '-l', cmd], env);
    await this.run(['send-keys', '-t', paneId, 'Enter'], env);
  }

  async sendPrompt(target: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    const paneId = await this.resolveTargetPane(target, env);
    await this.run(['send-keys', '-t', paneId, '-l', text], env);
    await this.run(['send-keys', '-t', paneId, 'Enter'], env);
  }

  private async resolveTargetPane(target: string, env: NodeJS.ProcessEnv): Promise<string> {
    if (target.startsWith('%')) return target;
    const panes = await this.listPanes(env);
    const found = panes.find((p) => p.name === target || p.paneId === target);
    if (!found) {
      throw new RuntimeError('unknown_pane', `tmux pane not found for target: ${target}`);
    }
    return found.paneId;
  }

  async getStatus(target: string, env: NodeJS.ProcessEnv = process.env): Promise<AgentStatus> {
    const paneId = await this.resolveTargetPane(target, env);
    const [cmd, tail] = await Promise.all([
      this.run(['display-message', '-p', '-t', paneId, '#{pane_current_command}'], env),
      this.run(['capture-pane', '-p', '-t', paneId, '-S', '-25'], env),
    ]);
    return inferTmuxPaneStatus(cmd.trim() || null, tail);
  }

  async renamePane(paneId: string, label: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.run(['select-pane', '-t', paneId, '-T', label], env);
  }

  async closePane(paneId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.run(['kill-pane', '-t', paneId], env);
  }

  async notify(title: string, body: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    try {
      await this.run(['display-message', '-d', '5000', `[${title}] ${body}`], env);
    } catch {
      // tmux display-message fails harmlessly when no interactive client is attached.
    }
  }
}
