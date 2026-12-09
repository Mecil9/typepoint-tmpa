import { spawn, type ChildProcess } from 'node:child_process';
import { derivePipeline } from '../core/derive.js';
import type { HubRepository } from '../db/repository.js';
import type { AgentKind, ChatMessage, OrchestratorInboxItem, TeamState } from '../types.js';
import {
  buildHeadlessInvocation,
  detectInteractiveBlock,
  estimateTokensFromText,
  resolveAgentBinaryPath,
  withStandardUserPath,
} from './agents.js';

const RESPONDER_PRIORITY: readonly AgentKind[] = [
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'agy',
  'pi',
  'opencode',
  'deepseek',
];

const MAX_OUTPUT_CHARS = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

export interface SelectedInboxResponder {
  kind: AgentKind;
  command: string;
  model: string | null;
}

export function selectInboxResponder(
  team: TeamState,
  env: NodeJS.ProcessEnv = process.env,
): SelectedInboxResponder | null {
  const orch = team.orchestrator;
  if (orch) {
    const cmd = resolveAgentBinaryPath(orch.kind, env);
    if (cmd) {
      return { kind: orch.kind, command: cmd, model: orch.model };
    }
  }
  for (const kind of RESPONDER_PRIORITY) {
    const cmd = resolveAgentBinaryPath(kind, env);
    if (cmd) {
      return { kind, command: cmd, model: null };
    }
  }
  return null;
}

