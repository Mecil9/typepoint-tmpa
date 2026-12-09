import type { DiagramItem, GitGraphPayload, InboxSource, OrchestratorInboxItem, PlanCheckRecord } from '../../src/types.js';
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

  connectSse(
    onState: (payload: DashboardPayload) => void,
    onEvent: (events: DashboardPayload['events']) => void,
    onInbox?: (item: OrchestratorInboxItem) => void,
  ): () => void {
    const es = new EventSource('/api/stream');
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
      const tRes = await fetch('/api/token', { cache: 'no-store' });
      this.token = ((await tRes.json()) as { token: string }).token;
    }
    const res = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TMPA-Token': this.token,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  submitVerify(id: number, decision: 'pass' | 'reject' | 'skip', note?: string) {
    return this.postJson('/api/verify', { id, decision, note });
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

  async fetchDiagrams(): Promise<DiagramItem[]> {
    const res = await fetch('/api/diagrams', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: DiagramItem[] };
    return data.items ?? [];
  }

  rerenderDiagram(name: string) {
    return this.postJson<{ ok: boolean; name: string; message?: string }>('/api/diagrams/render', { name });
  }

  async fetchGitGraph(): Promise<GitGraphPayload | null> {
    const res = await fetch('/api/git', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as GitGraphPayload;
  }

  async fetchGitCommit(sha: string): Promise<GitCommitDetail | null> {
    const res = await fetch(`/api/git/show?sha=${encodeURIComponent(sha)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as GitCommitDetail;
  }
}
