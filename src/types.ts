export type Language = 'en' | 'zh';
export type VerifyMode = 'none' | 'human';
export type Priority = 'P0' | 'P1' | 'P2' | 'P3';
export type PlanItemKind = 'feature' | 'issue' | 'debt' | 'task';
export type AgentKind = 'claude' | 'codex' | 'deepseek' | 'gemini' | 'pi' | 'opencode' | 'antigravity' | 'agy' | 'grok';
export type RuntimeKind = 'headless' | 'herdr' | 'tmux' | 'mcp' | 'orca';
export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export type Step =
  | 'queued'
  | 'dispatched'
  | 'working'
  | 'delivered'
  | 'in_review'
  | 'reviewed'
  | 'accepted'
  | 'verify'
  | 'done'
  | 'blocked';

export type EventKind =
  | 'dispatch'
  | 'start'
  | 'progress'
  | 'deliver'
  | 'review'
  | 'accept'
  | 'verify_pass'
  | 'verify_reject'
  | 'blocked'
  | 'unblock'
  | 'done'
  | 'you'
  | 'note'
  | 'ruling'
  | 'chat';

export interface NotificationSinkConfig {
  desktop?: boolean;
  runtime?: boolean;
  webhookUrl?: string | null;
  webhookToken?: string | null;
}

export interface Project {
  id: string;
  name: string;
  lang: Language;
  verifyMode: VerifyMode;
  runtime: RuntimeKind;
  maxConcurrentWorkers?: number;
  importSources: string[];
  notifications: NotificationSinkConfig;
  createdAt: string;
  updatedAt: string;
}

export interface Milestone {
  id: string;
  title: string;
  due: string | null;
  order?: number;
  status?: 'todo' | 'in_progress' | 'done' | string;
}

export interface PlanItem {
  id: string;
  externalId: string | null;
  kind: PlanItemKind;
  title: string;
  priority: Priority;
  milestone: string | null;
  source: string | null;
  acceptanceCriteria: string | null;
  dependsOn?: string[];
  status: 'open' | 'in_progress' | 'done';
  taskId: number | null;
}

export interface Plan {
  goal: string;
  currentMilestone?: string | null;
  milestones: Milestone[];
  items: PlanItem[];
}

export interface Agent {
  name: string;
  role: string;
  kind: AgentKind;
  runtime: RuntimeKind;
  model: string | null;
  permission: 'default' | 'auto';
  review: boolean;
  pane: string | null;
  session: string | null;
  createdBy: 'tmpa' | 'user';
  setup?: 'brief';
  groupName?: string | null;
  groupColor?: string | null;
  deliverable?: string | null;
  worktree?: string | null;
  pid?: number | null;
  cwd?: string | null;
  estimatedTokens?: number | null;
  lastExitCode?: number | null;
  lastError?: string | null;
}

export interface Team {
  orchestrator: Agent;
  agents: Agent[];
}

export type TeamState = Team | { orchestrator: null; agents: [] };

export interface TaskHistory {
  ts: number;
  step: Step;
  by: string | null;
}

export interface Task {
  id: number;
  title: string;
  agent: string | null;
  step: Step;
  since: number;
  planItemId: string | null;
  milestoneId: string | null;
  priority: Priority;
  acceptanceCriteria: string | null;
  externalId: string | null;
  dependsOn?: number[];
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  history: TaskHistory[];
}

export interface TaskState {
  next: number;
  tasks: Task[];
}

export type VerifyKind = 'verify' | 'decision';
export type VerifyStatus = 'pending' | 'passed' | 'rejected' | 'skipped';

export interface VerifyItem {
  id: number;
  taskId: number | null;
  kind: VerifyKind;
  title: string;
  summary: string;
  sourceAgent: string | null;
  options: string[];
  urgency: 'normal' | 'high';
  status: VerifyStatus;
  note: string | null;
  attachments: string[];
  createdAt: number;
  resolvedAt: number | null;
  resolvedBy: string | null;
}