export function buildInboxResponderPrompt(
  repo: HubRepository,
  inboxItem: OrchestratorInboxItem,
  root: string,
): string {
  const state = repo.getProjectState();
  const pipeline = derivePipeline(state.tasks.tasks, state.verifyQueue);
  const events = repo.readEvents(Math.max(0, state.tasks.next), 6).items;
  const recentEvents = events.length > 0 ? events : repo.readEvents(0, 6).items.slice(-6);
  const recentChat = state.chat.slice(-6);

  const activeTasks = state.tasks.tasks
    .filter((t) => t.step !== 'done')
    .slice(0, 15)
    .map((t) => `- #${t.id} [${t.step}] @${t.agent ?? 'unassigned'} (${t.priority}): ${t.title}`)
    .join('\n');

  const verifyList = state.verifyQueue
    .filter((v) => v.status === 'pending')
    .slice(0, 8)
    .map((v) => `- Verify #${v.id}${v.taskId ? ` (Task #${v.taskId})` : ''} [${v.urgency}]: ${v.title}`)
    .join('\n');

  const teamLines = [
    state.team.orchestrator
      ? `- @${state.team.orchestrator.name} (${state.team.orchestrator.role}, runtime=${state.team.orchestrator.runtime})`
      : null,
    ...state.team.agents.map(
      (a) => `- @${a.name} (${a.role}, kind=${a.kind}, runtime=${a.runtime}, review=${a.review ? 'yes' : 'no'})`,
    ),
  ]
    .filter(Boolean)
    .join('\n');

  const eventLines = recentEvents
    .map((e) => `- #${e.n} [${e.kind}] @${e.who}${e.task ? ` #${e.task}` : ''}: ${e.text}`)
    .join('\n');

  const chatLines = recentChat
    .map((c) => `- @${c.who}${c.to ? ` -> @${c.to}` : ''}: ${c.text}`)
    .join('\n');

  const isZh = state.project.lang === 'zh';

  if (isZh) {
    return [
      `你是 TypePoint Multi-Agents（tmpa）项目的网页中控实时响应代理（代表 @${inboxItem.targetController} 回复用户）。`,
      `项目名称：${state.project.name} | 根目录：${root} | 目标：${state.plan.goal ?? '未设定'}`,
      `流水线汇总：total=${pipeline.total}, queued=${pipeline.queued}, working=${pipeline.working}, dispatched=${pipeline.dispatched}, inReview=${pipeline.inReview}, verify=${pipeline.verify}, blocked=${pipeline.blocked}, done=${pipeline.done}, pendingYou=${pipeline.you}`,
      teamLines ? `团队成员：\n${teamLines}` : '团队成员：暂无',
      activeTasks ? `未完成任务：\n${activeTasks}` : '未完成任务：无',
      verifyList ? `待人工确认队列：\n${verifyList}` : '',
      eventLines ? `最近事件：\n${eventLines}` : '',
      chatLines ? `最近对话：\n${chatLines}` : '',
      `【用户刚在 Web 中控发送的消息】（Inbox #${inboxItem.id}, source=${inboxItem.source}${inboxItem.contextRef ? `, ref=${inboxItem.contextRef}` : ''}）：`,
      inboxItem.text,
      '要求：结合项目上下文与工作区文件，用简洁准确的中文直接回答并给出可执行结论；如已调用 `tmpa` 工具落盘动作也请如实说明；只输出给用户看的正文回复，不要输出多余调试过程。',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  return [
    `You are the Web Console auto-responder for TypePoint Multi-Agents (replying on behalf of @${inboxItem.targetController}).`,
    `Project: ${state.project.name} | Root: ${root} | Goal: ${state.plan.goal ?? 'unset'}`,
    `Pipeline: total=${pipeline.total}, queued=${pipeline.queued}, working=${pipeline.working}, dispatched=${pipeline.dispatched}, inReview=${pipeline.inReview}, verify=${pipeline.verify}, blocked=${pipeline.blocked}, done=${pipeline.done}, pendingYou=${pipeline.you}`,
    teamLines ? `Team:\n${teamLines}` : 'Team: none',
    activeTasks ? `Open Tasks:\n${activeTasks}` : 'Open Tasks: none',
    verifyList ? `Pending Verify Queue:\n${verifyList}` : '',
    eventLines ? `Recent Events:\n${eventLines}` : '',
    chatLines ? `Recent Chat:\n${chatLines}` : '',
    `[New User Message from Web Console] (Inbox #${inboxItem.id}, source=${inboxItem.source}${inboxItem.contextRef ? `, ref=${inboxItem.contextRef}` : ''}):`,
    inboxItem.text,
    'Instructions: Answer concisely in English using the live project context and files if needed; if you run `tmpa` actions, summarize them accurately; print ONLY the final user-facing response.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function appendBounded(current: string, chunk: string): string {
  if (current.length >= MAX_OUTPUT_CHARS) return current;
  return (current + chunk).slice(0, MAX_OUTPUT_CHARS);
}

export interface LaunchInboxResponderOptions {
  root: string;
  repo: HubRepository;
  inboxItem: OrchestratorInboxItem;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  activeChildren?: Set<ChildProcess>;
  onClaimed?: (item: OrchestratorInboxItem) => void;
  onReplied?: (res: { item: OrchestratorInboxItem; chatMessage?: ChatMessage }) => void;
}

export interface LaunchInboxResponderResult {
  started: boolean;
  reason?: 'no_cli' | 'already_claimed';
  kind?: AgentKind;
}

export function launchHeadlessInboxResponder(
  options: LaunchInboxResponderOptions,
): LaunchInboxResponderResult {
  const { root, repo, inboxItem, env, activeChildren, onClaimed, onReplied } = options;
  const team = repo.getTeam();
  const project = repo.getProject();
  const selected = selectInboxResponder(team, env);
  if (!selected) {
    return { started: false, reason: 'no_cli' };
  }

  const targetController = inboxItem.targetController === 'deputy' ? 'deputy' : 'lead';
  const claimed = repo.claimOrchestratorInboxItem(inboxItem.id, targetController);
  if (!claimed) {
    return { started: false, reason: 'already_claimed' };
  }
  onClaimed?.(claimed);

  const prompt = buildInboxResponderPrompt(repo, claimed, root);
  const invocation = buildHeadlessInvocation(
    {
      name: targetController,
      role: 'Orchestrator Auto-Responder',
      kind: selected.kind,
      model: selected.model,
      permission: 'default',
      review: false,
    },
    prompt,
    { env, sessionId: `inbox-${inboxItem.id}` },
  );

  const childEnv: NodeJS.ProcessEnv = {
    ...withStandardUserPath(env),
    ...invocation.envPatch,
  };

  let stdout = '';
  let stderr = '';
  let interactiveBlockReason: string | null = null;
  let timedOut = false;
  let settled = false;
  let timer: NodeJS.Timeout | null = null;

  let child: ChildProcess;
  try {
    child = spawn(invocation.command, invocation.args, {
      cwd: root,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
  } catch (error) {
    const errReply =
      project.lang === 'zh'
        ? `[自动响应失败] 无法启动 ${selected.kind} CLI：${(error as Error).message}`
        : `[Auto-reply failed] Could not spawn ${selected.kind} CLI: ${(error as Error).message}`;
    try {
      if (repo.getInboxItem(inboxItem.id)?.status === 'processing') {
        const res = repo.replyOrchestratorInbox({
          id: inboxItem.id,
          replyText: errReply,
          repliedBy: targetController,
          postToChat: true,
        });
        onReplied?.(res);
      }
    } catch {
      // Ignore repository failures if server is shutting down.
    }
    return { started: true, kind: selected.kind };
  }

  activeChildren?.add(child);

  const finish = (code: number | null, spawnErr?: Error) => {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    activeChildren?.delete(child);

    let replyText: string;
    const trimmedOut = stdout.trim();
    const trimmedErr = stderr.trim();
    if (spawnErr) {
      replyText =
        project.lang === 'zh'
          ? `[自动响应失败] ${selected.kind} CLI 启动异常：${spawnErr.message}`
          : `[Auto-reply failed] ${selected.kind} CLI error: ${spawnErr.message}`;
    } else if (timedOut) {
      replyText =
        project.lang === 'zh'
          ? `[自动响应超时] ${selected.kind} CLI 在 ${Math.round((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s 内未完成响应。${trimmedOut ? `\n\n已输出片段：\n${trimmedOut.slice(-800)}` : ''}`
          : `[Auto-reply timed out] ${selected.kind} CLI exceeded ${Math.round((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s.${trimmedOut ? `\n\nPartial output:\n${trimmedOut.slice(-800)}` : ''}`;
    } else if (interactiveBlockReason) {
      replyText =
        project.lang === 'zh'
          ? `[需要人工确认] ${selected.kind} CLI 触发交互拦截（${interactiveBlockReason}），请在终端完成授权或切回宿主总控。`
          : `[Action needed] ${selected.kind} CLI requires interactive confirmation (${interactiveBlockReason}).`;
    } else if (code === 0 && trimmedOut) {
      replyText = trimmedOut;
    } else if (code === 0) {
      replyText =
        project.lang === 'zh'
          ? `[${selected.kind} 已处理但未输出正文]`
          : `[${selected.kind} completed with empty output]`;
    } else {
      const detail = trimmedErr || trimmedOut;
      replyText =
        project.lang === 'zh'
          ? `[自动响应异常] ${selected.kind} CLI 退出码 ${String(code)}${detail ? `：${detail.slice(-600)}` : ''}`
          : `[Auto-reply failed] ${selected.kind} CLI exited with code ${String(code)}${detail ? `: ${detail.slice(-600)}` : ''}`;
    }

    try {
      const current = repo.getInboxItem(inboxItem.id);
      if (current?.status === 'processing') {
        const res = repo.replyOrchestratorInbox({
          id: inboxItem.id,
          replyText,
          repliedBy: targetController,
          postToChat: true,
        });
        const deltaTokens = estimateTokensFromText(prompt) + estimateTokensFromText(replyText);
        if (deltaTokens > 0) {
          const currentTeam = repo.getTeam();
          const orchMember = currentTeam.orchestrator;
          if (orchMember) {
            repo.updateTeamMemberRuntimeMeta(orchMember.name, {
              estimatedTokens: (orchMember.estimatedTokens ?? 0) + deltaTokens,
            });
          }
        }
        onReplied?.(res);
      }
    } catch {
      // Ignore repository failures if DB closed during server teardown.
    }
  };

  const timeoutMs = Math.max(1000, Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore kill errors
    }
    finish(null);
  }, timeoutMs);
  timer.unref();

  const onChunk = (target: 'stdout' | 'stderr') => (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    if (target === 'stdout') {
      stdout = appendBounded(stdout, text);
    } else {
      stderr = appendBounded(stderr, text);
    }
    if (!interactiveBlockReason) {
      const reason = detectInteractiveBlock(text);
      if (reason) {
        interactiveBlockReason = reason;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  };

  child.stdout?.on('data', onChunk('stdout'));
  child.stderr?.on('data', onChunk('stderr'));
  child.on('error', (err) => finish(null, err));
  child.on('close', (code) => finish(code));

  return { started: true, kind: selected.kind };
}
