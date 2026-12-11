/** Metrics and client error reports (TZ-33, PLAN §15.3). */
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import { buildApp, scrubTokens } from '../src/http/app';
import { Metrics } from '../src/metrics';
import { createServer } from '../src/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

const ORIGIN = 'http://localhost:5173';
const env = { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN };
let t: TestDb;

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
});
afterAll(async () => {
  if (!hasTestDb) return;
  await t.drop();
});

/** Value of a metric line (`name{labels} value`) in Prometheus text. */
function metric(text: string, line: string): number | undefined {
  const found = text.split('\n').find((l) => l.startsWith(`${line} `));
  return found === undefined ? undefined : Number(found.slice(line.length + 1));
}

describe.skipIf(!hasTestDb)('GET /metrics', () => {
  it('counts connections, boards, ops and latencies of the sync path', async () => {
    const server = await createServer({ db: t.db, env }, { gc: false });
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const url = `ws://127.0.0.1:${String((server.app.server.address() as AddressInfo).port)}/ws`;
    const b = await createBoard(t.db, 'metrics');
    const alice = await TestClient.connect(url, 'alice');
    const bob = await TestClient.connect(url, 'bob');
    for (const c of [alice, bob]) {
      const welcome = c.next('welcome');
      c.hello(b.id, b.editToken);
      await welcome;
    }
    alice.doc.create('rect', { x: 0, y: 0, w: 1, h: 1 });
    alice.doc.create('rect', { x: 1, y: 0, w: 1, h: 1 });
    const relayed = bob.next('ops');
    await alice.push();
    await relayed;
    bob.send({ type: 'ops', ops: [] }); // fine, nothing new
    const bad = bob.next('error');
    bob.send({ type: 'hello' }); // INVALID_MESSAGE
    await bad;

    const res = await server.app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    const text = res.body;
    expect(metric(text, 'trazo_ws_connections')).toBeGreaterThanOrEqual(1);
    expect(metric(text, 'trazo_boards_loaded')).toBe(1);
    expect(metric(text, 'trazo_ops_received_total')).toBe(2);
    expect(metric(text, 'trazo_ops_sent_total')).toBe(2); // broadcast to Bob
    expect(metric(text, 'trazo_persist_seconds_count')).toBeGreaterThanOrEqual(1);
    expect(metric(text, 'trazo_apply_seconds_count')).toBeGreaterThanOrEqual(1);
    expect(metric(text, 'trazo_sync_errors_total{code="INVALID_MESSAGE"}')).toBe(1);
    expect(text).toContain('trazo_process_cpu_seconds_total'); // Node defaults
    alice.close();
    bob.close();
    await server.app.close();
  });

  it('asks for the bearer token when one is configured, and can be turned off', async () => {
    const metrics = new Metrics({ defaults: false });
    const token = 'm'.repeat(32);
    const app = await buildApp({ db: t.db, env, metrics, metricsAccess: { token } });
    expect((await app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    const wrong = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${'x'.repeat(32)}` },
    });
    expect(wrong.statusCode).toBe(401);
    const ok = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(ok.statusCode).toBe(200);
    const off = await buildApp({ db: t.db, env, metrics, metricsAccess: 'off' });
    expect((await off.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(404);
    await Promise.all([app.close(), off.close()]);
  });
});

describe.skipIf(!hasTestDb)('POST /api/client-errors', () => {
  it('logs reports without tokens, counts them and limits them per address', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const metrics = new Metrics({ defaults: false });
    const app = await buildApp({
      db: t.db,
      env,
      metrics,
      logger: { level: 'warn', stream },
      clientErrors: { perSecond: 1 / 60, burst: 2 },
    });
    const report = (payload: unknown) =>
      app.inject({ method: 'POST', url: '/api/client-errors', payload: payload as object });

    const sent = await report({
      message: 'TypeError: x is undefined',
      stack: 'at f (https://app.test/b/abc#edit=SECRET123)',
      url: 'https://app.test/b/abc#view=SECRET456',
      release: 'abc123',
    });
    expect(sent.statusCode).toBe(204);
    const logged = lines.join('');
    expect(logged).toContain('TypeError: x is undefined');
    expect(logged).toContain('"release":"abc123"');
    expect(logged).not.toContain('SECRET');

    expect((await report({ nope: true })).statusCode).toBe(400);
    expect((await report({ message: 'again' })).statusCode).toBe(429);
    const text = await metrics.registry.metrics();
    expect(metric(text, 'trazo_client_errors_total')).toBe(1);
    expect(metric(text, 'trazo_rate_limited_total{kind="client_errors"}')).toBe(1);
    await app.close();
  });

  it('scrubs edit and view tokens from any text', () => {
    expect(scrubTokens('/b/x#edit=abc-_1 and /b/y#view=Zz9')).toBe('/b/x#edit=… and /b/y#view=…');
  });
});
