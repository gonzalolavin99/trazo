/** Rate limits, view-only enforcement and security headers (TZ-25, PLAN §10). */
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import { buildApp } from '../src/http/app';
import type { ConnectionRates } from '../src/limits';
import type { IncomingMessage } from 'node:http';
import { LIMITS } from '@trazo/protocol';
import {
  ConnectionCounter,
  DEFAULT_CONNECTION_RATES,
  KeyedLimiter,
  TokenBucket,
  clientIp,
} from '../src/limits';
import type { TrazoServer } from '../src/server';
import { createServer } from '../src/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

const ORIGIN = 'http://localhost:5173';
const env = { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN };

describe('TokenBucket', () => {
  it('lets a burst through, then makes the caller wait, then refuses', () => {
    const b = new TokenBucket({ perSecond: 10, burst: 5 }, 0);
    for (let i = 0; i < 5; i++) expect(b.take(1, 0, 1000)).toBe(0);
    expect(b.take(1, 0, 1000)).toBe(100); // one token in debt = 100 ms
    expect(b.take(5, 0, 1000)).toBe(600);
    expect(b.take(5, 0, 1000)).toBeUndefined(); // would need 1100 ms
    expect(b.take(4, 0, 1000)).toBe(1000); // a refusal took nothing
  });

  it('refills over time up to the burst size', () => {
    const b = new TokenBucket({ perSecond: 10, burst: 5 }, 0);
    expect(b.take(5, 0)).toBe(0);
    expect(b.take(1, 0)).toBeUndefined();
    expect(b.take(1, 100)).toBe(0);
    expect(b.isFull(10_000)).toBe(true);
    expect(b.take(6, 10_000)).toBeUndefined();
  });
});

describe('KeyedLimiter', () => {
  it('limits each key on its own and sweeps idle keys', () => {
    const l = new KeyedLimiter({ perSecond: 1, burst: 2 }, 2);
    expect([l.take('a', 0), l.take('a', 0), l.take('a', 0)]).toEqual([true, true, false]);
    expect(l.take('b', 0)).toBe(true);
    expect(l.take('a', 1000)).toBe(true);
    // At capacity: full (idle) buckets are dropped first, then the oldest.
    expect(l.take('c', 60_000)).toBe(true);
    expect(l.size).toBeLessThanOrEqual(2);
  });
});

describe('clientIp', () => {
  const req = (xff?: string) =>
    ({
      headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
      socket: { remoteAddress: '10.0.0.9' },
    }) as unknown as IncomingMessage;

  it('trusts no header, the n-th entry from the right, or (forgeable) the first one', () => {
    expect(clientIp(req('6.6.6.6, 1.2.3.4'), false)).toBe('10.0.0.9');
    // One proxy: it appended the real client on the right; the client wrote the rest.
    expect(clientIp(req('6.6.6.6, 1.2.3.4'), 1)).toBe('1.2.3.4');
    expect(clientIp(req('6.6.6.6, 1.2.3.4, 172.16.0.1'), 2)).toBe('1.2.3.4');
    expect(clientIp(req('1.2.3.4'), 3)).toBe('1.2.3.4');
    expect(clientIp(req('6.6.6.6, 1.2.3.4'), true)).toBe('6.6.6.6');
    expect(clientIp(req(), 1)).toBe('10.0.0.9');
  });
});

describe('default connection rates', () => {
  it('let a full message through within the allowed delay, even with the burst spent', () => {
    const { ops, bytes, messages, maxDelayMs } = DEFAULT_CONNECTION_RATES;
    expect((LIMITS.maxOpsPerMessage / ops.perSecond) * 1000).toBeLessThan(maxDelayMs);
    expect((LIMITS.maxMessageBytes / bytes.perSecond) * 1000).toBeLessThan(maxDelayMs);
    expect((1 / messages.perSecond) * 1000).toBeLessThan(maxDelayMs);
    expect(ops.burst).toBeGreaterThanOrEqual(LIMITS.maxOpsPerMessage);
  });
});

