import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HubRepository } from '../src/db/repository.js';
import { startDemoSimulator } from '../src/demo/simulator.js';
import { RANDOM_PORT_MAX, RANDOM_PORT_MIN, startTmpaServer } from '../src/server/http.js';

describe('HTTP + SSE server & demo simulator', () => {
  it('enforces Host/Origin/Token security, broadcasts SSE events, and handles verify & upload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmpa-srv-'));
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    const repo = HubRepository.init(dir, { name: 'srv-test', verifyMode: 'human' });
    repo.upsertTeam({
      orchestrator: {
        name: 'lead',
        role: 'Orchestrator',
        kind: 'claude',
        runtime: 'mcp',
        model: null,
        permission: 'default',
        review: false,
        pane: null,
        session: null,
        createdBy: 'user',
      },
      agents: [
        {
          name: 'fe',
          role: 'developer',
          kind: 'codex',
          runtime: 'mcp',
          model: null,
          permission: 'default',
          review: false,
          pane: null,
          session: null,
          createdBy: 'tmpa',
        },
      ],
    });
    repo.addTask('Test SSE flow');
    repo.close();

    const srv = await startTmpaServer(dir, { port: 0, webDir, watchdogIntervalMs: 0 });
    try {
      // Static serve & health
      const htmlRes = await fetch(`${srv.url}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(await htmlRes.text(), /OK/);

      const healthRes = await fetch(`${srv.url}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(((await healthRes.json()) as { ok: boolean }).ok, true);

      // Token rejection
      const badPost = await fetch(`${srv.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-TMPA-Token': 'wrong' },
        body: JSON.stringify({ who: 'user', text: 'hi' }),
      });
      assert.equal(badPost.status, 403);

      // Connect SSE stream and capture initial snapshot + subsequent update
      const abort = new AbortController();
      const sseRes = await fetch(`${srv.url}/api/stream`, { signal: abort.signal });
      assert.equal(sseRes.status, 200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let sseText = '';
      while (!sseText.includes('event: state')) {
        const { value, done } = await reader.read();
        if (done) break;
        sseText += decoder.decode(value, { stream: true });
      }
      assert.match(sseText, /event: state/);

      // Drive task through verify and submit via POST /api/verify
      const headers = { 'Content-Type': 'application/json', 'X-TMPA-Token': srv.token };
      await fetch(`${srv.url}/api/event`, { method: 'POST', headers, body: JSON.stringify({ who: 'lead', kind: 'dispatch', to: 'fe', task: 1, text: 'go' }) });
      await fetch(`${srv.url}/api/event`, { method: 'POST', headers, body: JSON.stringify({ who: 'fe', kind: 'start', task: 1, text: 'start' }) });
      await fetch(`${srv.url}/api/event`, { method: 'POST', headers, body: JSON.stringify({ who: 'fe', kind: 'deliver', task: 1, text: 'done' }) });
      await fetch(`${srv.url}/api/event`, { method: 'POST', headers, body: JSON.stringify({ who: 'lead', kind: 'accept', task: 1, text: 'ok' }) });

      const vqRes = await fetch(`${srv.url}/api/verify`);
      const vq = (await vqRes.json()) as { items: Array<{ id: number; status: string }> };
      assert.equal(vq.items[0].status, 'pending');

      const vSubmit = await fetch(`${srv.url}/api/verify`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: vq.items[0].id, decision: 'pass', note: 'looks solid' }),
      });
      assert.equal(vSubmit.status, 200);

      // Upload small PNG attachment
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const upRes = await fetch(`${srv.url}/api/chat/upload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ mime: 'image/png', data: pngBytes.toString('base64') }),
      });
      assert.equal(upRes.status, 200);
      const uploaded = (await upRes.json()) as { url: string };
      const imgRes = await fetch(`${srv.url}${uploaded.url}`);
      assert.equal(imgRes.status, 200);

      // Ensure SSE received event frames
      const nextChunk = await reader.read();
      sseText += decoder.decode(nextChunk.value ?? new Uint8Array(), { stream: false });
      assert.match(sseText, /event: event/);
      abort.abort();
    } finally {
      await srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts demo simulator cleanly and serves populated state', async () => {
    const demo = await startDemoSimulator({ port: 0, tickMs: 60000 });
    try {
      const stateRes = await fetch(`${demo.handle.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const data = (await stateRes.json()) as {
        demo: boolean;
        tasks: { tasks: unknown[] };
        verifyQueue: unknown[];
      };
      assert.equal(data.demo, true);
      assert.ok(data.tasks.tasks.length >= 5);
      assert.ok(data.verifyQueue.length >= 2);
    } finally {
      await demo.stop();
    }
  });

  it('allocates distinct random 5-digit ports for multiple projects and falls back on collision', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'tmpa-multi-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'tmpa-multi-b-'));
    const dirC = mkdtempSync(join(tmpdir(), 'tmpa-multi-c-'));
    const webDir = join(dirA, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>OK</body></html>', 'utf8');

    HubRepository.init(dirA, { name: 'proj-a', verifyMode: 'human' }).close();
    HubRepository.init(dirB, { name: 'proj-b', verifyMode: 'human' }).close();
    HubRepository.init(dirC, { name: 'proj-c', verifyMode: 'human' }).close();

    const srvA = await startTmpaServer(dirA, { webDir, watchdogIntervalMs: 0, deputyIntervalMs: 0 });
    const srvB = await startTmpaServer(dirB, { webDir, watchdogIntervalMs: 0, deputyIntervalMs: 0 });
    let srvC: Awaited<ReturnType<typeof startTmpaServer>> | null = null;

    try {
      assert.ok(srvA.port >= RANDOM_PORT_MIN && srvA.port <= RANDOM_PORT_MAX, `Expected 5-digit random port, got ${srvA.port}`);
      assert.ok(srvB.port >= RANDOM_PORT_MIN && srvB.port <= RANDOM_PORT_MAX, `Expected 5-digit random port, got ${srvB.port}`);
      assert.notEqual(srvA.port, srvB.port);

      const healthA = (await (await fetch(`${srvA.url}/api/health`)).json()) as { ok: boolean; root: string };
      const healthB = (await (await fetch(`${srvB.url}/api/health`)).json()) as { ok: boolean; root: string };
      assert.equal(healthA.ok, true);
      assert.equal(healthB.ok, true);
      assert.equal(healthA.root, realpathSync(dirA));
      assert.equal(healthB.root, realpathSync(dirB));

      // Collision without strictPort automatically falls back to another random 5-digit port.
      srvC = await startTmpaServer(dirC, { port: srvA.port, webDir, watchdogIntervalMs: 0, deputyIntervalMs: 0 });
      assert.notEqual(srvC.port, srvA.port);
      assert.notEqual(srvC.port, srvB.port);
      assert.ok(srvC.port >= RANDOM_PORT_MIN && srvC.port <= RANDOM_PORT_MAX, `Expected fallback 5-digit port, got ${srvC.port}`);

      // Collision with strictPort rejects with EADDRINUSE.
      await assert.rejects(
        () => startTmpaServer(dirC, { port: srvA.port, strictPort: true, webDir, watchdogIntervalMs: 0, deputyIntervalMs: 0 }),
        (err: NodeJS.ErrnoException) => err.code === 'EADDRINUSE',
      );
    } finally {
      await Promise.all([
        srvA.close(),
        srvB.close(),
        srvC ? srvC.close() : Promise.resolve(),
      ]);
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
      rmSync(dirC, { recursive: true, force: true });
    }
  });
});
