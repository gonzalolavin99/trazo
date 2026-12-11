import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import type { TrazoServer } from '../src/server';
import { createServer } from '../src/server';
import { Room, stableVv } from '../src/sync/room';
import { DEFAULT_GC } from '../src/sync/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

const DAY = 24 * 60 * 60 * 1000;
let t: TestDb;
let server: TrazoServer;
let url: string;
/** The server's clock: tests move it forward past the GC TTLs. */
let clock = Date.now();
const clients: TestClient[] = [];

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
  server = await createServer(
    { db: t.db, env: { ALLOWED_ORIGINS: [], PUBLIC_WEB_URL: 'http://localhost' } },
    { now: () => clock, gc: { ...DEFAULT_GC, intervalMs: 3_600_000 } },
  );
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  url = `ws://127.0.0.1:${(server.app.server.address() as AddressInfo).port}/ws`;
});
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  clock = Date.now();
});
afterAll(async () => {
  if (!hasTestDb) return;
  await server.app.close();
  await t.drop();
});

async function join(replicaId: string, board: { id: string; token: string }) {
  const c = await TestClient.connect(url, replicaId);
  clients.push(c);
  const welcome = c.next('welcome');
  c.hello(board.id, board.token);
  return { c, welcome: await welcome };
}

/** Two editors; alice creates two shapes and deletes one; both have seen everything. */
async function scene() {
  const created = await createBoard(t.db, 'gc');
  const board = { id: created.id, token: created.editToken };
  const { c: alice } = await join('alice', board);
  const { c: bob } = await join('bob', board);
  const kept = alice.doc.create('rect', { x: 1 });
  const gone = alice.doc.create('rect', { x: 2 });
  alice.doc.delete(gone);
  await alice.push();
  await bob.until(() => bob.doc.vv.alice === 3);
  return { board, alice, bob, kept, gone };
}

const ack = (c: TestClient) => {
  c.send({ type: 'ack', vv: c.doc.vv });
};

describe.skipIf(!hasTestDb)('tombstone GC (MR-14)', () => {
  it('computes the stable version vector over live replicas, capped by the server', () => {
    expect(stableVv([{ a: 3, b: 1 }, { a: 2 }], { a: 5, b: 4, c: 1 })).toEqual({
      a: 2,
      b: 0,
      c: 0,
    });
    expect(stableVv([], { a: 5 })).toEqual({ a: 5 });
  });

  it('waits for every live replica, then purges, broadcasts and survives a reload', async () => {
    const { board, alice, bob, kept, gone } = await scene();
    clock += 8 * DAY;
    // bob has not acked the delete yet: nothing to purge.
    ack(alice);
    await new Promise((r) => setTimeout(r, 100));
    expect(await server.sync.collect(board.id)).toEqual([]);
    ack(bob);
    await new Promise((r) => setTimeout(r, 100));
    const purge = alice.next('purge');
    expect(await server.sync.collect(board.id)).toEqual([gone]);
    expect((await purge).shapes).toEqual([gone]);
    await bob.until(() => bob.doc.isPurged(gone));
    expect(alice.doc.hasShape(gone)).toBe(false);

    const reloaded = await Room.load(t.db, board.id);
    expect(reloaded.doc.isPurged(gone)).toBe(true);
    expect(reloaded.doc.isVisible(kept)).toBe(true);
    expect(reloaded.lastGcAt).toBe(clock);
    // Old ops are compacted away: the snapshot covers them.
    const ops = await t.db
      .selectFrom('ops')
      .select('counter')
      .where('board_id', '=', board.id)
      .execute();
    expect(ops).toEqual([]);
  });

  it('keeps recent deletes', async () => {
    const { board, alice, bob } = await scene();
    ack(alice);
    ack(bob);
    await new Promise((r) => setTimeout(r, 100));
    clock += 1 * DAY;
    expect(await server.sync.collect(board.id)).toEqual([]);
  });

  it('accepts late ops on a purged shape as counted no-ops', async () => {
    const { board, alice, bob, gone } = await scene();
    ack(alice);
    ack(bob);
    await new Promise((r) => setTimeout(r, 100));
    clock += 8 * DAY;
    // bob restores before hearing about the purge, then learns about it.
    bob.doc.restore(gone);
    const purge = bob.next('purge');
    await server.sync.collect(board.id);
    await purge;
    expect(bob.doc.hasShape(gone)).toBe(false);
    // The restore is still sent (its counter must be stored) and is a no-op.
    const acked = await bob.push({ bob: 0 });
    expect(acked.vv.bob).toBe(1);
    const room = await Room.load(t.db, board.id);
    expect(room.doc.isPurged(gone)).toBe(true);
    expect(room.doc.vv.bob).toBe(1);
  });

  it('sends a snapshot to a replica that missed the purge, and refuses a dead one', async () => {
    const { board, alice, bob, gone } = await scene();
    ack(alice);
    ack(bob);
    await new Promise((r) => setTimeout(r, 100));
    bob.close();
    clock += 8 * DAY;
    await server.sync.collect(board.id);
    // carol never joined: she gets the snapshot with the purged id.
    const { welcome } = await join('carol', board);
    expect(welcome.snapshot?.purged).toEqual([gone]);
    // bob comes back after 40 days: GC stopped waiting for him and purged since.
    clock += 40 * DAY;
    await server.sync.collect(board.id);
    const back = await TestClient.connect(url, 'bob');
    clients.push(back);
    const error = back.next('error');
    back.hello(board.id, board.token);
    expect(await error).toMatchObject({ code: 'TOO_FAR_BEHIND', retryable: false });
  });
});