describe('ConnectionCounter', () => {
  it('counts per key up to the maximum', () => {
    const c = new ConnectionCounter(2);
    expect([c.acquire('ip'), c.acquire('ip'), c.acquire('ip')]).toEqual([true, true, false]);
    c.release('ip');
    expect(c.acquire('ip')).toBe(true);
    c.release('ip');
    c.release('ip');
    expect(c.count('ip')).toBe(0);
  });
});

let t: TestDb;
beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
});
afterAll(async () => {
  if (!hasTestDb) return;
  await t.drop();
});

describe.skipIf(!hasTestDb)('sync endpoint limits', () => {
  let server: TrazoServer | undefined;
  let url = '';
  const clients: TestClient[] = [];

  async function start(rates: ConnectionRates | false, maxConnectionsPerIp = 32) {
    server = await createServer({ db: t.db, env }, { rates, maxConnectionsPerIp, gc: false });
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    url = `ws://127.0.0.1:${(server.app.server.address() as AddressInfo).port}/ws`;
  }

  async function join(replicaId: string, token: 'edit' | 'view' = 'edit') {
    const b = await createBoard(t.db, 'limits');
    const c = await TestClient.connect(url, replicaId);
    clients.push(c);
    const welcome = c.next('welcome');
    c.hello(b.id, token === 'edit' ? b.editToken : b.viewToken);
    await welcome;
    return { c, board: b };
  }

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await server?.app.close();
    server = undefined;
  });

  const loose = { perSecond: 1e9, burst: 1e9 };

  it('throttles a short burst instead of refusing it', async () => {
    await start({
      messages: { perSecond: 50, burst: 2 },
      bytes: loose,
      ops: loose,
      maxDelayMs: 1000,
    });
    const { c } = await join('alice');
    const started = Date.now();
    for (let i = 0; i < 10; i++) c.send({ type: 'ping', t: i });
    await c.until(() => c.received.filter((m) => m.type === 'pong').length === 10);
    // 9 messages over a burst of 2 (hello included) at 50/s ≈ 180 ms.
    expect(Date.now() - started).toBeGreaterThanOrEqual(120);
    expect(c.received.some((m) => m.type === 'error')).toBe(false);
  });

  it('refuses a flood with a retryable RATE_LIMIT and closes the connection', async () => {
    await start({
      messages: { perSecond: 10, burst: 5 },
      bytes: loose,
      ops: loose,
      maxDelayMs: 200,
    });
    const { c } = await join('alice');
    const error = c.next('error');
    for (let i = 0; i < 50; i++) c.send({ type: 'ping', t: i });
    expect(await error).toMatchObject({ code: 'RATE_LIMIT', retryable: true });
    expect(await c.closed).toMatchObject({ code: 4029 });
  });

  it('limits bytes per second', async () => {
    await start({
      messages: loose,
      bytes: { perSecond: 1000, burst: 2000 },
      ops: loose,
      maxDelayMs: 100,
    });
    const { c } = await join('alice');
    const error = c.next('error');
    c.send({ type: 'presence', draft: Array.from({ length: 500 }, (_, i) => [i, i]) });
    expect(await error).toMatchObject({ code: 'RATE_LIMIT' });
  });

  it('limits ops per second, counting each op of a message', async () => {
    await start({
      messages: loose,
      bytes: loose,
      ops: { perSecond: 10, burst: 20 },
      maxDelayMs: 500,
    });
    const { c } = await join('alice');
    for (let i = 0; i < 20; i++) c.doc.create('rect', { x: i, y: 0, w: 1, h: 1 });
    await c.push(); // exactly the burst
    for (let i = 0; i < 20; i++) c.doc.create('rect', { x: i, y: 1, w: 1, h: 1 });
    const error = c.next('error');
    c.send({ type: 'ops', ops: c.doc.opsSince({ alice: 20 }) });
    expect(await error).toMatchObject({ code: 'RATE_LIMIT' });
  });

  it('caps concurrent connections per client address', async () => {
    await start(false, 2);
    const a = await TestClient.connect(url, 'a');
    const b = await TestClient.connect(url, 'b');
    clients.push(a, b);
    await expect(TestClient.connect(url, 'c')).rejects.toThrow(/429/);
    a.close();
    await a.closed;
    await new Promise((r) => setTimeout(r, 50));
    clients.push(await TestClient.connect(url, 'd'));
  });

  it('keeps viewers read-only and strips editing presence from them', async () => {
    await start(false);
    const { c: editor, board } = await join('editor');
    const viewer = await TestClient.connect(url, 'viewer');
    clients.push(viewer);
    const welcome = viewer.next('welcome');
    viewer.hello(board.id, board.viewToken);
    expect(await welcome).toMatchObject({ role: 'view' });

    const presence = editor.next('presence');
    viewer.send({ type: 'presence', cursor: { x: 1, y: 2 }, typing: '1@editor', draft: [[0, 0]] });
    const relayed = await presence;
    expect(relayed).toMatchObject({ replicaId: 'viewer', cursor: { x: 1, y: 2 } });
    expect(relayed).not.toHaveProperty('typing');
    expect(relayed).not.toHaveProperty('draft');

    viewer.doc.create('rect', { x: 0, y: 0, w: 1, h: 1 });
    const error = viewer.next('error');
    viewer.send({ type: 'ops', ops: viewer.doc.opsSince({}) });
    expect(await error).toMatchObject({ code: 'READ_ONLY', retryable: false });
    expect(editor.doc.shapeIds()).toHaveLength(0);
  });
});

