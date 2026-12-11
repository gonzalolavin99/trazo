/** Board management: rotating links, deleting boards, retention (TZ-35, PLAN §7.4, §10). */
import type { AddressInfo } from 'node:net';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import type { TrazoServer } from '../src/server';
import { createServer } from '../src/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

const ORIGIN = 'http://localhost:5173';
const DAY = 86_400_000;
let t: TestDb;
let server: TrazoServer;
let url: string;

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
  server = await createServer(
    { db: t.db, env: { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN } },
    { gc: false, retention: { inactiveMs: 180 * DAY, intervalMs: 60 * 60_000 } },
  );
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  url = `ws://127.0.0.1:${String((server.app.server.address() as AddressInfo).port)}/ws`;
});
afterAll(async () => {
  if (!hasTestDb) return;
  await server.app.close();
  await t.drop();
});

async function join(replicaId: string, board: string, token: string) {
  const c = await TestClient.connect(url, replicaId);
  const welcome = c.next('welcome');
  c.hello(board, token);
  await welcome;
  return c;
}

const api = (method: 'GET' | 'POST' | 'DELETE', path: string, token?: string) =>
  server.app.inject({
    method,
    url: path,
    ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
  });

describe.skipIf(!hasTestDb)('rotating the links', () => {
  it('replaces both tokens, refuses viewers and disconnects everyone on the board', async () => {
    const b = await createBoard(t.db, 'rotate');
    const editor = await join('ed', b.id, b.editToken);
    const viewer = await join('vw', b.id, b.viewToken);
    expect((await api('POST', `/api/boards/${b.id}/rotate`, b.viewToken)).statusCode).toBe(403);
    expect((await api('POST', `/api/boards/${b.id}/rotate`)).statusCode).toBe(401);

    const editorError = editor.next('error');
    const viewerError = viewer.next('error');
    const res = await api('POST', `/api/boards/${b.id}/rotate`, b.editToken);
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      editToken: string;
      viewToken: string;
      editUrl: string;
      viewUrl: string;
    }>();
    expect(body.editUrl).toBe(`${ORIGIN}/b/${b.id}#edit=${body.editToken}`);
    expect(body.viewUrl).toBe(`${ORIGIN}/b/${b.id}#view=${body.viewToken}`);
    expect(await editorError).toMatchObject({ code: 'BAD_TOKEN', retryable: false });
    expect(await viewerError).toMatchObject({ code: 'BAD_TOKEN' });
    expect(await editor.closed).toMatchObject({ code: 4001 });

    expect((await api('GET', `/api/boards/${b.id}`, b.editToken)).statusCode).toBe(401);
    expect((await api('GET', `/api/boards/${b.id}`, b.viewToken)).statusCode).toBe(401);
    expect((await api('GET', `/api/boards/${b.id}`, body.editToken)).json()).toMatchObject({
      role: 'edit',
      retentionDays: 180,
    });
    expect((await api('GET', `/api/boards/${b.id}`, body.viewToken)).json()).toMatchObject({
      role: 'view',
    });
    (await join('ed2', b.id, body.editToken)).close();
  });
});

describe.skipIf(!hasTestDb)('deleting a board', () => {
  it('needs the edit link, removes everything and disconnects everyone', async () => {
    const b = await createBoard(t.db, 'delete');
    const editor = await join('ed', b.id, b.editToken);
    editor.doc.create('rect', { x: 0, y: 0, w: 1, h: 1 });
    await editor.push();
    expect((await api('DELETE', `/api/boards/${b.id}`, b.viewToken)).statusCode).toBe(403);

    const error = editor.next('error');
    const loaded = server.sync.loadedRooms;
    expect((await api('DELETE', `/api/boards/${b.id}`, b.editToken)).statusCode).toBe(204);
    expect(await error).toMatchObject({ code: 'BOARD_NOT_FOUND' });
    expect(server.sync.loadedRooms).toBe(loaded - 1);
    expect((await api('GET', `/api/boards/${b.id}`, b.editToken)).statusCode).toBe(404);
    const ops = await t.db
      .selectFrom('ops')
      .select('counter')
      .where('board_id', '=', b.id)
      .execute();
    expect(ops).toEqual([]);
    expect((await api('DELETE', `/api/boards/${b.id}`, b.editToken)).statusCode).toBe(404);
  });
});

describe.skipIf(!hasTestDb)('retention', () => {
  const age = async (id: string, days: number) => {
    await t.db
      .updateTable('boards')
      .set({ last_activity_at: sql`now() - make_interval(days => ${days})` })
      .where('id', '=', id)
      .execute();
  };

  it('deletes boards nobody opened for the retention period, but not open ones', async () => {
    const stale = await createBoard(t.db, 'stale');
    const recent = await createBoard(t.db, 'recent');
    const open = await createBoard(t.db, 'open');
    const someone = await join('x', open.id, open.editToken);
    await Promise.all([age(stale.id, 200), age(recent.id, 100), age(open.id, 200)]);

    expect(await server.sync.deleteInactive()).toEqual([stale.id]);
    const left = await t.db
      .selectFrom('boards')
      .select('id')
      .where('id', 'in', [stale.id, recent.id, open.id])
      .execute();
    expect(left.map((r) => r.id).sort()).toEqual([open.id, recent.id].sort());
    someone.close();
  });

  it('counts opening a board as activity', async () => {
    const b = await createBoard(t.db, 'opened');
    await age(b.id, 200);
    (await join('y', b.id, b.viewToken)).close();
    const row = await t.db
      .selectFrom('boards')
      .select('last_activity_at')
      .where('id', '=', b.id)
      .executeTakeFirstOrThrow();
    expect(Date.now() - row.last_activity_at.getTime()).toBeLessThan(60_000);
  });
});
