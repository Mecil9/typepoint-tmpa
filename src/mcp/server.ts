import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deriveLiveTokenUsage, derivePaneHealth, derivePipeline } from '../core/derive.js';
import { runDoctor } from '../core/doctor.js';
import { findProjectRoot } from '../core/paths.js';
import { compilePlanToTasks, inspectWorkflowGates } from '../core/plan-compiler.js';
import { HubRepository } from '../db/repository.js';
import {
  PLAN_DOC_FILENAME,
  seedInitialArtifacts,
  syncPlanToRepoDocs,
  syncRepoDocsToHub,
  type KickoffSeedInput,
} from '../io/sync.js';
import { dispatchNotification } from '../notify/sink.js';
import { selectRuntime } from '../runtime/adapter.js';
import {
  applyTeamProposal,
  promptMemberForDispatch,
  provisionTaskWorktreeForDispatch,
  resolveMemberRuntimeAdapter,
  verifyAndMergeTask,
} from '../runtime/orchestrator.js';
import type {
  AgentKind,
  EventKind,
  GrillQuestionCard,
  ImportBundleV1,
  IssueRecord,
  KbDocRecord,
  Language,
  MailboxKind,
  MailboxStatus,
  PlanItemKind,
  Priority,
  RuntimeKind,
  TeamState,
  VerifyMode,
} from '../types.js';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'tmpa_doctor',
    description: 'Inspect Node.js, Git/HEAD readiness, installed model CLIs, and terminal multiplexers before starting.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Workspace directory to inspect (defaults to cwd)' },
        fixEmptyGit: { type: 'boolean', description: 'Create an empty initial baseline commit only after explicit user consent' },
      },
    },
  },
  {
    name: 'tmpa_init',
    description: 'Initialize a TypePoint Multi-Agents (.tmpa/hub.db) workspace with zero manual configuration.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string', description: 'Project root directory (defaults to cwd)' },
        name: { type: 'string' },
        lang: { type: 'string', enum: ['en', 'zh'] },
        verifyMode: { type: 'string', enum: ['human', 'none'] },
        runtime: { type: 'string', enum: ['headless', 'mcp', 'herdr', 'tmux', 'orca'] },
        maxConcurrentWorkers: { type: 'number' },
        goal: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_status',
    description: 'Read live project status, pipeline counts, pane health, pending human verify queue, and recent events.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        afterEvent: { type: 'number' },
      },
    },
  },
  {
    name: 'tmpa_plan_set',
    description: 'Set or replace the project goal, milestones, and prioritized feature/task plan items (auto-syncs to docs/PROJECT-PLAN.md by default).',
    inputSchema: {
      type: 'object',
      required: ['goal', 'milestones', 'items'],
      properties: {
        root: { type: 'string' },
        goal: { type: 'string' },
        milestones: { type: 'array', items: { type: 'object' } },
        items: { type: 'array', items: { type: 'object' } },
        syncDocs: { type: 'boolean', description: 'Sync updated plan into docs/PROJECT-PLAN.md (default true)' },
        docsDir: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_plan_compile',
    description: 'Compile confirmed PlanItems and Milestones into ordered Design -> Dev(+Review) -> Milestone Integration Test Tasks with DAG dependsOn links.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        ownerMap: { type: 'object', description: 'Map of planItemId -> assigned agent name' },
        includeDesign: { type: 'boolean', description: 'Generate Design tasks before Dev tasks (default true)' },
        includeMilestoneTest: { type: 'boolean', description: 'Generate Milestone Integration & QA Test gate task (default true)' },
        milestoneId: { type: 'string', description: 'Optional single milestone id to compile' },
        dryRun: { type: 'boolean', description: 'Preview generated Task DAG without writing DB/docs' },
        syncDocs: { type: 'boolean', description: 'Sync linked <!-- task:#N --> back to docs/PROJECT-PLAN.md (default true)' },
      },
    },
  },
  {
    name: 'tmpa_sync',
    description: 'Bidirectionally sync docs/PROJECT-PLAN.md with .tmpa/hub.db or seed initial kickoff artifacts (plan + optional ARCHITECTURE.md).',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        direction: { type: 'string', enum: ['both', 'to_docs', 'from_docs'] },
        docsDir: { type: 'string' },
        seed: { type: 'object', description: 'Optional kickoff seed payload { goal, milestones, items, architectureMd?, overwriteArchitecture? }' },
      },
    },
  },
  {
    name: 'tmpa_import',
    description: 'Import an existing codebase plan/tasks/events using ImportBundle v1 (supports dryRun preview and idempotency).',
    inputSchema: {
      type: 'object',
      required: ['bundle'],
      properties: {
        root: { type: 'string' },
        bundle: { type: 'object' },
        dryRun: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tmpa_team_apply',
    description: 'Preview or apply a team proposal, automatically spawning herdr/tmux worker panes or attaching MCP workers.',
    inputSchema: {
      type: 'object',
      required: ['proposal'],
      properties: {
        root: { type: 'string' },
        proposal: { type: 'object' },
        dryRun: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tmpa_task_add',
    description: 'Create a new queued task optionally linked to a plan item and milestone.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        root: { type: 'string' },
        title: { type: 'string' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
        milestoneId: { type: 'string' },
        planItemId: { type: 'string' },
        acceptanceCriteria: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'number' } },
      },
    },
  },
  {
    name: 'tmpa_dispatch',
    description: 'Dispatch a queued task to a free team member and optionally deliver the prompt into their terminal pane.',
    inputSchema: {
      type: 'object',
      required: ['taskId', 'to', 'message'],
      properties: {
        root: { type: 'string' },
        taskId: { type: 'number' },
        to: { type: 'string' },
        message: { type: 'string' },
        who: { type: 'string' },
        promptPane: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tmpa_event',
    description: 'Record a deterministic workflow transition or progress note (start, progress, deliver, review, accept, blocked, unblock, note).',
    inputSchema: {
      type: 'object',
      required: ['kind', 'who', 'text'],
      properties: {
        root: { type: 'string' },
        kind: { type: 'string' },
        who: { type: 'string' },
        to: { type: 'string' },
        text: { type: 'string' },
        task: { type: 'number' },
        file: { type: 'string' },
        inputTokens: { type: 'number' },
        outputTokens: { type: 'number' },
        cacheReadTokens: { type: 'number' },
        cacheWriteTokens: { type: 'number' },
      },
    },
  },
  {
    name: 'tmpa_ask_human',
    description: 'Push a high-priority decision or approval card to the Human Focus Queue and trigger configured notification sinks (including TypePoint hardware).',
    inputSchema: {
      type: 'object',
      required: ['title', 'summary'],
      properties: {
        root: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        taskId: { type: 'number' },
        sourceAgent: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        urgency: { type: 'string', enum: ['normal', 'high'] },
      },
    },
  },
  {
    name: 'tmpa_verify_submit',
    description: 'Submit a human verification decision (pass, reject, skip) on a pending verify queue item.',
    inputSchema: {
      type: 'object',
      required: ['id', 'decision'],
      properties: {
        root: { type: 'string' },
        id: { type: 'number' },
        decision: { type: 'string', enum: ['pass', 'reject', 'skip'] },
        note: { type: 'string' },
        by: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_chat',
    description: 'List or send messages in the mission control command chat.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        root: { type: 'string' },
        action: { type: 'string', enum: ['list', 'send'] },
        who: { type: 'string' },
        to: { type: 'string' },
        text: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'tmpa_mailbox',
    description: 'Post, list, or resolve structured inter-agent mailbox messages (worker_done, escalation, question).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        root: { type: 'string' },
        action: { type: 'string', enum: ['post', 'list', 'resolve'] },
        kind: { type: 'string', enum: ['worker_done', 'escalation', 'question'] },
        fromAgent: { type: 'string' },
        toAgent: { type: 'string' },
        taskId: { type: 'number' },
        summary: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', enum: ['pending', 'handled', 'dismissed'] },
        id: { type: 'number' },
        resolveStatus: { type: 'string', enum: ['handled', 'dismissed'] },
        handledBy: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_inbox_pull',
    description: 'Pull pending user instructions, KB questions, verify rejections, or grill answers from Web HUD orchestrator inbox.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        limit: { type: 'number' },
        claim: { type: 'boolean', description: 'Mark pulled pending items as processing atomically' },
        claimBy: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_inbox_reply',
    description: 'Reply to an orchestrator inbox item, streaming response (and optional follow-up grillCard) back into Web HUD chat.',
    inputSchema: {
      type: 'object',
      required: ['id', 'replyText'],
      properties: {
        root: { type: 'string' },
        id: { type: 'number' },
        replyText: { type: 'string' },
        repliedBy: { type: 'string' },
        postToChat: { type: 'boolean' },
        grillCard: {
          type: 'object',
          description: 'Optional interactive grill-me card { mode, question, options, recommended }',
        },
      },
    },
  },
  {
    name: 'tmpa_issue_upsert',
    description:
      'Record or update a discovered bug/issue (auto-generates ISS-NNN when id omitted). If closed with rootCause + resolution + effect, auto-promotes to knowledge base.',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        root: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        severity: { type: 'string', enum: ['blocker', 'high', 'medium', 'low'] },
        status: { type: 'string', enum: ['new', 'locating', 'fixing', 'verify', 'watching', 'todo', 'closed'] },
        group: { type: 'string' },
        owner: { type: 'string' },
        milestone: { type: 'string' },
        foundAt: { type: 'string' },
        rootCause: { type: 'string' },
        resolution: { type: 'string' },
        effect: { type: 'string' },
        taskId: { type: 'number' },
        refs: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        closed: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tmpa_issue_resolve',
    description:
      'Close a fixed bug/issue with mandatory rootCause, resolution, and verification effect, automatically generating docs/kb/<ISS-ID>.md and adding a knowledge base record.',
    inputSchema: {
      type: 'object',
      required: ['id', 'rootCause', 'resolution', 'effect'],
      properties: {
        root: { type: 'string' },
        id: { type: 'string' },
        rootCause: { type: 'string' },
        resolution: { type: 'string' },
        effect: { type: 'string' },
        owner: { type: 'string' },
        refs: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        promoteToKb: { type: 'boolean' },
        writeKbFile: { type: 'boolean' },
      },
    },
  },
  {
    name: 'tmpa_issue_list',
    description: 'List recorded issues/bugs (filterable by closed status, severity, or group).',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        closed: { type: 'boolean' },
        severity: { type: 'string', enum: ['blocker', 'high', 'medium', 'low'] },
        group: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_kb_upsert',
    description: 'Create or update a knowledge base document entry (spec, analysis, delivery, review, rule, evidence, doc).',
    inputSchema: {
      type: 'object',
      required: ['id', 'title', 'path', 'summary'],
      properties: {
        root: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        kind: { type: 'string', enum: ['spec', 'analysis', 'delivery', 'review', 'rule', 'evidence', 'doc'] },
        path: { type: 'string' },
        summary: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        refs: { type: 'array', items: { type: 'string' } },
        citedCount: { type: 'number' },
      },
    },
  },
  {
    name: 'tmpa_kb_list',
    description: 'Search and list knowledge base entries (postmortems, specs, rules, and learnings) by kind or keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        kind: { type: 'string', enum: ['spec', 'analysis', 'delivery', 'review', 'rule', 'evidence', 'doc'] },
        query: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_prototype_register',
    description: 'Register or update an HTML prototype / confirmation draft for in-hub human review.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        id: { type: 'string' },
        title: { type: 'string' },
        author: { type: 'string' },
        filePath: { type: 'string' },
        summary: { type: 'string' },
        deliveredAt: { type: 'number' },
        resetReview: { type: 'boolean' },
      },
      required: ['title', 'filePath'],
    },
  },
  {
    name: 'tmpa_prototype_list',
    description: 'List registered prototype confirmation drafts and their user review statuses/comments.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'approved', 'changes_requested'] },
      },
    },
  },
  {
    name: 'tmpa_prototype_get',
    description: 'Read a single prototype confirmation review (status, overall note, and every question/block answer) by id or filename.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        idOrFile: { type: 'string' },
      },
      required: ['idOrFile'],
    },
  },
  {
    name: 'tmpa_prototype_pull',
    description: 'Pull reviewed prototype drafts (approved or changes_requested) that have not yet been acknowledged or forwarded by the orchestrator.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
      },
    },
  },
  {
    name: 'tmpa_prototype_ack',
    description: 'Mark a reviewed prototype draft as acknowledged by the orchestrator or forwarded to a specific panel/member so the Hub UI shows who received the feedback.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        idOrFile: { type: 'string' },
        forwardedTo: { type: 'string' },
        note: { type: 'string' },
        by: { type: 'string' },
      },
      required: ['idOrFile'],
    },
  },
];