export interface EventRecord {
  ts: number;
  who: string;
  kind: EventKind;
  text: string;
  task: number | null;
  to: string | null;
  file: string | null;
}

export interface Event extends EventRecord {
  n: number;
}

export interface EventInput {
  [field: string]: unknown;
  ts?: unknown;
  who?: unknown;
  kind?: unknown;
  text?: unknown;
  task?: unknown;
  to?: unknown;
  file?: unknown;
}

export interface EventBatch {
  items: Event[];
  next: number;
}

export interface ChatAttachment {
  id: string;
  mime: string;
  size: number;
  name?: string;
}

export interface ChatMessage {
  id: number;
  ts: number;
  who: string;
  to: string | null;
  text: string;
  attachments: ChatAttachment[];
}

export interface PaneSnapshot {
  name: string;
  paneId: string | null;
  runtime: RuntimeKind;
  kind: AgentKind | null;
  status: AgentStatus;
  interrupted: string | null;
  since: number | null;
  lastHeartbeatAt: number;
  /** Unix timestamp (seconds) of the pane's last real message/output activity (e.g., Orca updatedAt). */
  lastActivityAt?: number | null;
}

export interface ServerState {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export type TaskError = 'busy' | 'bad_step' | 'needs_review' | 'deps_unmet' | 'unknown_task' | 'unknown_agent';

export interface ApplyResult {
  state: TaskState;
  error: TaskError | null;
}

export interface TargetStatus {
  state: 'done' | 'synced' | 'doing' | 'testing' | 'verify' | 'part' | 'defect' | 'todo' | 'future' | 'diff' | 'only';
  version?: string | null;
  unverified?: boolean;
}

export interface NodePlanRow {
  id: string;
  nodeId: string;
  sector: string;
  title: string;
  priority?: Priority;
  status: 'done' | 'doing' | 'todo' | 'future';
  version?: string | null;
  testHint?: string | null;
  note?: string | null;
  targets: Record<string, TargetStatus>;
}

export interface NodePlanNode {
  id: string;
  name: string;
  subtitle: string;
  status: 'done' | 'partial' | 'doing' | 'todo';
  lines: string[];
  sectors: Array<{ name: string; rows: NodePlanRow[] }>;
}

export interface NodePlanOverview {
  updatedAt: string;
  currentNodeId: string;
  now: string;
  next: string;
  band: string;
  targetNames: string[];
  nodes: NodePlanNode[];
}

export interface PlanCheckRecord {
  rowId: string;
  checked: boolean;
  by: string;
  at: number;
}

export interface IssueRecord {
  id: string;
  title: string;
  severity: 'blocker' | 'high' | 'medium' | 'low';
  status: 'new' | 'locating' | 'fixing' | 'verify' | 'watching' | 'todo' | 'closed';
  group: string;
  owner: string | null;
  milestone: string | null;
  foundAt: string | null;
  rootCause: string | null;
  resolution: string | null;
  effect?: string | null;
  kbDocId?: string | null;
  taskId?: number | null;
  refs: string[];
  closed: boolean;
}

export interface KbDocRecord {
  id: string;
  title: string;
  kind: 'spec' | 'analysis' | 'delivery' | 'review' | 'rule' | 'evidence' | 'doc';
  path: string;
  summary: string;
  tags: string[];
  refs: string[];
  updatedAt: number;
  citedCount: number;
}

export type ReportKind = 'daily' | 'weekly' | 'monthly' | 'progress' | 'event_daily' | 'event_weekly';

export interface ReportSummary {
  id: string;
  kind: ReportKind;
  title: string;
  period: string;
  summary?: string;
  bodyBytes?: number;
  createdAt: number;
  dailyCounts?: Array<{ day: string; count: number }>;
}

export interface ReportRecord extends ReportSummary {
  bodyMd: string;
}

export interface ReportListResponse {
  items: ReportSummary[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  countsByKind: Record<string, number>;
}

export interface TokenUsageBucket {
  name: string;
  sessions: number;
  inferred?: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total?: number;
}

export interface TokenUsageReport {
  generatedAt: number;
  total: TokenUsageBucket;
  byDay?: TokenUsageBucket[];
  byModel?: TokenUsageBucket[];
  byTool: TokenUsageBucket[];
  byAgent: TokenUsageBucket[];
}

export interface PageProgressRecord {
  id: string;
  stepOrder: number;
  stepName: string;
  round: number;
  name: string;
  owner: string;
  partners: Array<{ pane: string; role: string }>;
  status: 'prep' | 'dev' | 'rev' | 'merge' | 'done' | 'test' | 'ok';
  testable: string | null;
  note: string | null;
}

export interface DiagramSourceMeta {
  id: string;
  label: string;
  path: string;
  category: 'diagram' | 'prototype';
  exists: boolean;
}

export interface DiagramItem {
  name: string;
  title: string;
  path: string;
  mtime: number;
  sources: Array<{ name: string; mtime: number }>;
  stale: boolean;
  rendererType: string | null;
  category?: 'diagram' | 'prototype';
  sourceId?: string;
  sourceLabel?: string;
  folder?: string;
  relPath?: string;
}

export interface GitRepoSummary {
  id: string;
  name: string;
  path: string;
  valid: boolean;
  head?: string | null;
  branch?: string | null;
}

export interface GitGraphPayload {
  repo: string;
  repoId?: string;
  repos?: GitRepoSummary[];
  configured?: boolean;
  main: string | null;
  refs: Array<{ kind: 'head' | 'tag'; name: string; sha: string; ts: number }>;
  commits: Array<[string, string[], number, string, string]>;
  worktrees: Array<{ path: string; sha: string; branch: string | null }>;
  generatedAt: number;
}

export interface FieldTestStep {
  id: string;
  group: string;
  index: number;
  action: string;
  expected: string | null;
  checked: boolean;
  checkedAt: number | null;
}

export type FieldTestCardStatus = 'pending' | 'passed' | 'failed' | 'paused';

export interface FieldTestCard {
  id: string;
  title: string;
  version: string | null;
  intro: string | null;
  status: FieldTestCardStatus;
  hidden: boolean;
  steps: FieldTestStep[];
  passCriteria: string | null;
  stopHint: string | null;
  note: string | null;
  refPath: string | null;
  resultNote: string | null;
  resultBy: string | null;
  resultAt: number | null;
  updatedAt: number;
}

export type PrototypeReviewStatus = 'pending' | 'approved' | 'changes_requested';
export type PrototypeDeliveryStatus = 'none' | 'pending' | 'acknowledged' | 'forwarded';

export interface PrototypeSectionRef {
  id: string;
  title: string;
}

export interface PrototypeBlockFeedback {
  blockId: string;
  blockTitle: string;
  decision: 'approve' | 'comment';
  note: string;
}

export interface PrototypeReview {
  id: string;
  title: string;
  author: string;
  filePath: string;
  previewUrl?: string;
  summary: string;
  deliveredAt: number;
  status: PrototypeReviewStatus;
  overallNote: string;
  blockNotes: PrototypeBlockFeedback[];
  sections: PrototypeSectionRef[];
  reviewedBy: string | null;
  reviewedAt: number | null;
  inboxId?: number | null;
  deliveryStatus?: PrototypeDeliveryStatus;
  deliveredTo?: string | null;
  deliveryBy?: string | null;
  deliveryNote?: string;
  deliveryAt?: number | null;
  updatedAt: number;
}

export interface ProjectState {
  project: Project;
  plan: Plan;
  team: TeamState;
  tasks: TaskState;
  verifyQueue: VerifyItem[];
  fieldTestCards?: FieldTestCard[];
  prototypeReviews?: PrototypeReview[];
  panes: PaneSnapshot[];
  chat: ChatMessage[];
  activeController?: 'lead' | 'deputy';
  nodePlan?: NodePlanOverview | null;
  planChecks?: Record<string, PlanCheckRecord>;
  issues?: IssueRecord[];
  kbDocs?: KbDocRecord[];
  reports?: ReportRecord[];
  tokenUsage?: TokenUsageReport | null;
  pageProgress?: PageProgressRecord[];
  orchestratorInbox?: OrchestratorInboxItem[];
}

export interface ImportBundleSourcePath {
  id?: string;
  name?: string;
  label?: string;
  path: string;
}

export interface ImportBundleSources {
  gitRepos?: Array<string | ImportBundleSourcePath>;
  diagramDirs?: Array<string | ImportBundleSourcePath>;
  prototypeDirs?: Array<string | ImportBundleSourcePath>;
  kbRoots?: Array<string | ImportBundleSourcePath>;
  testCardDirs?: Array<string | ImportBundleSourcePath>;
  workflowGates?: {
    prdPaths?: string[];
    archPaths?: string[];
  };
}

export interface ImportBundleV1 {
  version: 1;
  source: string;
  goal?: string;
  currentMilestone?: string | null;
  sources?: ImportBundleSources;
  plan?: {
    goal?: string;
    currentMilestone?: string | null;
    milestones?: Array<{
      id: string;
      title: string;
      due?: string | null;
    }>;
    items?: Array<{
      id?: string;
      externalId: string;
      kind?: PlanItemKind;
      title: string;
      priority?: Priority;
      milestone?: string | null;
      source?: string | null;
      acceptanceCriteria?: string | null;
      dependsOn?: string[];
      status?: 'open' | 'in_progress' | 'done';
    }>;
  };
  milestones?: Array<{
    id: string;
    title: string;
    due?: string | null;
  }>;
  items?: Array<{
    id?: string;
    externalId: string;
    kind?: PlanItemKind;
    title: string;
    priority?: Priority;
    milestone?: string | null;
    source?: string | null;
    acceptanceCriteria?: string | null;
    dependsOn?: string[];
    status?: 'open' | 'in_progress' | 'done';
  }>;
  tasks?: Array<{
    externalId: string;
    title: string;
    step?: Step;
    agent?: string | null;
    assignee?: string | null;
    priority?: Priority;
    milestoneId?: string | null;
    planItemExternalId?: string | null;
    acceptanceCriteria?: string | null;
    ts?: number;
  }>;
  issues?: IssueRecord[];
  kb?: KbDocRecord[];
  kbDocs?: KbDocRecord[];
  reports?: ReportRecord[];
  tokenUsage?: TokenUsageReport | null;
  pageProgress?: PageProgressRecord[];
  verifyItems?: Array<{
    externalId?: string;
    title: string;
    summary?: string;
    urgency?: 'normal' | 'high';
    sourceAgent?: string | null;
  }>;
  fieldTestCards?: Array<{
    id: string;
    title: string;
    version?: string | null;
    intro?: string | null;
    status?: FieldTestCardStatus;
    hidden?: boolean;
    steps: Array<{
      group?: string;
      action: string;
      expected?: string | null;
      checked?: boolean;
    }>;
    passCriteria?: string | null;
    stopHint?: string | null;
    note?: string | null;
    refPath?: string | null;
    updatedAt?: number;
  }>;
  prototypeReviews?: Array<{
    id?: string;
    title: string;
    author?: string;
    filePath: string;
    summary?: string;
    deliveredAt?: number;
    status?: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    sections?: PrototypeSectionRef[];
  }>;
  events?: Array<{
    ts: number;
    who: string;
    kind: EventKind;
    text: string;
    task?: number | null;
    to?: string | null;
    file?: string | null;
  }>;
}

export interface PipelineCounts {
  you: number;
  queued: number;
  dispatched: number;
  working: number;
  delivered: number;
  inReview: number;
  reviewed: number;
  accepted: number;
  verify: number;
  blocked: number;
  done: number;
  total: number;
}

export interface PaneHealthRow {
  name: string;
  role: string;
  kind: AgentKind;
  runtime: RuntimeKind;
  model: string | null;
  paneId: string | null;
  status: AgentStatus;
  quietMinutes: number | null;
  quietLevel: 'ok' | 'warn' | 'bad';
  interrupted: string | null;
  currentTaskId: number | null;
  currentTaskTitle: string | null;
  lastDeliveredAt: number | null;
  lastEventAt: number | null;
  groupName?: string | null;
  groupColor?: string | null;
  deliverable?: string | null;
  worktree?: string | null;
  pid?: number | null;
  cwd?: string | null;
  estimatedTokens?: number | null;
  lastExitCode?: number | null;
  lastError?: string | null;
}

export interface FreshnessSource {
  key: string;
  label: string;
  updatedAt: number | null;
}

export interface FreshnessReport {
  oldestAt: number | null;
  ageSec: number | null;
  stale: boolean;
  brokenSources: string[];
  sources: Array<FreshnessSource & { ageSec: number | null; stale: boolean }>;
}

export interface MatrixCell {
  milestoneId: string;
  priority: Priority;
  total: number;
  done: number;
  inProgress: number;
  open: number;
}

export interface FeatureMatrix {
  milestones: Array<{ id: string; title: string; due: string | null }>;
  priorities: Priority[];
  cells: MatrixCell[];
}

export interface ReplaySnapshot {
  ts: number;
  tasks: Task[];
  pipeline: PipelineCounts;
  paneStatuses: Record<string, AgentStatus>;
  activeEdges: Array<{ from: string; to: string; kind: EventKind; taskId: number | null; ts: number }>;
}

export type MailboxKind = 'worker_done' | 'escalation' | 'question';
export type MailboxStatus = 'pending' | 'handled' | 'dismissed';

export interface MailboxMessage {
  id: number;
  ts: number;
  kind: MailboxKind;
  fromAgent: string;
  toAgent: string | null;
  taskId: number | null;
  summary: string;
  options: string[];
  status: MailboxStatus;
  handledBy: string | null;
  handledAt: number | null;
}

export interface DeputyActionRecord {
  kind: 'dispatch' | 'review_assign' | 'mailbox' | 'stale' | 'triage';
  detail: string;
  taskId?: number | null;
  agent?: string | null;
}

export interface DeputyPulse {
  ts: number;
  mode: 'deterministic' | 'hybrid';
  ticks: number;
  llmTriageCalls: number;
  activeWorkers: number;
  maxConcurrentWorkers: number;
  queuedReady: number;
  staleWarn: string[];
  staleBad: string[];
  pendingMailbox: number;
  lastActions: DeputyActionRecord[];
}

export type InboxSource = 'chat' | 'issue' | 'kb' | 'verify_reject' | 'grill' | 'prototype_review' | 'field_test';
export type InboxStatus = 'pending' | 'processing' | 'replied' | 'dismissed';

export interface GrillQuestionCard {
  mode: 'new_requirement' | 'requirement_change';
  question: string;
  options: string[];
  recommended?: string | null;
}

export interface OrchestratorInboxItem {
  id: number;
  ts: number;
  source: InboxSource;
  fromActor: string;
  targetController: 'lead' | 'deputy';
  text: string;
  contextRef: string | null;
  chatMessageId: number | null;
  status: InboxStatus;
  grillCard: GrillQuestionCard | null;
  replyText: string | null;
  repliedBy: string | null;
  repliedAt: number | null;
}

export type WorkflowGateKey =
  | 'project_init'
  | 'prd_ready'
  | 'arch_ready'
  | 'features_ready'
  | 'team_staffed'
  | 'tasks_compiled';

export interface WorkflowGateItem {
  key: WorkflowGateKey;
  done: boolean;
  detail: string;
}

export interface WorkflowGatesReport {
  gates: WorkflowGateItem[];
  nextStep:
    | 'write_prd'
    | 'draw_architecture'
    | 'define_features'
    | 'staff_team'
    | 'compile_plan_tasks'
    | 'execute_tasks';
  readyForExecution: boolean;
  uncompiledPlanItemIds: string[];
  hasReviewer: boolean;
}
