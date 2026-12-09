import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveConfiguredDiagramSources,
  resolveConfiguredGitRepos,
  resolveConfiguredKbRoots,
} from '../core/config.js';
import { DeputyWatcher, type SemanticTriageHook } from '../core/deputy.js';
import {
  deriveFeatureMatrix,
  deriveFreshness,
  deriveLiveTokenUsage,
  derivePaneHealth,
  derivePipeline,
} from '../core/derive.js';
import { BadEvent } from '../core/events.js';
import { enrichTasksWithEventClaims } from '../core/homeMetrics.js';
import { normalizeAgentKind } from '../core/memberRouting.js';
import { detectGrillIntent } from '../core/grill.js';
import { attachmentsDir } from '../core/paths.js';
import { inspectWorkflowGates } from '../core/plan-compiler.js';
import { tickWake, type WakeState } from '../core/wake.js';
import { HubRepository, RepositoryError } from '../db/repository.js';
import { exportMarkdownBundle } from '../io/export.js';
import { applyImportBundle, ImportValidationError } from '../io/import.js';
import { PLAN_DOC_FILENAME, syncPlanToRepoDocs, syncRepoDocsToHub } from '../io/sync.js';
import { dispatchNotification } from '../notify/sink.js';
import { getSharedHeadlessAdapter, selectRuntime, type RuntimeAdapter, type RuntimePane } from '../runtime/adapter.js';
import { withStandardUserPath } from '../runtime/agents.js';
import { launchHeadlessInboxResponder } from '../runtime/inbox-responder.js';
import {
  continueSession,
  provisionTaskWorktreeForDispatch,
  verifyAndMergeTask,
} from '../runtime/orchestrator.js';
import type {
  FreshnessSource,
  GrillQuestionCard,
  InboxSource,
  InboxStatus,
  MailboxKind,
  PaneSnapshot,
  PrototypeBlockFeedback,
  PrototypeSectionRef,
} from '../types.js';
import {
  listDiagrams,
  mimeTypeForPreviewAsset,
  resolveDiagramFile,
  resolveRegisteredPrototypeAsset,
} from './diagrams.js';
import {
  createDemoCommitDetail,
  createDemoGitGraph,
  inspectGitRepoSummary,
  readGitCommitFiles,
  readGitGraph,
} from './gitgraph.js';

const MAX_JSON_BYTES = 64 * 1024;
const MAX_UPLOAD_BODY_BYTES = 12 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export const RANDOM_PORT_MIN = 18000;
export const RANDOM_PORT_MAX = 58999;

export interface CreateServerOptions {
  port?: number;
  strictPort?: boolean;
  token?: string;
  webDir?: string;
  env?: NodeJS.ProcessEnv;
  adapter?: RuntimeAdapter | null;
  demoMode?: boolean;
  watchdogIntervalMs?: number;
  dbSyncIntervalMs?: number;
  deputyIntervalMs?: number;
  deputyTriageHook?: SemanticTriageHook | null;
}

function listenOnPort(server: Server, port: number, host = '127.0.0.1'): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      rejectPort(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolvePort((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function bindServerPort(server: Server, requestedPort: number | undefined, strictPort: boolean): Promise<number> {
  if (requestedPort === 0) {
    return listenOnPort(server, 0);
  }
  if (requestedPort !== undefined && Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort <= 65535) {
    try {
      return await listenOnPort(server, requestedPort);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (strictPort || (code !== 'EADDRINUSE' && code !== 'EACCES')) {
        throw error;
      }
    }
  }

  const tried = new Set<number>();
  if (requestedPort !== undefined) tried.add(requestedPort);
  for (let i = 0; i < 32; i += 1) {
    let candidate = randomInt(RANDOM_PORT_MIN, RANDOM_PORT_MAX + 1);
    while (tried.has(candidate)) {
      candidate = randomInt(RANDOM_PORT_MIN, RANDOM_PORT_MAX + 1);
    }
    tried.add(candidate);
    try {
      return await listenOnPort(server, candidate);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE' && code !== 'EACCES') {
        throw error;
      }
    }
  }

  return listenOnPort(server, 0);
}

export interface TmpaServerHandle {
  server: Server;
  repo: HubRepository;
  deputy: DeputyWatcher | null;
  token: string;
  port: number;
  url: string;
  broadcast: (event: string, data: unknown) => void;
  close: () => Promise<void>;
}

function defaultWebDir(): string {
  const candidateA = fileURLToPath(new URL('../../../dist/web/', import.meta.url));
  if (existsSync(candidateA)) return candidateA;
  const candidateB = fileURLToPath(new URL('../../dist/web/', import.meta.url));
  if (existsSync(candidateB)) return candidateB;
  return fileURLToPath(new URL('../../../web/', import.meta.url));
}

function packageDocsDir(): string {
  const candidateA = fileURLToPath(new URL('../../../docs/', import.meta.url));
  if (existsSync(candidateA)) return candidateA;
  return fileURLToPath(new URL('../../docs/', import.meta.url));
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    let total = 0;
    let done = false;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        chunks.length = 0;
        reject(new HttpError(413, 'body_too_large'));
      } else {
        chunks.push(chunk);
      }
    });
    req.once('error', reject);
    req.once('aborted', () => reject(new HttpError(400, 'incomplete_body')));
    req.once('end', () => {
      if (done) return;
      done = true;
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'invalid_json'));
      }
    });
  });
}