describe.skipIf(!hasTestDb)('HTTP limits and headers', () => {
  it('limits board creation per client address with 429 and Retry-After', async () => {
    const app = await buildApp({
      db: t.db,
      env,
      boardCreation: { perSecond: 1 / 60, burst: 2 },
    });
    const create = (ip: string) =>
      app.inject({ method: 'POST', url: '/api/boards', payload: {}, remoteAddress: ip });
    expect((await create('10.0.0.1')).statusCode).toBe(201);
    expect((await create('10.0.0.1')).statusCode).toBe(201);
    const limited = await create('10.0.0.1');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMIT' } });
    expect((await create('10.0.0.2')).statusCode).toBe(201);
    await app.close();
  });

  it('uses the forwarded client address only behind a trusted proxy', async () => {
    const app = await buildApp({
      db: t.db,
      env,
      trustProxy: true,
      boardCreation: { perSecond: 1 / 60, burst: 1 },
    });
    const create = (forwarded: string) =>
      app.inject({
        method: 'POST',
        url: '/api/boards',
        payload: {},
        headers: { 'x-forwarded-for': forwarded },
      });
    expect((await create('1.1.1.1')).statusCode).toBe(201);
    expect((await create('1.1.1.1')).statusCode).toBe(429);
    expect((await create('2.2.2.2')).statusCode).toBe(201);
    await app.close();
  });

  it('with a hop count, the client is the right-most forwarded address', async () => {
    const app = await buildApp({
      db: t.db,
      env,
      trustProxy: 1,
      boardCreation: { perSecond: 1 / 60, burst: 1 },
    });
    const create = (forwarded: string) =>
      app.inject({
        method: 'POST',
        url: '/api/boards',
        payload: {},
        headers: { 'x-forwarded-for': forwarded },
      });
    expect((await create('9.9.9.1, 1.1.1.1')).statusCode).toBe(201);
    // A forged left-most entry does not make a new client.
    expect((await create('9.9.9.2, 1.1.1.1')).statusCode).toBe(429);
    expect((await create('9.9.9.2, 2.2.2.2')).statusCode).toBe(201);
    await app.close();
  });

  it('sends a locked-down CSP, framing protection and HSTS when asked', async () => {
    const app = await buildApp({ db: t.db, env, hsts: true });
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.headers['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    const plain = await buildApp({ db: t.db, env });
    const res2 = await plain.inject({ method: 'GET', url: '/healthz' });
    expect(res2.headers['strict-transport-security']).toBeUndefined();
    await Promise.all([app.close(), plain.close()]);
  });
});
