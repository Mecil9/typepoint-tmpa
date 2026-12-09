import type {
  DiagramItem,
  DiagramSourceMeta,
  FieldTestCard,
  GitGraphPayload,
  InboxSource,
  IssueRecord,
  OrchestratorInboxItem,
  PlanCheckRecord,
  PrototypeBlockFeedback,
  PrototypeReview,
  PrototypeReviewStatus,
  ReportListResponse,
  ReportRecord,
} from '../../src/types.js';
import type { DashboardPayload } from './demoClient.js';

export interface GitCommitDetail {
  sha: string;
  author: string;
  date: string;
  subject: string;
  stat: string;
  files: string[];
}

export class TmpaApiClient {
  private token: string | null = null;

  async initSession(): Promise<{ payload: DashboardPayload; isStaticFallback: boolean }> {
    try {
      const [tokenRes, stateRes] = await Promise.all([
        fetch('/api/token', { cache: 'no-store' }),
        fetch('/api/state', { cache: 'no-store' }),
      ]);
      if (!tokenRes.ok || !stateRes.ok) {
        throw new Error('Backend unavailable');
      }
      const tokenData = (await tokenRes.json()) as { token: string };
      this.token = tokenData.token;
      const payload = (await stateRes.json()) as DashboardPayload;
      return { payload, isStaticFallback: false };
    } catch {
      const { createStaticDemoPayload } = await import('./demoClient.js');
      return { payload: createStaticDemoPayload(), isStaticFallback: true };
    }
  }

  private async refreshToken(): Promise<string> {
    const tRes = await fetch('/api/token', { cache: 'no-store' });
    if (!tRes.ok) {
      throw new Error(`HTTP ${tRes.status} (token)`);
    }
    const data = (await tRes.json()) as { token: string };
    this.token = data.token;
    return data.token;
  }

  connectSse(
    onState: (payload: DashboardPayload) => void,
    onEvent: (events: DashboardPayload['events']) => void,
    onInbox?: (item: OrchestratorInboxItem) => void,
  ): () => void {
    const es = new EventSource('/api/stream');
    // Refresh ephemeral X-TMPA-Token whenever SSE reconnects after a server restart.
    es.addEventListener('open', () => {
      void this.refreshToken().catch(() => {});
    });
    es.addEventListener('state', (evt) => {
      try {
        onState(JSON.parse((evt as MessageEvent).data) as DashboardPayload);
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('panes', (evt) => {
      try {
        onState(JSON.parse((evt as MessageEvent).data) as DashboardPayload);
      } catch {
        // Ignore parse error
      }
    });
    es.addEventListener('event', (evt) => {
      try {
        onEvent(JSON.parse((evt as MessageEvent).data) as DashboardPayload['events']);
      } catch {
        // Ignore parse error
      }
    });
    if (onInbox) {
      es.addEventListener('inbox', (evt) => {
        try {
          onInbox(JSON.parse((evt as MessageEvent).data) as OrchestratorInboxItem);
        } catch {
          // Ignore parse error
        }
      });
    }
    return () => es.close();
  }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    if (!this.token) {
      await this.refreshToken();
    }
    const send = (tok: string) =>
      fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-TMPA-Token': tok,
        },
        body: JSON.stringify(body),
      });