function safeTokenEqual(actual: string | string[] | undefined, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cleanRequestPath(rawUrl: string): string {
  const pathPart = rawUrl.split('?')[0];
  if (!pathPart.startsWith('/') || pathPart.startsWith('//')) {
    throw new HttpError(404, 'not_found');
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    throw new HttpError(404, 'not_found');
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').some((seg) => seg === '..')) {
    throw new HttpError(404, 'not_found');
  }
  return decoded;
}

function serveStaticFile(webDir: string, path: string, req: IncomingMessage, res: ServerResponse): void {
  if (!existsSync(webDir)) {
    throw new HttpError(404, 'web_assets_missing');
  }
  let filePath: string;
  try {
    const base = realpathSync(webDir);
    const target = path === '/' ? '/index.html' : path;
    filePath = realpathSync(resolve(base, `.${target}`));
    const rel = relative(base, filePath);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(filePath).isFile()) {
      throw new HttpError(404, 'not_found');
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (error instanceof HttpError || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(code)) {
      throw new HttpError(404, 'not_found');
    }
    throw error;
  }

  const data = readFileSync(filePath);
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
  };
  const contentType = mimeTypes[extname(filePath)] ?? 'application/octet-stream';
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';

  if (rangeHeader && data.length > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, {
        'Content-Range': `bytes */${data.length}`,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }
    const rawStart = m[1] ? Number(m[1]) : 0;
    const rawEnd = m[2] ? Number(m[2]) : data.length - 1;
    const start = !m[1] && m[2] ? Math.max(0, data.length - rawEnd) : rawStart;
    const end = !m[1] && m[2] ? data.length - 1 : Math.min(data.length - 1, rawEnd);

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= data.length) {
      res.writeHead(416, {
        'Content-Range': `bytes */${data.length}`,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }

    const slice = data.subarray(start, end + 1);
    res.writeHead(206, {
      'Content-Type': contentType,
      'Content-Length': slice.length,
      'Content-Range': `bytes ${start}-${end}/${data.length}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : slice);
    return;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': data.length,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

export async function startTmpaServer(
  root: string,
  options: CreateServerOptions = {},
): Promise<TmpaServerHandle> {
  const canonicalRoot = (() => {
    try {
      return realpathSync(root);
    } catch {
      return resolve(root);
    }
  })();
  const repo = HubRepository.open(root);
  const token = options.token || randomBytes(24).toString('hex');
  const webDir = options.webDir ?? defaultWebDir();
  const env = options.env ?? withStandardUserPath(process.env);
  const demoMode = Boolean(options.demoMode);
  const requestedPort = options.port;
  if (!demoMode && options.adapter === undefined) {
    try {
      getSharedHeadlessAdapter().hydrateFromTeam(repo.getTeam(), canonicalRoot, env);
    } catch {
      // Ignore if database has not been initialized with a team yet.
    }
  }

  const sseClients = new Set<ServerResponse>();
  const activeResponders = new Set<ChildProcess>();
  let lastDbPollAt: number | null = Date.now() / 1000;
  let lastRuntimePollAt: number | null = Date.now() / 1000;
  let lastProtoSyncAt = 0;
  let wakeState: WakeState | null = null;

  const broadcast = (event: string, data: unknown) => {
    if (sseClients.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      if (!client.destroyed) {
        client.write(frame);
      } else {
        sseClients.delete(client);
      }
    }
  };

  let deputy: DeputyWatcher | null = null;
  const deputyIntervalMs = options.deputyIntervalMs ?? 5000;
  const wakeDeputyIfEnabled = () => {
    if (deputy && deputyIntervalMs > 0 && repo.isAutoDispatchEnabled()) {
      deputy.wake();
    }
  };

  const buildFullPayload = () => {
    const nowSec = Date.now() / 1000;
    lastDbPollAt = nowSec;
    repo.syncProjectConfig();
    if (!demoMode) {
      repo.syncMemberRoutingFromConfig();
      repo.syncFieldTestCardsFromConfigDirs();
      if (nowSec - lastProtoSyncAt >= 15) {
        lastProtoSyncAt = nowSec;
        repo.syncPrototypeReviewsFromConfigDirs();
      }
    }
    const state = repo.getProjectState({ includeReports: false });
    const reportsMeta = repo.getReportStats();
    const events = repo.readLatestEvents(500);
    const eventsForClaims = events.total > 500 ? repo.readLatestEvents(3000).items : events.items;
    const enrichedTasks = enrichTasksWithEventClaims(state.tasks.tasks, eventsForClaims, state.team);
    const tasksState = { ...state.tasks, tasks: enrichedTasks };
    const sources: FreshnessSource[] = [
      { key: 'sqlite', label: 'SQLite', updatedAt: lastDbPollAt },
    ];
    if (!demoMode && state.project.runtime !== 'mcp') {
      sources.push({ key: state.project.runtime, label: state.project.runtime, updatedAt: lastRuntimePollAt });
    }
    return {
      ...state,
      tasks: tasksState,
      reports: [],
      reportsMeta,
      events: events.items,
      nextEvent: events.next,
      totalEvents: events.total,
      latestEventN: events.latestN,
      pipeline: derivePipeline(enrichedTasks, state.verifyQueue),
      paneHealth: derivePaneHealth(state.team, enrichedTasks, events.items, state.panes, nowSec),
      matrix: deriveFeatureMatrix(state.plan, enrichedTasks),
      tokenUsage: deriveLiveTokenUsage(state.tokenUsage, state.team, events.items, state.chat),
      workflowGates: demoMode ? undefined : inspectWorkflowGates(canonicalRoot, state),
      freshness: deriveFreshness(sources, nowSec),
      demo: demoMode,
    };
  };

  const server = createHttpServer({ requireHostHeader: false }, (req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      req.resume();
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof HttpError) sendJson(res, err.status, { error: err.code });
      else if (err instanceof BadEvent) sendJson(res, 400, { error: 'invalid_event', message: err.message });
      else if (err instanceof ImportValidationError) sendJson(res, 400, { error: 'invalid_bundle', message: err.message });
      else if (err instanceof RepositoryError) {
        const status = err.rule ? 409 : err.code === 'not_found' ? 404 : 400;
        sendJson(res, status, { error: err.code, message: err.message, rule: err.rule });
      } else {
        sendJson(res, 500, { error: 'internal_error', message: (err as Error).message });
      }
    });
  });

  server.requestTimeout = 15000;
  server.headersTimeout = 5000;

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const actualPort = (server.address() as AddressInfo | null)?.port ?? (requestedPort ?? 0);
    const host = req.headers.host;
    const hostHeaders = req.rawHeaders.filter(
      (_v, idx) => idx % 2 === 0 && req.rawHeaders[idx].toLowerCase() === 'host',
    ).length;
    if (hostHeaders !== 1 || (host !== `127.0.0.1:${actualPort}` && host !== `localhost:${actualPort}`)) {
      throw new HttpError(403, 'forbidden_host');
    }
    if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) {
      throw new HttpError(403, 'forbidden_origin');
    }

    if (req.method === 'POST') {
      const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        throw new HttpError(415, 'json_required');
      }
      if (!safeTokenEqual(req.headers['x-tmpa-token'], token)) {
        throw new HttpError(403, 'invalid_token');
      }
    }

    const path = cleanRequestPath(req.url ?? '/');
    const urlObj = new URL(req.url ?? '/', `http://${host}`);

    if (req.method === 'GET' && path === '/api/health') {
      const state = repo.getProjectState();
      const nowSec = Date.now() / 1000;
      const sources: FreshnessSource[] = [{ key: 'sqlite', label: 'SQLite', updatedAt: lastDbPollAt }];
      if (!demoMode && state.project.runtime !== 'mcp') {
        sources.push({ key: state.project.runtime, label: state.project.runtime, updatedAt: lastRuntimePollAt });
      }
      sendJson(res, 200, {
        ok: true,
        now: nowSec,
        pid: process.pid,
        root: canonicalRoot,
        demo: demoMode,
        freshness: deriveFreshness(sources, nowSec),
      });
      return;
    }

    if (req.method === 'GET' && path === '/api/token') {
      sendJson(res, 200, {
        token,
        demo: demoMode,
        uploadMaxBytes: MAX_ATTACHMENT_BYTES,
        uploadMimes: Object.keys(ALLOWED_IMAGE_MIME),
      });
      return;
    }

    if (req.method === 'GET' && path === '/api/state') {
      sendJson(res, 200, buildFullPayload());
      return;
    }

    if (req.method === 'GET' && path === '/api/panes') {
      const nowSec = Date.now() / 1000;
      const state = repo.getProjectState();
      const events = repo.readEvents(0, 500).items;
      sendJson(res, 200, {
        panes: state.panes,
        paneHealth: derivePaneHealth(state.team, state.tasks.tasks, events, state.panes, nowSec),
        freshness: deriveFreshness(
          [
            { key: 'sqlite', label: 'SQLite', updatedAt: lastDbPollAt },
            ...(!demoMode && state.project.runtime !== 'mcp'
              ? [{ key: state.project.runtime, label: state.project.runtime, updatedAt: lastRuntimePollAt }]
              : []),
          ],
          nowSec,
        ),
      });
      return;
    }

    if (req.method === 'GET' && path === '/api/events') {
      const afterRaw = urlObj.searchParams.get('after') ?? '0';
      if (!/^\d+$/.test(afterRaw) || !Number.isSafeInteger(Number(afterRaw))) {
        throw new HttpError(400, 'invalid_cursor');
      }
      sendJson(res, 200, repo.readEvents(Number(afterRaw), 500));
      return;
    }

    if (req.method === 'GET' && path === '/api/config') {
      const cfg = repo.getProjectConfig();
      const gitResolved = resolveConfiguredGitRepos(repo.root, cfg);
      const diagResolved = resolveConfiguredDiagramSources(repo.root, cfg);
      const kbResolved = resolveConfiguredKbRoots(repo.root, cfg);
      sendJson(res, 200, {
        config: cfg,
        autoDispatch: repo.isAutoDispatchEnabled(),
        goal: repo.getPlan().goal,
        sources: {
          gitRepos: gitResolved.repos,
          gitConfigured: gitResolved.configured,
          diagramDirs: diagResolved.sources.filter((s) => s.category === 'diagram'),
          prototypeDirs: diagResolved.sources.filter((s) => s.category === 'prototype'),
          diagramsConfigured: diagResolved.configured,
          kbRoots: kbResolved.roots,
          kbConfigured: kbResolved.configured,
        },
      });
      return;
    }

    if (req.method === 'POST' && path === '/api/config') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      if (body.autoDispatch !== undefined && typeof body.autoDispatch !== 'boolean') {
        throw new HttpError(400, 'invalid_auto_dispatch');
      }
      const config = repo.updateProjectConfig(body);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, {
        ok: true,
        config,
        autoDispatch: repo.isAutoDispatchEnabled(),
        plan: repo.getPlan(),
      });
      return;
    }

    if (req.method === 'POST' && path === '/api/plan/goal') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      if (typeof body.goal !== 'string') {
        throw new HttpError(400, 'invalid_goal');
      }
      const plan = repo.setPlanGoal(body.goal);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, goal: plan.goal, plan });
      return;
    }

    if (req.method === 'GET' && path === '/api/verify') {
      sendJson(res, 200, { items: repo.listVerifyQueue() });
      return;
    }

    if (req.method === 'GET' && path === '/api/chat') {
      sendJson(res, 200, { messages: repo.listChat(100) });
      return;
    }

    if (req.method === 'GET' && path === '/api/export/markdown') {
      const state = repo.getProjectState();
      const events = repo.readEvents(0, 500).items;
      sendJson(res, 200, exportMarkdownBundle(state, events));
      return;
    }

    if (req.method === 'GET' && path.startsWith('/api/attachment/')) {
      const id = path.slice('/api/attachment/'.length);
      if (!/^[a-f0-9-]+\.(png|jpg|webp)$/i.test(id)) {
        throw new HttpError(404, 'not_found');
      }
      const record = repo.getAttachment(id);
      if (!record || !existsSync(record.path)) {
        throw new HttpError(404, 'not_found');
      }
      const bytes = readFileSync(record.path);
      res.writeHead(200, {
        'Content-Type': record.mime,
        'Content-Length': bytes.length,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(bytes);
      return;
    }

    if (req.method === 'GET' && path === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(buildFullPayload())}\n\n`);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && path === '/api/event') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const result = repo.recordEvent(body);
      const autoDispatchEnabled = repo.isAutoDispatchEnabled();
      let worktree = undefined;
      if (!demoMode && autoDispatchEnabled && body.kind === 'dispatch') {
        const ev = result.events[0];
        if (ev?.task != null && ev?.to) {
          const team = repo.getTeam();
          const project = repo.getProject();
          const member = team.agents.find((a) => a.name === ev.to);
          const adapter =
            options.adapter === undefined
              ? selectRuntime(member && member.runtime !== 'mcp' ? member.runtime : project.runtime, env)
              : options.adapter;
          worktree = provisionTaskWorktreeForDispatch(repo, ev.task, ev.to, { adapter, env });
        }
      }
      broadcast('event', result.events);
      broadcast('state', buildFullPayload());
      if (result.verifyItem) {
        const project = repo.getProject();
        const adapter = options.adapter === undefined ? selectRuntime(project.runtime, env) : options.adapter;
        void dispatchNotification(
          {
            source: 'typepoint-tmpa',
            kind: 'verify',
            project: project.name,
            taskId: result.verifyItem.taskId,
            verifyId: result.verifyItem.id,
            title: result.verifyItem.title,
            summary: result.verifyItem.summary,
            urgency: result.verifyItem.urgency,
            replyEndpoint: `http://127.0.0.1:${actualPort}/api/verify`,
            ts: result.verifyItem.createdAt,
          },
          project.notifications,
          { adapter: autoDispatchEnabled ? adapter : null, env },
        );
      }
      wakeDeputyIfEnabled();
      sendJson(res, 200, { ok: true, ...result, ...(worktree ? { worktree } : {}) });
      return;
    }

    if (req.method === 'POST' && path === '/api/verify') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = Number(body.id);
      const decision = String(body.decision ?? '') as 'pass' | 'reject' | 'skip';
      if (!Number.isSafeInteger(id) || !['pass', 'reject', 'skip'].includes(decision)) {
        throw new HttpError(400, 'invalid_verify_payload');
      }
      const resVerify = verifyAndMergeTask(
        repo,
        {
          id,
          decision,
          note: typeof body.note === 'string' ? body.note : undefined,
          attachments: Array.isArray(body.attachments) ? body.attachments.map(String) : undefined,
          by: typeof body.by === 'string' ? body.by : 'user',
        },
        { env },
      );
      if (decision === 'reject') {
        const rejectText = `Verify #${id} rejected${typeof body.note === 'string' && body.note.trim() ? `: ${body.note.trim()}` : ''}`;
        const inboxItem = repo.enqueueOrchestratorInbox({
          source: 'verify_reject',
          fromActor: typeof body.by === 'string' ? body.by : 'user',
          targetController: 'lead',
          text: rejectText,
          contextRef: `verify:${id}`,
        });
        broadcast('inbox', inboxItem);
      }
      broadcast('verify', resVerify.item);
      broadcast('event', resVerify.events);
      broadcast('state', buildFullPayload());
      wakeDeputyIfEnabled();
      sendJson(res, 200, { ok: true, ...resVerify });
      return;
    }

    if (req.method === 'POST' && path === '/api/continue') {
      const summary = await continueSession(repo, { adapter: options.adapter, env });
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, summary });
      return;
    }

    if (req.method === 'GET' && path === '/api/inbox') {
      const statusParam = urlObj.searchParams.get('status');
      const status =
        statusParam === 'pending' || statusParam === 'processing' || statusParam === 'replied' || statusParam === 'dismissed'
          ? (statusParam as InboxStatus)
          : undefined;
      sendJson(res, 200, { items: repo.listOrchestratorInbox({ status }) });
      return;
    }

    if (req.method === 'POST' && path === '/api/inbox/pull') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const limit = typeof body.limit === 'number' && Number.isFinite(body.limit) ? body.limit : 20;
      const claim = body.claim === true;
      const claimBy = typeof body.claimBy === 'string' ? body.claimBy : undefined;
      const items = repo.pullOrchestratorInbox({ limit, claim, claimBy });
      if (claim && items.length > 0) {
        for (const it of items) broadcast('inbox', it);
        broadcast('state', buildFullPayload());
      }
      sendJson(res, 200, { ok: true, items });
      return;
    }

    if (req.method === 'POST' && path === '/api/inbox/reply') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = Number(body.id);
      const replyText = typeof body.replyText === 'string' ? body.replyText.trim() : '';
      if (!Number.isSafeInteger(id) || !replyText) {
        throw new HttpError(400, 'invalid_inbox_reply');
      }
      const grillCard =
        body.grillCard && typeof body.grillCard === 'object' && !Array.isArray(body.grillCard)
          ? (body.grillCard as GrillQuestionCard)
          : undefined;
      const resReply = repo.replyOrchestratorInbox({
        id,
        replyText,
        repliedBy: typeof body.repliedBy === 'string' ? body.repliedBy : undefined,
        grillCard,
        postToChat: body.postToChat !== false,
      });
      broadcast('inbox', resReply.item);
      if (resReply.chatMessage) {
        broadcast('chat', resReply.chatMessage);
      }
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, ...resReply });
      return;
    }

    if (req.method === 'GET' && path === '/api/deputy') {
      sendJson(res, 200, {
        pulse: deputy?.getLastPulse() ?? null,
        stats: deputy?.getStats() ?? { ticks: 0, llmTriageCalls: 0 },
        pendingMailbox: repo.listMailbox('pending'),
      });
      return;
    }

    if (req.method === 'POST' && path === '/api/deputy/tick') {
      const pulse = deputy ? await deputy.tick() : null;
      sendJson(res, 200, { ok: true, pulse });
      return;
    }

    if (req.method === 'POST' && path === '/api/mailbox') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const kind = String(body.kind ?? '') as MailboxKind;
      const fromAgent = typeof body.fromAgent === 'string' ? body.fromAgent : '';
      const summary = typeof body.summary === 'string' ? body.summary : '';
      const message = repo.postMailbox({
        kind,
        fromAgent,
        toAgent: typeof body.toAgent === 'string' ? body.toAgent : null,
        taskId: typeof body.taskId === 'number' ? body.taskId : null,
        summary,
        options: Array.isArray(body.options) ? body.options.map(String) : undefined,
      });
      broadcast('state', buildFullPayload());
      wakeDeputyIfEnabled();
      sendJson(res, 200, { ok: true, message });
      return;
    }

    if (req.method === 'POST' && path === '/api/chat') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        throw new HttpError(400, 'empty_message');
      }
      const rawSource = typeof body.source === 'string' ? body.source : 'chat';
      const source: InboxSource =
        rawSource === 'issue' || rawSource === 'kb' || rawSource === 'verify_reject' || rawSource === 'grill'
          ? rawSource
          : 'chat';
      const contextRef = typeof body.contextRef === 'string' ? body.contextRef : null;
      const chatRes = repo.appendChat({
        who: typeof body.who === 'string' ? body.who : 'user',
        to: typeof body.to === 'string' ? body.to : null,
        text,
        attachments: Array.isArray(body.attachments) ? (body.attachments as never[]) : [],
      });

      let inboxItem = null;
      let autoReplyStatus: 'started' | 'no_cli' | 'already_claimed' | null = null;
      const autoReply = body.autoReply === true;
      if (chatRes.message.who === 'user') {
        const project = repo.getProject();
        const plan = repo.getPlan();
        const tasks = repo.getTasks();
        const grillCard =
          source === 'grill'
            ? null
            : detectGrillIntent(text, {
                hasExistingPlan: plan.items.length > 0 || tasks.tasks.length > 0,
                lang: project.lang,
              });
        inboxItem = repo.enqueueOrchestratorInbox({
          source,
          fromActor: 'user',
          targetController: chatRes.message.to === 'deputy' ? 'deputy' : 'lead',
          text,
          contextRef,
          chatMessageId: chatRes.message.id,
          grillCard,
        });
        broadcast('inbox', inboxItem);

        if (!demoMode) {
          const team = repo.getTeam();
          const orch = team.orchestrator;
          const adapter =
            options.adapter === undefined
              ? orch
                ? selectRuntime(orch.runtime === 'mcp' ? project.runtime : orch.runtime, env)
                : null
              : options.adapter;
          if (orch?.pane && adapter) {
            if (repo.isAutoDispatchEnabled()) {
              try {
                await adapter.sendPrompt(
                  orch.pane,
                  `Inbox #${inboxItem.id} from user (${source}): ${text} (Reply via tmpa_inbox_reply id=${inboxItem.id})`,
                  env,
                );
              } catch {
                // Keep queued in orchestratorInbox even if pane wake fails.
              }
            }
          } else if (autoReply) {
            const launched = launchHeadlessInboxResponder({
              root: canonicalRoot,
              repo,
              inboxItem,
              env,
              activeChildren: activeResponders,
              onClaimed: (claimed) => {
                broadcast('inbox', claimed);
                broadcast('state', buildFullPayload());
              },
              onReplied: (replied) => {
                if (replied.chatMessage) {
                  broadcast('chat', replied.chatMessage);
                }
                broadcast('inbox', replied.item);
                broadcast('state', buildFullPayload());
              },
            });
            autoReplyStatus = launched.started ? 'started' : (launched.reason ?? 'no_cli');
          }
          if (project.notifications.desktop || project.notifications.webhookUrl) {
            void dispatchNotification(
              {
                source: 'typepoint-tmpa',
                kind: 'decision',
                project: project.name,
                taskId: null,
                verifyId: null,
                title: `Inbox #${inboxItem.id}: ${source}`,
                summary: text,
                urgency: 'normal',
                replyEndpoint: `http://127.0.0.1:${actualPort}/api/inbox/reply`,
                ts: inboxItem.ts,
              },
              project.notifications,
              { adapter: null, env },
            );
          }
        }
      }

      broadcast('chat', chatRes.message);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, {
        ok: true,
        ...chatRes,
        ...(inboxItem ? { inboxItem } : {}),
        ...(autoReply && autoReplyStatus ? { autoReplyStatus } : {}),
      });
      return;
    }

    if (req.method === 'POST' && path === '/api/chat/upload') {
      const body = (await readJsonBody(req, MAX_UPLOAD_BODY_BYTES)) as Record<string, unknown>;
      const mime = String(body.mime ?? '').toLowerCase();
      const ext = ALLOWED_IMAGE_MIME[mime];
      if (!ext) {
        throw new HttpError(400, 'unsupported_mime');
      }
      if (typeof body.data !== 'string' || !body.data) {
        throw new HttpError(400, 'missing_data');
      }
      const buf = Buffer.from(body.data, 'base64');
      if (buf.length === 0 || buf.length > MAX_ATTACHMENT_BYTES) {
        throw new HttpError(413, 'attachment_too_large');
      }
      const id = `${randomUUID().replaceAll('-', '')}.${ext}`;
      const attDir = attachmentsDir(repo.root);
      mkdirSync(attDir, { recursive: true });
      const filePath = join(attDir, id);
      writeFileSync(filePath, buf);
      repo.saveAttachment({ id, mime, size: buf.length, path: filePath });
      sendJson(res, 200, { id, mime, size: buf.length, url: `/api/attachment/${id}` });
      return;
    }

    if (req.method === 'GET' && path === '/api/field-tests') {
      if (!demoMode) {
        repo.syncFieldTestCardsFromConfigDirs();
      }
      sendJson(res, 200, { items: repo.listFieldTestCards() });
      return;
    }

    if (req.method === 'POST' && path === '/api/field-tests/step') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const stepIndex = Number(body.stepIndex);
      const checked = Boolean(body.checked);
      const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : 'user';
      if (!id || !Number.isInteger(stepIndex) || stepIndex < 0) {
        throw new HttpError(400, 'invalid_field_test_step');
      }
      const resData = repo.toggleFieldTestStep(id, stepIndex, checked, by);
      broadcast('event', [resData.event]);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, ...resData });
      return;
    }

    if (req.method === 'POST' && path === '/api/field-tests/result') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const decision =
        body.decision === 'passed' || body.decision === 'failed' || body.decision === 'pending'
          ? body.decision
          : null;
      const note = typeof body.note === 'string' ? body.note : '';
      const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : 'user';
      if (!id || !decision) {
        throw new HttpError(400, 'invalid_field_test_result');
      }
      const resData = repo.submitFieldTestResult(id, decision, note, by);
      broadcast('event', [resData.event]);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, ...resData });
      return;
    }

    if (req.method === 'GET' && path === '/api/prototype-reviews') {
      if (!demoMode) {
        repo.syncPrototypeReviewsFromConfigDirs();
      }
      const undelivered = urlObj.searchParams.get('undelivered');
      let items =
        undelivered === '1' || undelivered === 'true'
          ? repo.listUndeliveredPrototypeReviews()
          : repo.listPrototypeReviews();
      const statusFilter = urlObj.searchParams.get('status');
      if (statusFilter === 'pending' || statusFilter === 'approved' || statusFilter === 'changes_requested') {
        items = items.filter((r) => r.status === statusFilter);
      }
      const deliveryFilter = urlObj.searchParams.get('delivery');
      if (
        deliveryFilter === 'none' ||
        deliveryFilter === 'pending' ||
        deliveryFilter === 'acknowledged' ||
        deliveryFilter === 'forwarded'
      ) {
        items = items.filter((r) => (r.deliveryStatus ?? 'none') === deliveryFilter);
      }
      sendJson(res, 200, { items });
      return;
    }

    if (req.method === 'POST' && path === '/api/prototype-reviews') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const filePathRaw = typeof body.filePath === 'string' ? body.filePath.trim() : '';
      const titleRaw = typeof body.title === 'string' ? body.title.trim() : '';
      if (!filePathRaw) {
        throw new HttpError(400, 'missing_file_path');
      }
      const author = typeof body.author === 'string' ? body.author.trim() : '';
      const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
      const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
      const deliveredAt =
        typeof body.deliveredAt === 'number' && Number.isFinite(body.deliveredAt) ? body.deliveredAt : undefined;
      const resetReview = body.resetReview === true;
      const sections: PrototypeSectionRef[] | undefined = Array.isArray(body.sections)
        ? body.sections
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
            .map((s) => ({
              id: typeof s.id === 'string' ? s.id.trim() : '',
              title: typeof s.title === 'string' ? s.title.trim() : '',
            }))
            .filter((s) => s.id && s.title)
        : undefined;
      const review = repo.upsertPrototypeReview({
        id,
        title: titleRaw,
        author,
        filePath: filePathRaw,
        summary,
        deliveredAt,
        sections,
        resetReview,
      });
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, review });
      return;
    }

    if (req.method === 'POST' && path === '/api/prototype-reviews/review') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      const status =
        body.status === 'approved' || body.status === 'changes_requested' || body.status === 'pending'
          ? body.status
          : null;
      if (!id || !status) {
        throw new HttpError(400, 'invalid_prototype_review');
      }
      if (!repo.getPrototypeReview(id) && body.registerIfMissing && typeof body.registerIfMissing === 'object') {
        const reg = body.registerIfMissing as Record<string, unknown>;
        const fp = typeof reg.filePath === 'string' ? reg.filePath.trim() : '';
        if (fp) {
          repo.upsertPrototypeReview({
            id,
            title: typeof reg.title === 'string' ? reg.title : id,
            author: typeof reg.author === 'string' ? reg.author : '',
            filePath: fp,
            summary: typeof reg.summary === 'string' ? reg.summary : '',
            deliveredAt:
              typeof reg.deliveredAt === 'number' && Number.isFinite(reg.deliveredAt) ? reg.deliveredAt : undefined,
          });
        }
      }
      const overallNote = typeof body.overallNote === 'string' ? body.overallNote : '';
      const reviewedBy =
        typeof body.reviewedBy === 'string' && body.reviewedBy.trim() ? body.reviewedBy.trim() : 'user';
      const blockNotes: PrototypeBlockFeedback[] | undefined = Array.isArray(body.blockNotes)
        ? body.blockNotes
            .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
            .map((b) => ({
              blockId: typeof b.blockId === 'string' ? b.blockId : '',
              blockTitle: typeof b.blockTitle === 'string' ? b.blockTitle : '',
              decision: (b.decision === 'comment' ? 'comment' : 'approve') as 'approve' | 'comment',
              note: typeof b.note === 'string' ? b.note : '',
            }))
            .filter((b) => b.blockId.trim().length > 0)
        : undefined;
      const resData = repo.submitPrototypeReview({
        id,
        status,
        overallNote,
        blockNotes,
        reviewedBy,
      });
      if (resData.inboxItem) {
        broadcast('inbox', resData.inboxItem);
      }
      broadcast('event', [resData.event]);
      broadcast('state', buildFullPayload());

      if (!demoMode && resData.inboxItem) {
        const project = repo.getProject();
        const cfg = repo.getProjectConfig();
        const canNotifyRuntime = repo.isAutoDispatchEnabled() || cfg.notifyOrchestratorOnReview === true;
        const adapter =
          canNotifyRuntime
            ? options.adapter === undefined
              ? selectRuntime(project.runtime, env)
              : options.adapter
            : null;
        void dispatchNotification(
          {
            source: 'typepoint-tmpa',
            kind: 'verify',
            project: project.name,
            taskId: null,
            verifyId: null,
            title: `Prototype Review #${resData.inboxItem.id}: ${resData.review.title}`,
            summary: resData.inboxItem.text,
            urgency: status === 'changes_requested' ? 'high' : 'normal',
            replyEndpoint: `http://127.0.0.1:${actualPort}/api/prototype-reviews/ack`,
            ts: resData.inboxItem.ts,
          },
          project.notifications,
          { adapter, env },
        );
        if (canNotifyRuntime && adapter) {
          const team = repo.getTeam();
          const orchPane = team.orchestrator?.pane;
          if (orchPane) {
            void adapter
              .sendPrompt(
                orchPane,
                `${resData.inboxItem.text}\n(Ack/forward via tmpa_prototype_ack id="${resData.review.id}" forwardedTo="<panel>" or tmpa prototype ack "${resData.review.id}" --to <panel>)`,
                env,
              )
              .catch(() => {
                // Read-only or unavailable orchestrator pane never fails the user's review submission.
              });
          }
        }
      }
      sendJson(res, 200, { ok: true, ...resData });
      return;
    }

    if (req.method === 'POST' && path === '/api/issues/close') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) {
        throw new HttpError(400, 'missing_issue_id');
      }
      const note = typeof body.note === 'string' ? body.note : '';
      const notifyTarget =
        typeof body.notifyTarget === 'string' && body.notifyTarget.trim()
          ? body.notifyTarget.trim()
          : null;
      const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : 'user';
      const closedRes = repo.closeIssueManually({ id, note, notifyTarget, by });
      broadcast('inbox', closedRes.inboxItem);
      broadcast('event', [closedRes.event]);
      broadcast('state', buildFullPayload());

      if (!demoMode) {
        const project = repo.getProject();
        const cfg = repo.getProjectConfig();
        const canNotifyRuntime = repo.isAutoDispatchEnabled() || cfg.notifyOrchestratorOnReview === true;
        const adapter = canNotifyRuntime
          ? options.adapter === undefined
            ? selectRuntime(project.runtime, env)
            : options.adapter
          : null;
        void dispatchNotification(
          {
            source: 'typepoint-tmpa',
            kind: 'alert',
            project: project.name,
            taskId: closedRes.issue.taskId ?? null,
            verifyId: null,
            title: `Issue Closed: ${closedRes.issue.id}`,
            summary: closedRes.inboxItem.text,
            urgency: 'normal',
            replyEndpoint: `http://127.0.0.1:${actualPort}/api/inbox/reply`,
            ts: closedRes.inboxItem.ts,
          },
          project.notifications,
          { adapter, env },
        );
        if (canNotifyRuntime && adapter) {
          const team = repo.getTeam();
          const targetName = notifyTarget?.replace(/^@/, '') ?? null;
          const targetMember = targetName
            ? [team.orchestrator, ...team.agents].find((m) => m && m.name === targetName)
            : null;
          const notifyPane = targetMember?.pane ?? team.orchestrator?.pane ?? null;
          if (notifyPane) {
            void adapter.sendPrompt(notifyPane, closedRes.inboxItem.text, env).catch(() => {
              // Read-only or unavailable runtime pane never fails manual issue closure.
            });
          }
        }
      }
      sendJson(res, 200, { ok: true, ...closedRes });
      return;
    }

    if (req.method === 'POST' && path === '/api/prototype-reviews/ack') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const idOrFile =
        typeof body.id === 'string' && body.id.trim()
          ? body.id.trim()
          : typeof body.idOrFile === 'string' && body.idOrFile.trim()
          ? body.idOrFile.trim()
          : '';
      if (!idOrFile) {
        throw new HttpError(400, 'missing_prototype_id');
      }
      const forwardedTo =
        typeof body.forwardedTo === 'string'
          ? body.forwardedTo
          : typeof body.to === 'string'
          ? body.to
          : null;
      const note = typeof body.note === 'string' ? body.note : '';
      const by = typeof body.by === 'string' && body.by.trim() ? body.by.trim() : 'lead';
      const ackRes = repo.acknowledgePrototypeReview({
        idOrFile,
        forwardedTo,
        note,
        by,
      });
      if (ackRes.inboxItem) {
        broadcast('inbox', ackRes.inboxItem);
      }
      broadcast('event', [ackRes.event]);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, ...ackRes });
      return;
    }

    if (req.method === 'GET' && path.startsWith('/api/prototype-reviews/')) {
      const rest = path.slice('/api/prototype-reviews/'.length);
      const viewMarker = '/view/';
      const idx = rest.indexOf(viewMarker);
      if (idx > 0) {
        let reviewId: string;
        try {
          reviewId = decodeURIComponent(rest.slice(0, idx));
        } catch {
          throw new HttpError(400, 'invalid_prototype_id');
        }
        const relAsset = rest.slice(idx + viewMarker.length);
        const review = repo.getPrototypeReview(reviewId);
        if (!review) {
          throw new HttpError(404, 'prototype_review_not_found');
        }
        // Resolve the registered HTML path: absolute path, project-relative path, or configured prototypeDirs path.
        let resolvedHtml: string | null = null;
        if (isAbsolute(review.filePath) && existsSync(review.filePath)) {
          resolvedHtml = review.filePath;
        } else {
          const fromRoot = resolve(repo.root, review.filePath);
          if (existsSync(fromRoot)) {
            resolvedHtml = fromRoot;
          } else {
            const cfg = repo.getProjectConfig();
            const { sources } = resolveConfiguredDiagramSources(
              repo.root,
              cfg,
              demoMode ? [packageDocsDir()] : [],
            );
            resolvedHtml = resolveDiagramFile(sources, review.filePath);
          }
        }
        if (!resolvedHtml) {
          throw new HttpError(404, 'prototype_file_not_found');
        }
        const target = resolveRegisteredPrototypeAsset(resolvedHtml, relAsset);
        if (!target) {
          throw new HttpError(404, 'prototype_asset_not_found');
        }
        const bytes = readFileSync(target);
        res.writeHead(200, {
          'Content-Type': mimeTypeForPreviewAsset(target),
          'Content-Length': bytes.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(bytes);
        return;
      }
    }

    if (req.method === 'GET' && path === '/api/reports') {
      const kind = urlObj.searchParams.get('kind') ?? undefined;
      const q = urlObj.searchParams.get('q') ?? undefined;
      const pageRaw = Number(urlObj.searchParams.get('page') ?? '1');
      const limitRaw = Number(urlObj.searchParams.get('limit') ?? '20');
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.trunc(pageRaw) : 1;
      const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(100, Math.trunc(limitRaw)) : 20;
      sendJson(res, 200, repo.listReportSummaries({ kind, q, page, limit }));
      return;
    }

    if (req.method === 'GET' && path.startsWith('/api/reports/')) {
      const rawId = path.slice('/api/reports/'.length);
      let id: string;
      try {
        id = decodeURIComponent(rawId);
      } catch {
        throw new HttpError(400, 'invalid_report_id');
      }
      if (!id) throw new HttpError(400, 'missing_report_id');
      const report = repo.getReport(id);
      if (!report) {
        throw new HttpError(404, 'report_not_found');
      }
      sendJson(res, 200, report);
      return;
    }

    if (req.method === 'GET' && path === '/api/diagrams') {
      const cfg = repo.getProjectConfig();
      const { sources, configured } = resolveConfiguredDiagramSources(
        repo.root,
        cfg,
        demoMode ? [packageDocsDir()] : [],
      );
      const rawCat = urlObj.searchParams.get('category');
      const category = rawCat === 'diagram' || rawCat === 'prototype' ? rawCat : 'all';
      const matchingSources = category === 'all' ? sources : sources.filter((s) => s.category === category);
      sendJson(res, 200, {
        items: listDiagrams(sources, { category }),
        sources: matchingSources.map((s) => ({
          id: s.id,
          label: s.label,
          path: s.configuredPath,
          category: s.category,
          exists: s.exists,
        })),
        configured,
      });
      return;
    }

    if (req.method === 'GET' && path.startsWith('/api/diagrams/file/')) {
      const name = path.slice('/api/diagrams/file/'.length);
      const cfg = repo.getProjectConfig();
      const { sources } = resolveConfiguredDiagramSources(
        repo.root,
        cfg,
        demoMode ? [packageDocsDir()] : [],
      );
      const file = resolveDiagramFile(sources, name);
      if (!file) {
        throw new HttpError(404, 'not_found');
      }
      const bytes = readFileSync(file);
      res.writeHead(200, {
        'Content-Type': mimeTypeForPreviewAsset(file),
        'Content-Length': bytes.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(bytes);
      return;
    }

    if (req.method === 'POST' && path === '/api/diagrams/render') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new HttpError(400, 'missing_diagram_name');
      sendJson(res, 200, { ok: true, name, message: 'Diagram sources checked' });
      return;
    }

    if (req.method === 'GET' && path === '/api/git') {
      const cfg = repo.getProjectConfig();
      const { repos: configuredRepos, configured } = resolveConfiguredGitRepos(repo.root, cfg);
      const repoSummaries = configuredRepos.map((r) => inspectGitRepoSummary(r.id, r.label, r.path));
      const requestedId = urlObj.searchParams.get('repo')?.trim() || '';
      const selected =
        (requestedId ? configuredRepos.find((r) => r.id === requestedId || r.label === requestedId) : null) ??
        configuredRepos.find((r, idx) => repoSummaries[idx]?.valid) ??
        configuredRepos[0];

      const rawGraph = selected ? readGitGraph(selected.path, selected.label) : null;
      const graph = rawGraph
        ? {
            ...rawGraph,
            repoId: selected.id,
            repos: repoSummaries,
            configured,
          }
        : demoMode
          ? {
              ...createDemoGitGraph(),
              repoId: 'main',
              repos: [{ id: 'main', name: 'main', path: repo.root, valid: true }],
              configured: false,
            }
          : {
              repo: selected?.label ?? 'main',
              repoId: selected?.id ?? 'main',
              repos: repoSummaries,
              configured,
              main: null,
              refs: [],
              commits: [],
              worktrees: [],
              generatedAt: Math.round(Date.now() / 1000),
            };
      sendJson(res, 200, graph);
      return;
    }

    if (req.method === 'GET' && path === '/api/git/show') {
      const sha = urlObj.searchParams.get('sha') ?? '';
      const requestedId = urlObj.searchParams.get('repo')?.trim() || '';
      const cfg = repo.getProjectConfig();
      const { repos: configuredRepos } = resolveConfiguredGitRepos(repo.root, cfg);
      const selected =
        (requestedId ? configuredRepos.find((r) => r.id === requestedId || r.label === requestedId) : null) ??
        configuredRepos[0];
      const targetDir = selected?.path ?? repo.root;
      const detail =
        readGitCommitFiles(targetDir, sha) ??
        (demoMode && /^[0-9a-f]{7,40}$/i.test(sha) ? createDemoCommitDetail(sha) : null);
      if (!detail) {
        throw new HttpError(404, 'commit_not_found');
      }
      sendJson(res, 200, detail);
      return;
    }

    if (req.method === 'POST' && path === '/api/plan/check') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const rowId = typeof body.rowId === 'string' ? body.rowId.trim() : '';
      if (!rowId) throw new HttpError(400, 'missing_row_id');
      const checked = Boolean(body.checked);
      const who = typeof body.who === 'string' && body.who.trim() ? body.who.trim() : 'user';
      const check = repo.setPlanCheck(rowId, checked, who);
      repo.updatePlanItemStatus(rowId, checked ? 'done' : 'open');
      if (!demoMode && existsSync(join(repo.root, 'docs', PLAN_DOC_FILENAME))) {
        syncPlanToRepoDocs(repo);
      }
      repo.recordEvent({
        ts: check.at,
        who,
        kind: 'note',
        text: `${checked ? 'Checked' : 'Unchecked'} alignment item ${rowId}`,
      });
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, check });
      return;
    }

    if (req.method === 'POST' && path === '/api/sync') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const direction = body.direction === 'to_docs' || body.direction === 'from_docs' ? body.direction : 'both';
      const docsDir = typeof body.docsDir === 'string' && body.docsDir.trim()
        ? resolve(repo.root, body.docsDir)
        : join(repo.root, 'docs');
      if (direction === 'to_docs') {
        const toDocs = syncPlanToRepoDocs(repo, docsDir);
        broadcast('state', buildFullPayload());
        sendJson(res, 200, { ok: true, direction, toDocs });
        return;
      }
      if (direction === 'from_docs') {
        const fromDocs = syncRepoDocsToHub(repo, docsDir);
        broadcast('state', buildFullPayload());
        sendJson(res, 200, { ok: true, direction, fromDocs });
        return;
      }
      const fromDocs = syncRepoDocsToHub(repo, docsDir);
      const toDocs = syncPlanToRepoDocs(repo, docsDir);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, direction, fromDocs, toDocs });
      return;
    }

    if (req.method === 'POST' && path === '/api/hub/current') {
      const body = (await readJsonBody(req)) as Record<string, unknown>;
      const current = body.current === 'deputy' ? 'deputy' : body.current === 'lead' ? 'lead' : null;
      if (!current) throw new HttpError(400, 'invalid_controller');
      repo.setActiveController(current);
      broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, current });
      return;
    }

    if (req.method === 'POST' && path === '/api/import') {
      const body = (await readJsonBody(req, 2 * 1024 * 1024)) as Record<string, unknown>;
      const summary = applyImportBundle(repo, body.bundle, { dryRun: Boolean(body.dryRun) });
      if (!body.dryRun) broadcast('state', buildFullPayload());
      sendJson(res, 200, { ok: true, summary });
      return;
    }

    if (path.startsWith('/api/')) {
      throw new HttpError(404, 'not_found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'method_not_allowed');
    }
    serveStaticFile(webDir, path, req, res);
  }

  let actualPort: number;
  try {
    actualPort = await bindServerPort(server, requestedPort, Boolean(options.strictPort));
  } catch (error) {
    repo.close();
    throw error;
  }
  const url = `http://127.0.0.1:${actualPort}`;

  if (!demoMode) {
    deputy = new DeputyWatcher({
      repo,
      intervalMs: deputyIntervalMs,
      env,
      adapterResolver: options.adapter === undefined ? undefined : () => options.adapter ?? null,
      triageHook: options.deputyTriageHook ?? null,
      replyEndpoint: `http://127.0.0.1:${actualPort}/api/verify`,
      onPulse: (pulse) => {
        broadcast('deputy', pulse);
        if (pulse.lastActions.length > 0) {
          broadcast('state', buildFullPayload());
        }
      },
    });
    if (deputyIntervalMs > 0) {
      deputy.start();
    }
  }

  const heartbeatTimer = setInterval(() => {
    broadcast('heartbeat', { ts: Date.now() / 1000 });
  }, 15000);
  heartbeatTimer.unref();

  let lastDataVersion = repo.getDataVersion();
  const dbSyncMs = options.dbSyncIntervalMs ?? (demoMode ? 0 : 1000);
  let dbSyncTimer: NodeJS.Timeout | null = null;
  if (dbSyncMs > 0 && !demoMode) {
    dbSyncTimer = setInterval(() => {
      try {
        const currentVer = repo.getDataVersion();
        if (currentVer !== lastDataVersion) {
          lastDataVersion = currentVer;
          wakeDeputyIfEnabled();
          if (sseClients.size > 0) {
            broadcast('state', buildFullPayload());
          }
        }
      } catch {
        // Ignore transient SQLite lock/shutdown errors in WAL watcher.
      }
    }, dbSyncMs);
    dbSyncTimer.unref();
  }

  const watchdogMs = options.watchdogIntervalMs ?? 3000;
  let watchdogTimer: NodeJS.Timeout | null = null;
  let serverClosed = false;
  const runWatchdogTick = async () => {
    if (serverClosed) return;
    try {
      repo.syncMemberRoutingFromConfig();
      const project = repo.getProject();
      const team = repo.getTeam();
      const adapter = options.adapter === undefined ? selectRuntime(project.runtime, env) : options.adapter;
      if (team.orchestrator) {
        const allMembers = [team.orchestrator, ...team.agents];
        const adaptersToPoll = new Set<RuntimeAdapter>();
        if (adapter) adaptersToPoll.add(adapter);
        if (options.adapter === undefined && allMembers.some((m) => m.runtime === 'headless')) {
          const shared = getSharedHeadlessAdapter();
          shared.hydrateFromTeam(team, canonicalRoot, env);
          adaptersToPoll.add(shared);
        }
        if (adaptersToPoll.size > 0) {
          const byId = new Map<string, RuntimePane>();
          for (const ad of adaptersToPoll) {
            const list = await ad.listPanes(env);
            for (const p of list) byId.set(p.paneId, p);
          }
          if (serverClosed) return;
          lastRuntimePollAt = Date.now() / 1000;
          const snaps: PaneSnapshot[] = allMembers.map((m) => {
            const p = m.pane ? byId.get(m.pane) : undefined;
            const liveKind = normalizeAgentKind(p?.agent) ?? m.kind;
            return {
              name: m.name,
              paneId: m.pane,
              runtime: m.runtime,
              kind: liveKind,
              status: p ? p.status : m.pane ? 'unknown' : 'idle',
              interrupted: m.pane && !p ? `Pane ${m.pane} missing` : null,
              since: lastRuntimePollAt,
              lastHeartbeatAt: lastRuntimePollAt!,
              lastActivityAt: p?.lastActivityAt ?? null,
            };
          });
          repo.upsertPaneSnapshots(snaps);

          const orchStatus = snaps.find((s) => s.name === team.orchestrator!.name)?.status ?? 'idle';
          if (!wakeState || wakeState.orchestratorName !== team.orchestrator.name || wakeState.lang !== project.lang) {
            const cur = repo.readLatestEvents(1);
            wakeState = {
              after: cur.latestN,
              pending: [],
              orchestratorName: team.orchestrator.name,
              lang: project.lang,
            };
          }
          const fresh = repo.readEvents(wakeState.after, 200);
          const ticked = tickWake(wakeState, { events: fresh.items, status: orchStatus });
          wakeState = ticked.state;
          if (ticked.send && repo.isAutoDispatchEnabled()) {
            const notifyTarget = adapter ?? adaptersToPoll.values().next().value;
            if (notifyTarget) {
              await notifyTarget.notify('TYPEPOINT-TMPA', ticked.send, env);
            }
          }
          if (!serverClosed) {
            broadcast('panes', buildFullPayload());
          }
        }
      }
    } catch {
      // Watchdog never crashes server; freshness indicator surfaces runtime errors honestly.
    }
  };
  if (watchdogMs > 0 && !demoMode) {
    void runWatchdogTick();
    watchdogTimer = setInterval(() => {
      void runWatchdogTick();
    }, watchdogMs);
    watchdogTimer.unref();
  }

  return {
    server,
    repo,
    deputy,
    token,
    port: actualPort,
    url,
    broadcast,
    async close() {
      serverClosed = true;
      deputy?.stop();
      for (const child of activeResponders) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      activeResponders.clear();
      clearInterval(heartbeatTimer);
      if (dbSyncTimer) clearInterval(dbSyncTimer);
      if (watchdogTimer) clearInterval(watchdogTimer);
      for (const client of sseClients) {
        client.end();
      }
      sseClients.clear();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      repo.close();
    },
  };
}