function resolveRepoRoot(args: Record<string, unknown>, defaultCwd: string): string {
  if (typeof args.root === 'string' && args.root.trim()) {
    return resolve(args.root);
  }
  return findProjectRoot(defaultCwd) ?? resolve(defaultCwd);
}

export class TmpaMcpHandler {
  private readonly defaultCwd: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    this.defaultCwd = options.cwd ?? process.cwd();
    this.env = options.env ?? process.env;
  }

  async handleRequest(req: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    if (req.id === undefined || req.id === null) {
      // Notifications do not get a response.
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'typepoint-tmpa', version: '0.1.6' },
            },
          };
        case 'ping':
          return { jsonrpc: '2.0', id: req.id, result: {} };
        case 'tools/list':
          return { jsonrpc: '2.0', id: req.id, result: { tools: MCP_TOOLS } };
        case 'tools/call': {
          const params = req.params ?? {};
          const name = String(params.name ?? '');
          const args = (params.arguments && typeof params.arguments === 'object'
            ? params.arguments
            : {}) as Record<string, unknown>;
          const payload = await this.callTool(name, args);
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
            },
          };
        }
        default:
          return {
            jsonrpc: '2.0',
            id: req.id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          isError: true,
          content: [{ type: 'text', text: (error as Error).message }],
        },
      };
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (name === 'tmpa_doctor') {
      const targetDir = typeof args.root === 'string' ? resolve(args.root) : this.defaultCwd;
      return runDoctor({
        cwd: targetDir,
        env: this.env,
        fixEmptyGit: Boolean(args.fixEmptyGit),
      });
    }

    const root = resolveRepoRoot(args, this.defaultCwd);

    if (name === 'tmpa_init') {
      const repo = HubRepository.init(typeof args.root === 'string' ? resolve(args.root) : this.defaultCwd, {
        name: typeof args.name === 'string' ? args.name : undefined,
        lang: args.lang as Language | undefined,
        verifyMode: args.verifyMode as VerifyMode | undefined,
        runtime: args.runtime as RuntimeKind | undefined,
        maxConcurrentWorkers: typeof args.maxConcurrentWorkers === 'number' ? args.maxConcurrentWorkers : undefined,
        goal: typeof args.goal === 'string' ? args.goal : undefined,
      });
      try {
        return { ok: true, project: repo.getProject(), dbFile: repo.dbFile };
      } finally {
        repo.close();
      }
    }

    const repo = HubRepository.open(root);
    try {
      switch (name) {
        case 'tmpa_status': {
          const state = repo.getProjectState();
          const after = typeof args.afterEvent === 'number' ? args.afterEvent : 0;
          const events = repo.readEvents(after, 100);
          const nowSec = Date.now() / 1000;
          return {
            project: state.project,
            pipeline: derivePipeline(state.tasks.tasks, state.verifyQueue),
            paneHealth: derivePaneHealth(state.team, state.tasks.tasks, events.items, state.panes, nowSec),
            pendingVerify: state.verifyQueue.filter((v) => v.status === 'pending'),
            tasks: state.tasks.tasks,
            recentEvents: events.items,
            tokenUsage: deriveLiveTokenUsage(state.tokenUsage, state.team, events.items, state.chat),
            workflowGates: inspectWorkflowGates(root, state),
          };
        }
        case 'tmpa_plan_set': {
          const milestones = Array.isArray(args.milestones)
            ? (args.milestones as Array<{ id: string; title: string; due?: string | null }>)
            : [];
          const items = Array.isArray(args.items)
            ? (args.items as Array<{
                id: string;
                externalId?: string | null;
                kind?: PlanItemKind;
                title: string;
                priority?: Priority;
                milestone?: string | null;
                source?: string | null;
                acceptanceCriteria?: string | null;
                dependsOn?: string[];
                status?: 'open' | 'in_progress' | 'done';
              }>)
            : [];
          const saved = repo.setPlan({
            goal: String(args.goal ?? ''),
            milestones,
            items,
          });
          if (args.syncDocs !== false) {
            const docsDir = typeof args.docsDir === 'string' && args.docsDir.trim()
              ? resolve(root, args.docsDir)
              : join(root, 'docs');
            syncPlanToRepoDocs(repo, docsDir);
          }
          return saved;
        }
        case 'tmpa_plan_compile': {
          const rawMap = args.ownerMap;
          const ownerMap: Record<string, string> = {};
          if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
            for (const [k, v] of Object.entries(rawMap as Record<string, unknown>)) {
              if (typeof v === 'string' && v.trim()) {
                ownerMap[k] = v.trim();
              }
            }
          }
          return compilePlanToTasks(repo, {
            ownerMap,
            includeDesign: typeof args.includeDesign === 'boolean' ? args.includeDesign : true,
            includeMilestoneTest: typeof args.includeMilestoneTest === 'boolean' ? args.includeMilestoneTest : true,
            milestoneId: typeof args.milestoneId === 'string' ? args.milestoneId : undefined,
            dryRun: Boolean(args.dryRun),
            syncDocs: typeof args.syncDocs === 'boolean' ? args.syncDocs : true,
          });
        }
        case 'tmpa_sync': {
          const docsDir = typeof args.docsDir === 'string' && args.docsDir.trim()
            ? resolve(root, args.docsDir)
            : join(root, 'docs');
          if (args.seed && typeof args.seed === 'object' && !Array.isArray(args.seed)) {
            const seeded = seedInitialArtifacts(repo, docsDir, args.seed as KickoffSeedInput);
            return { mode: 'seed', ...seeded };
          }
          const direction = args.direction === 'to_docs' || args.direction === 'from_docs' ? args.direction : 'both';
          if (direction === 'to_docs') {
            return { direction, toDocs: syncPlanToRepoDocs(repo, docsDir) };
          }
          if (direction === 'from_docs') {
            return { direction, fromDocs: syncRepoDocsToHub(repo, docsDir) };
          }
          const fromDocs = syncRepoDocsToHub(repo, docsDir);
          const toDocs = syncPlanToRepoDocs(repo, docsDir);
          return { direction, fromDocs, toDocs };
        }
        case 'tmpa_import': {
          const bundle = args.bundle as ImportBundleV1;
          return repo.importBundle(bundle, { dryRun: Boolean(args.dryRun) });
        }
        case 'tmpa_team_apply': {
          const proposal = args.proposal as TeamState;
          return await applyTeamProposal(repo, proposal, {
            env: this.env,
            dryRun: Boolean(args.dryRun),
            cwd: root,
          });
        }
        case 'tmpa_task_add': {
          return repo.addTask(String(args.title ?? ''), {
            priority: args.priority as Priority | undefined,
            milestoneId: typeof args.milestoneId === 'string' ? args.milestoneId : null,
            planItemId: typeof args.planItemId === 'string' ? args.planItemId : null,
            acceptanceCriteria: typeof args.acceptanceCriteria === 'string' ? args.acceptanceCriteria : null,
            dependsOn: Array.isArray(args.dependsOn) ? args.dependsOn.map(Number) : undefined,
          });
        }
        case 'tmpa_dispatch': {
          const team = repo.getTeam();
          const orchestrator = team.orchestrator?.name ?? 'lead';
          const who = typeof args.who === 'string' ? args.who : orchestrator;
          const to = String(args.to ?? '');
          const taskId = Number(args.taskId);
          const message = String(args.message ?? '');
          const res = repo.recordEvent({
            who,
            kind: 'dispatch',
            to,
            task: taskId,
            text: message,
          });
          const adapter = resolveMemberRuntimeAdapter(repo, to, this.env);
          const worktree = provisionTaskWorktreeForDispatch(repo, taskId, to, {
            adapter,
            env: this.env,
          });
          let panePrompted = false;
          let panePromptError: string | undefined;
          if (args.promptPane !== false) {
            // Keep dispatch recorded even if pane prompt fails.
            const wake = await promptMemberForDispatch(repo, { taskId, to, message, worktree, adapter, env: this.env });
            panePrompted = wake.prompted;
            panePromptError = wake.error;
          }
          const gateReport = inspectWorkflowGates(repo.root, repo.getProjectState());
          const workflowGateWarnings = gateReport.readyForExecution
            ? []
            : gateReport.gates.filter((g) => !g.done).map((g) => `${g.key}: ${g.detail}`);
          return {
            ...res,
            worktree,
            panePrompted,
            ...(panePromptError ? { panePromptError } : {}),
            ...(workflowGateWarnings.length > 0 ? { workflowGateWarnings } : {}),
          };
        }
        case 'tmpa_event': {
          const eventKind = args.kind as EventKind;
          const who = String(args.who ?? 'user');
          const res = repo.recordEvent({
            kind: eventKind,
            who,
            ...(typeof args.to === 'string' ? { to: args.to } : {}),
            text: String(args.text ?? ''),
            task: typeof args.task === 'number' ? args.task : null,
            file: typeof args.file === 'string' ? args.file : null,
          });
          const numOrZero = (v: unknown): number =>
            typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
          const inTok = numOrZero(args.inputTokens);
          const outTok = numOrZero(args.outputTokens);
          const cacheReadTok = numOrZero(args.cacheReadTokens);
          const cacheWriteTok = numOrZero(args.cacheWriteTokens);
          if (inTok + outTok + cacheReadTok + cacheWriteTok > 0) {
            repo.recordTokenDelta({
              agent: who,
              input: inTok,
              output: outTok,
              cacheRead: cacheReadTok,
              cacheWrite: cacheWriteTok,
              sessions: 1,
            });
          }
          if (eventKind === 'done' && existsSync(join(repo.root, 'docs', PLAN_DOC_FILENAME))) {
            try {
              syncPlanToRepoDocs(repo);
            } catch {
              // Best-effort plan markdown sync.
            }
          }
          if (res.verifyItem) {
            const project = repo.getProject();
            const adapter = selectRuntime(project.runtime, this.env);
            await dispatchNotification(
              {
                source: 'typepoint-tmpa',
                kind: 'verify',
                project: project.name,
                taskId: res.verifyItem.taskId,
                verifyId: res.verifyItem.id,
                title: res.verifyItem.title,
                summary: res.verifyItem.summary,
                urgency: res.verifyItem.urgency,
                replyEndpoint: null,
                ts: res.verifyItem.createdAt,
              },
              project.notifications,
              { adapter, env: this.env },
            );
          }
          if (eventKind === 'dispatch') {
            const gateReport = inspectWorkflowGates(repo.root, repo.getProjectState());
            const workflowGateWarnings = gateReport.readyForExecution
              ? []
              : gateReport.gates.filter((g) => !g.done).map((g) => `${g.key}: ${g.detail}`);
            return workflowGateWarnings.length > 0 ? { ...res, workflowGateWarnings } : res;
          }
          return res;
        }
        case 'tmpa_ask_human': {
          const res = repo.askHuman({
            title: String(args.title ?? ''),
            summary: String(args.summary ?? ''),
            taskId: typeof args.taskId === 'number' ? args.taskId : null,
            sourceAgent: typeof args.sourceAgent === 'string' ? args.sourceAgent : null,
            options: Array.isArray(args.options) ? args.options.map(String) : undefined,
            urgency: args.urgency === 'normal' ? 'normal' : 'high',
          });
          const project = repo.getProject();
          const adapter = selectRuntime(project.runtime, this.env);
          await dispatchNotification(
            {
              source: 'typepoint-tmpa',
              kind: 'decision',
              project: project.name,
              taskId: res.item.taskId,
              verifyId: res.item.id,
              title: res.item.title,
              summary: res.item.summary,
              urgency: res.item.urgency,
              replyEndpoint: null,
              ts: res.item.createdAt,
            },
            project.notifications,
            { adapter, env: this.env },
          );
          return res;
        }
        case 'tmpa_verify_submit': {
          return verifyAndMergeTask(
            repo,
            {
              id: Number(args.id),
              decision: args.decision as 'pass' | 'reject' | 'skip',
              note: typeof args.note === 'string' ? args.note : undefined,
              by: typeof args.by === 'string' ? args.by : 'user',
            },
            { env: this.env },
          );
        }
        case 'tmpa_chat': {
          if (args.action === 'send') {
            return repo.appendChat({
              who: typeof args.who === 'string' ? args.who : 'user',
              to: typeof args.to === 'string' ? args.to : null,
              text: String(args.text ?? ''),
            });
          }
          return { messages: repo.listChat(typeof args.limit === 'number' ? args.limit : 50) };
        }
        case 'tmpa_mailbox': {
          const action = String(args.action ?? 'list');
          if (action === 'post') {
            return repo.postMailbox({
              kind: String(args.kind ?? 'question') as MailboxKind,
              fromAgent: String(args.fromAgent ?? ''),
              toAgent: typeof args.toAgent === 'string' ? args.toAgent : null,
              taskId: typeof args.taskId === 'number' ? args.taskId : null,
              summary: String(args.summary ?? ''),
              options: Array.isArray(args.options) ? args.options.map(String) : undefined,
            });
          }
          if (action === 'resolve') {
            const id = Number(args.id);
            const st = args.resolveStatus === 'dismissed' ? 'dismissed' : 'handled';
            return repo.resolveMailbox(id, st, typeof args.handledBy === 'string' ? args.handledBy : 'deputy');
          }
          const filter =
            args.status === 'pending' || args.status === 'handled' || args.status === 'dismissed'
              ? (args.status as MailboxStatus)
              : undefined;
          return { messages: repo.listMailbox(filter) };
        }
        case 'tmpa_inbox_pull': {
          return {
            items: repo.pullOrchestratorInbox({
              limit: typeof args.limit === 'number' ? args.limit : undefined,
              claim: Boolean(args.claim),
              claimBy: typeof args.claimBy === 'string' ? args.claimBy : undefined,
            }),
          };
        }
        case 'tmpa_inbox_reply': {
          const grillCard =
            args.grillCard && typeof args.grillCard === 'object' && !Array.isArray(args.grillCard)
              ? (args.grillCard as GrillQuestionCard)
              : undefined;
          return repo.replyOrchestratorInbox({
            id: Number(args.id),
            replyText: String(args.replyText ?? ''),
            repliedBy: typeof args.repliedBy === 'string' ? args.repliedBy : undefined,
            grillCard,
            postToChat: args.postToChat !== false,
          });
        }
        case 'tmpa_issue_upsert': {
          const wantsClose = Boolean(args.closed) || args.status === 'closed';
          const issue = repo.upsertIssue({
            id: typeof args.id === 'string' ? args.id : undefined,
            title: String(args.title ?? ''),
            severity: (args.severity as IssueRecord['severity']) ?? undefined,
            status: wantsClose ? 'new' : (args.status as IssueRecord['status']) ?? undefined,
            group: typeof args.group === 'string' ? args.group : undefined,
            owner: typeof args.owner === 'string' ? args.owner : undefined,
            milestone: typeof args.milestone === 'string' ? args.milestone : undefined,
            foundAt: typeof args.foundAt === 'string' ? args.foundAt : undefined,
            rootCause: typeof args.rootCause === 'string' ? args.rootCause : undefined,
            resolution: typeof args.resolution === 'string' ? args.resolution : undefined,
            effect: typeof args.effect === 'string' ? args.effect : undefined,
            taskId: typeof args.taskId === 'number' ? args.taskId : undefined,
            refs: Array.isArray(args.refs) ? args.refs.map(String) : undefined,
            closed: wantsClose ? false : undefined,
          });
          if (
            wantsClose &&
            typeof args.rootCause === 'string' &&
            typeof args.resolution === 'string' &&
            typeof args.effect === 'string'
          ) {
            return repo.resolveIssue({
              id: issue.id,
              rootCause: args.rootCause,
              resolution: args.resolution,
              effect: args.effect,
              owner: typeof args.owner === 'string' ? args.owner : undefined,
              refs: Array.isArray(args.refs) ? args.refs.map(String) : undefined,
              tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            });
          }
          return { issue };
        }
        case 'tmpa_issue_resolve': {
          return repo.resolveIssue({
            id: String(args.id ?? ''),
            rootCause: String(args.rootCause ?? ''),
            resolution: String(args.resolution ?? ''),
            effect: String(args.effect ?? ''),
            owner: typeof args.owner === 'string' ? args.owner : undefined,
            refs: Array.isArray(args.refs) ? args.refs.map(String) : undefined,
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            promoteToKb: args.promoteToKb !== false,
            writeKbFile: args.writeKbFile !== false,
          });
        }
        case 'tmpa_issue_list': {
          let items = repo.listIssues();
          if (typeof args.closed === 'boolean') {
            items = items.filter((i) => i.closed === args.closed);
          }
          if (typeof args.severity === 'string') {
            items = items.filter((i) => i.severity === args.severity);
          }
          if (typeof args.group === 'string' && args.group.trim()) {
            const g = args.group.trim().toLowerCase();
            items = items.filter((i) => i.group.toLowerCase() === g);
          }
          return { items };
        }
        case 'tmpa_kb_upsert': {
          const doc: KbDocRecord = {
            id: String(args.id ?? '').trim(),
            title: String(args.title ?? '').trim(),
            kind: (args.kind as KbDocRecord['kind']) ?? 'doc',
            path: String(args.path ?? '').trim(),
            summary: String(args.summary ?? '').trim(),
            tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
            refs: Array.isArray(args.refs) ? args.refs.map(String) : [],
            updatedAt: Math.round(Date.now() / 1000),
            citedCount: typeof args.citedCount === 'number' ? Math.max(0, Math.round(args.citedCount)) : 1,
          };
          repo.upsertKbDoc(doc);
          return { doc };
        }
        case 'tmpa_kb_list': {
          let docs = repo.listKbDocs();
          if (typeof args.kind === 'string') {
            docs = docs.filter((d) => d.kind === args.kind);
          }
          if (typeof args.query === 'string' && args.query.trim()) {
            const q = args.query.trim().toLowerCase();
            docs = docs.filter((d) =>
              `${d.id} ${d.title} ${d.path} ${d.summary} ${d.tags.join(' ')}`.toLowerCase().includes(q),
            );
          }
          return { docs };
        }
        case 'tmpa_prototype_register': {
          const review = repo.upsertPrototypeReview({
            id: typeof args.id === 'string' ? args.id : undefined,
            title: String(args.title ?? ''),
            author: typeof args.author === 'string' ? args.author : '',
            filePath: String(args.filePath ?? ''),
            summary: typeof args.summary === 'string' ? args.summary : '',
            deliveredAt: typeof args.deliveredAt === 'number' ? args.deliveredAt : undefined,
            resetReview: args.resetReview === true,
          });
          return { review };
        }
        case 'tmpa_prototype_list': {
          let items = repo.listPrototypeReviews();
          if (typeof args.status === 'string') {
            items = items.filter((r) => r.status === args.status);
          }
          return { items };
        }
        case 'tmpa_prototype_get': {
          const review = repo.findPrototypeReviewByIdOrFile(String(args.idOrFile ?? ''));
          return { review };
        }
        case 'tmpa_prototype_pull': {
          const items = repo.listUndeliveredPrototypeReviews();
          return { items, count: items.length };
        }
        case 'tmpa_prototype_ack': {
          const ackRes = repo.acknowledgePrototypeReview({
            idOrFile: String(args.idOrFile ?? args.id ?? ''),
            forwardedTo: typeof args.forwardedTo === 'string' ? args.forwardedTo : null,
            note: typeof args.note === 'string' ? args.note : '',
            by: typeof args.by === 'string' ? args.by : 'lead',
          });
          return ackRes;
        }
        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } finally {
      repo.close();
    }
  }
}

export function startMcpStdioServer(options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const handler = new TmpaMcpHandler(options);
  let buffer = Buffer.alloc(0);
  let useContentLength = false;

  const sendMessage = (msg: Record<string, unknown>) => {
    const json = JSON.stringify(msg);
    if (useContentLength) {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  const processBuffer = async () => {
    while (buffer.length > 0) {
      const str = buffer.toString('utf8');
      if (str.startsWith('Content-Length:')) {
        useContentLength = true;
        const headerEnd = buffer.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = buffer.subarray(0, headerEnd).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const len = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + len) return;
        const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
        buffer = buffer.subarray(bodyStart + len);
        const req = JSON.parse(body) as JsonRpcRequest;
        const reply = await handler.handleRequest(req);
        if (reply) sendMessage(reply);
      } else {
        const nl = buffer.indexOf('\n');
        if (nl < 0) return;
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (!line) continue;
        const req = JSON.parse(line) as JsonRpcRequest;
        const reply = await handler.handleRequest(req);
        if (reply) sendMessage(reply);
      }
    }
  };

  let chain = Promise.resolve();
  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    chain = chain.then(processBuffer).catch((err) => {
      process.stderr.write(`[tmpa-mcp] error: ${(err as Error).message}\n`);
    });
  });
}