    let res = await send(this.token!);
    // Server restarts rotate the ephemeral token; refresh once and retry transparently.
    if (res.status === 403 || res.status === 401) {
      try {
        const freshToken = await this.refreshToken();
        res = await send(freshToken);
      } catch {
        // Keep original failure response if token refresh itself failed.
      }
    }
    if (!res.ok) {
      let detail = '';
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody?.error) detail = ` ${errBody.error}`;
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new Error(`HTTP ${res.status}${detail}`);
    }
    return (await res.json()) as T;
  }

  submitVerify(id: number, decision: 'pass' | 'reject' | 'skip', note?: string) {
    return this.postJson('/api/verify', { id, decision, note });
  }

  toggleFieldTestStep(id: string, stepIndex: number, checked: boolean, by = 'user') {
    return this.postJson<{ ok: boolean; card: FieldTestCard }>('/api/field-tests/step', {
      id,
      stepIndex,
      checked,
      by,
    });
  }

  submitFieldTestResult(id: string, decision: 'passed' | 'failed' | 'pending', note = '', by = 'user') {
    return this.postJson<{ ok: boolean; card: FieldTestCard }>('/api/field-tests/result', {
      id,
      decision,
      note,
      by,
    });
  }

  sendChat(
    text: string,
    attachments: unknown[] = [],
    to?: string,
    meta?: { source?: InboxSource; contextRef?: string | null; autoReply?: boolean },
  ) {
    return this.postJson('/api/chat', {
      who: 'user',
      to,
      text,
      attachments,
      ...(meta?.source ? { source: meta.source } : {}),
      ...(meta?.contextRef ? { contextRef: meta.contextRef } : {}),
      ...(meta?.autoReply ? { autoReply: true } : {}),
    });
  }

  uploadAttachment(mime: string, base64Data: string) {
    return this.postJson<{ id: string; mime: string; size: number; url: string }>('/api/chat/upload', {
      mime,
      data: base64Data,
    });
  }

  checkPlanRow(rowId: string, checked: boolean, who = 'user') {
    return this.postJson<{ ok: boolean; check: PlanCheckRecord }>('/api/plan/check', { rowId, checked, who });
  }

  setPlanGoal(goal: string) {
    return this.postJson<{ ok: boolean; goal: string }>('/api/plan/goal', { goal });
  }

  setActiveController(current: 'lead' | 'deputy') {
    return this.postJson<{ ok: boolean; current: 'lead' | 'deputy' }>('/api/hub/current', { current });
  }

  async fetchDiagrams(category?: 'diagram' | 'prototype'): Promise<{
    items: DiagramItem[];
    sources: DiagramSourceMeta[];
    configured: boolean;
  }> {
    const qs = category ? `?category=${encodeURIComponent(category)}` : '';
    const res = await fetch(`/api/diagrams${qs}`, { cache: 'no-store' });
    if (!res.ok) return { items: [], sources: [], configured: false };
    const data = (await res.json()) as {
      items?: DiagramItem[];
      sources?: DiagramSourceMeta[];
      configured?: boolean;
    };
    return {
      items: data.items ?? [],
      sources: data.sources ?? [],
      configured: Boolean(data.configured),
    };
  }

  rerenderDiagram(name: string) {
    return this.postJson<{ ok: boolean; name: string; message?: string }>('/api/diagrams/render', { name });
  }

  async fetchGitGraph(repoId?: string): Promise<GitGraphPayload | null> {
    const qs = repoId ? `?repo=${encodeURIComponent(repoId)}` : '';
    const res = await fetch(`/api/git${qs}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as GitGraphPayload;
  }

  async fetchGitCommit(sha: string, repoId?: string): Promise<GitCommitDetail | null> {
    const params = new URLSearchParams({ sha });
    if (repoId) params.set('repo', repoId);
    const res = await fetch(`/api/git/show?${params.toString()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as GitCommitDetail;
  }

  async fetchReports(options: {
    kind?: string;
    page?: number;
    limit?: number;
    q?: string;
  } = {}): Promise<ReportListResponse> {
    const params = new URLSearchParams();
    if (options.kind && options.kind !== 'all') params.set('kind', options.kind);
    if (options.page) params.set('page', String(options.page));
    if (options.limit) params.set('limit', String(options.limit));
    if (options.q?.trim()) params.set('q', options.q.trim());
    const qs = params.toString();
    const res = await fetch(`/api/reports${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
    if (!res.ok) {
      return { items: [], total: 0, page: 1, limit: options.limit ?? 20, totalPages: 1, countsByKind: {} };
    }
    return (await res.json()) as ReportListResponse;
  }

  async fetchReportDetail(id: string): Promise<ReportRecord | null> {
    const res = await fetch(`/api/reports/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as ReportRecord;
  }

  registerPrototypeReview(payload: {
    id?: string;
    title: string;
    author?: string;
    filePath: string;
    summary?: string;
    deliveredAt?: number;
  }) {
    return this.postJson<{ ok: boolean; review: PrototypeReview }>('/api/prototype-reviews', payload);
  }

  submitPrototypeReview(payload: {
    id: string;
    status: PrototypeReviewStatus;
    overallNote?: string;
    blockNotes?: PrototypeBlockFeedback[];
    reviewedBy?: string;
    registerIfMissing?: {
      title: string;
      author?: string;
      filePath: string;
      summary?: string;
      deliveredAt?: number;
    };
  }) {
    return this.postJson<{ ok: boolean; review: PrototypeReview }>('/api/prototype-reviews/review', payload);
  }

  closeIssue(payload: { id: string; note?: string; notifyTarget?: string | null; by?: string }) {
    return this.postJson<{ ok: boolean; issue: IssueRecord; inboxItem: OrchestratorInboxItem }>(
      '/api/issues/close',
      payload,
    );
  }
}
