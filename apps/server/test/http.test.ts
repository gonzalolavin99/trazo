import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/http/app';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

let t: TestDb;
let app: FastifyInstance;
const ORIGIN = 'http://localhost:5173';

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
  app = await buildApp({ db: t.db, env: { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN } });
});
afterAll(async () => {
  if (!hasTestDb) return;
  await app.close();
  await t.drop();
});

interface Created {
  id: string;
  title: string;
  editToken: string;
  viewToken: string;
  editUrl: string;
  viewUrl: string;
}

async function create(title?: string): Promise<Created> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/boards',
    payload: title === undefined ? {} : { title },
  });
  expect(res.statusCode).toBe(201);
  return res.json<Created>();
}

const get = (id: string, token?: string) =>
  app.inject({
    method: 'GET',
    url: `/api/boards/${id}`,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });

describe.skipIf(!hasTestDb)('boards API', () => {
  it('creates a board with edit and view links (tokens in the fragment)', async () => {
    const board = await create('  Sprint planning ');
    expect(board.title).toBe('Sprint planning');
    expect(board.editUrl).toBe(`${ORIGIN}/b/${board.id}#edit=${board.editToken}`);
    expect(board.viewUrl).toBe(`${ORIGIN}/b/${board.id}#view=${board.viewToken}`);
    expect(board.editToken).not.toBe(board.viewToken);
    expect((await create()).title).toBe('');
    const empty = await app.inject({ method: 'POST', url: '/api/boards' });
    expect(empty.statusCode).toBe(201);
  });

  it('stores only token hashes', async () => {
    const board = await create('x');
    const row = await t.db
      .selectFrom('boards')
      .selectAll()
      .where('id', '=', board.id)
      .executeTakeFirstOrThrow();
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(board.editToken);
    expect(row.edit_token_hash).toHaveLength(32);
  });

  it('resolves tokens to roles', async () => {
    const board = await create('Roles');
    expect((await get(board.id, board.editToken)).json()).toMatchObject({
      id: board.id,
      role: 'edit',
      title: 'Roles',
    });
    expect((await get(board.id, board.viewToken)).json()).toMatchObject({ role: 'view' });
  });

  it.each([
    ['missing token', undefined, 401, 'BAD_TOKEN'],
    ['wrong token', 'AAAAAAAAAAAAAAAAAAAAAA', 401, 'BAD_TOKEN'],
  ])('rejects a %s', async (_, token, status, code) => {
    const board = await create();
    const res = await get(board.id, token);
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error: { code, message: expect.any(String) as unknown } });
  });

  it('returns 404 for unknown or malformed board ids', async () => {
    expect((await get('nonexistent_board', 'tok')).statusCode).toBe(404);
    expect((await get('bad id!', 'tok')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/nope' })).json()).toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('validates the body', async () => {
    for (const payload of [{ title: 'x'.repeat(201) }, { title: 3 }, { title: 'a', extra: true }]) {
      const res = await app.inject({ method: 'POST', url: '/api/boards', payload });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: { code: 'BAD_REQUEST' } });
    }
    const invalidJson = await app.inject({
      method: 'POST',
      url: '/api/boards',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(invalidJson.statusCode).toBe(400);
  });
});

describe.skipIf(!hasTestDb)('cross-cutting', () => {
  it('reports health and readiness', async () => {
    expect((await app.inject({ method: 'GET', url: '/healthz' })).json()).toEqual({ status: 'ok' });
    expect((await app.inject({ method: 'GET', url: '/readyz' })).json()).toEqual({ status: 'ok' });
  });

  it('allows CORS only for configured origins', async () => {
    const ok = await app.inject({
      method: 'OPTIONS',
      url: '/api/boards',
      headers: { origin: ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    const evil = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://evil.test' },
    });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sends security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('readiness without a database', () => {
  it('returns 503 when the database is unreachable', async () => {
    const { createDb } = await import('../src/db');
    const dead = createDb('postgres://nobody:x@127.0.0.1:1/none', { max: 1 });
    const app2 = await buildApp({ db: dead, env: { ALLOWED_ORIGINS: [], PUBLIC_WEB_URL: ORIGIN } });
    expect((await app2.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    await app2.close();
    await dead.destroy();
  });
});
