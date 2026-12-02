import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { NotificationSinkConfig } from '../types.js';
import type { RuntimeAdapter } from '../runtime/adapter.js';

const execute = promisify(execFile);

export interface NotificationPayload {
  source: 'typepoint-tmpa';
  kind: 'verify' | 'decision' | 'blocked' | 'deliver' | 'alert';
  project: string;
  taskId: number | null;
  verifyId: number | null;
  title: string;
  summary: string;
  urgency: 'normal' | 'high';
  replyEndpoint: string | null;
  ts: number;
}

export interface DispatchReport {
  delivered: string[];
  errors: Array<{ sink: string; message: string }>;
}

export async function dispatchNotification(
  payload: NotificationPayload,
  config: NotificationSinkConfig,
  options: {
    adapter?: RuntimeAdapter | null;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<DispatchReport> {
  const delivered: string[] = [];
  const errors: Array<{ sink: string; message: string }> = [];

  if (config.runtime !== false && options.adapter) {
    try {
      await options.adapter.notify(payload.title, payload.summary, options.env);
      delivered.push(`runtime:${options.adapter.kind}`);
    } catch (error) {
      errors.push({ sink: `runtime:${options.adapter.kind}`, message: (error as Error).message });
    }
  }

  if (config.desktop) {
    try {
      if (process.platform === 'darwin') {
        const script = `display notification ${JSON.stringify(payload.summary)} with title ${JSON.stringify(payload.title)}`;
        await execute('osascript', ['-e', script], { timeout: 5000 });
        delivered.push('desktop:macos');
      } else if (process.platform === 'linux') {
        await execute('notify-send', [payload.title, payload.summary], { timeout: 5000 });
        delivered.push('desktop:linux');
      }
    } catch (error) {
      errors.push({ sink: 'desktop', message: (error as Error).message });
    }
  }

  if (config.webhookUrl) {
    const fetchFn = options.fetchImpl ?? fetch;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-TMPA-Source': 'typepoint-tmpa',
      };
      if (config.webhookToken) {
        headers.Authorization = `Bearer ${config.webhookToken}`;
      }
      const res = await fetchFn(config.webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      delivered.push('webhook');
    } catch (error) {
      errors.push({ sink: 'webhook', message: (error as Error).message });
    }
  }

  return { delivered, errors };
}
