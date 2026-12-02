import { execFile } from 'node:child_process';
import type { ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentKind, AgentStatus } from '../types.js';
import { RuntimeError, type RuntimeAdapter, type RuntimePane } from './adapter.js';
import { executableExists } from './agents.js';

type JSONObject = Record<string, unknown>;
const execute = promisify(execFile);
const VALID_STATUSES = new Set<AgentStatus>(['idle', 'working', 'blocked', 'done', 'unknown']);

function isObject(value: unknown): value is JSONObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseResponseError(value: unknown): RuntimeError | null {
  if (!isObject(value) || value.error == null) return null;
  const err = value.error;
  const code = isObject(err) && typeof err.code === 'string' ? err.code : 'command_failed';
  const message = isObject(err) && typeof err.message === 'string' ? err.message : 'herdr reported an error';
  return new RuntimeError(code, message);
}

function parseStderrError(text: string): RuntimeError | null {
  for (const line of [text, ...text.split('\n')]) {
    try {
      const parsed = parseResponseError(JSON.parse(line));
      if (parsed) return parsed;
    } catch {
      // Ignore plain stderr text lines.
    }
  }
  return null;
}

export class HerdrAdapter implements RuntimeAdapter {
  readonly kind = 'herdr' as const;

  isAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
    return executableExists('herdr', env);
  }

  inSession(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.HERDR_ENV === '1';
  }

  currentPane(env: NodeJS.ProcessEnv = process.env): string | null {
    return env.HERDR_PANE_ID || null;
  }

  private async call(args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<JSONObject> {
    let stdout = '';
    let stderr = '';
    try {
      ({ stdout, stderr } = await execute('herdr', [...args], {
        encoding: 'utf8',
        shell: false,
        env,
        timeout: 20000,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
      }));
    } catch (error) {
      const failure = error as ExecFileException & { stderr?: string };
      if (failure.code === 'ENOENT') {
        throw new RuntimeError('not_found', 'herdr executable was not found on PATH');
      }
      if (failure.killed && failure.signal === 'SIGKILL') {
        throw new RuntimeError('timeout', 'herdr timed out after 20000 ms');
      }
      const stderrErr = parseStderrError(failure.stderr?.trim() ?? '');
      if (stderrErr) throw stderrErr;
      throw new RuntimeError('command_failed', failure.stderr?.trim() || failure.message);
    }

    const stderrErr = parseStderrError(stderr);
    if (stderrErr) throw stderrErr;

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw new RuntimeError('invalid_json', 'herdr returned invalid JSON');
    }
    const respErr = parseResponseError(parsed);
    if (respErr) throw respErr;
    if (!isObject(parsed) || !isObject(parsed.result)) {
      throw new RuntimeError('invalid_response', 'herdr returned invalid result envelope');
    }
    return parsed.result;
  }

  async listPanes(env: NodeJS.ProcessEnv = process.env): Promise<RuntimePane[]> {
    const res = await this.call(['agent', 'list'], env);
    if (!Array.isArray(res.agents)) {
      throw new RuntimeError('invalid_response', 'herdr returned invalid agents list');
    }
    return res.agents.map((item) => {
      if (!isObject(item) || typeof item.pane_id !== 'string' || !item.pane_id) {
        throw new RuntimeError('invalid_response', 'herdr agent item missing pane_id');
      }
      const st = VALID_STATUSES.has(item.agent_status as AgentStatus)
        ? (item.agent_status as AgentStatus)
        : 'unknown';
      return {
        paneId: item.pane_id,
        name: typeof item.name === 'string' ? item.name : null,
        agent: typeof item.agent === 'string' ? item.agent : null,
        status: st,
      };
    });
  }

  async splitPane(
    parentPane: string,
    direction: 'right' | 'down',
    cwd: string,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<string> {
    const res = await this.call(
      ['pane', 'split', '--pane', parentPane, '--direction', direction, '--cwd', cwd, '--no-focus'],
      env,
    );
    if (!isObject(res.pane) || typeof res.pane.pane_id !== 'string' || !res.pane.pane_id) {
      throw new RuntimeError('invalid_response', 'herdr split did not return pane_id');
    }
    return res.pane.pane_id;
  }

  async startAgent(
    name: string,
    kind: AgentKind,
    paneId: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<void> {
    await this.call(['agent', 'start', name, '--kind', kind, '--pane', paneId, '--', ...args], env);
  }

  async sendPrompt(target: string, text: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.call(['agent', 'prompt', target, text], env);
  }

  async getStatus(target: string, env: NodeJS.ProcessEnv = process.env): Promise<AgentStatus> {
    const res = await this.call(['agent', 'get', target], env);
    if (!isObject(res.agent)) return 'unknown';
    return VALID_STATUSES.has(res.agent.agent_status as AgentStatus)
      ? (res.agent.agent_status as AgentStatus)
      : 'unknown';
  }

  async renamePane(paneId: string, label: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.call(['pane', 'rename', paneId, label], env);
  }

  async closePane(paneId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.call(['pane', 'close', paneId], env);
  }

  async notify(title: string, body: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    await this.call(['notification', 'show', title, '--body', body], env);
  }
}
