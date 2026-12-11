import type { AddressInfo } from 'node:net';
import { Doc } from '@trazo/crdt';
import { Simulation, arbActions } from '@trazo/sim';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import { createServer } from '../src/server';
import type { TrazoServer } from '../src/server';
import { Room } from '../src/sync/room';
import { insertOps, saveSnapshot } from '../src/sync/store';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

let t: TestDb;
beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
});
afterAll(async () => {
  if (!hasTestDb) return;
  await t.drop();
});

describe.skipIf(!hasTestDb)('room snapshots', () => {
  it('loading from a snapshot plus later ops equals a full replay', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbActions({ minLength: 10, maxLength: 150 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        async (actions, cut) => {
          const ops =
            new Simulation({ replicas: 3 }).run(actions).settle().docs[0]?.opsSince({}) ?? [];
          const board = await createBoard(t.db, 'eq');
          await insertOps(t.db, board.id, ops);

          const full = await Room.load(t.db, board.id);
          // Snapshot at an arbitrary causal prefix.
          const prefix = new Doc({ replicaId: 'server', random: () => 0 });
          prefix.applyRemote(ops.slice(0, Math.floor(ops.length * cut)));
          await saveSnapshot(t.db, board.id, prefix.snapshot());
          const fromSnapshot = await Room.load(t.db, board.id);

          expect(fromSnapshot.doc.materialize()).toEqual(full.doc.materialize());
          expect(fromSnapshot.doc.vv).toEqual(full.doc.vv);
          expect(fromSnapshot.doc.snapshot()).toEqual(full.doc.snapshot());
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe.skipIf(!hasTestDb)('snapshots over the wire', () => {
  let server: TrazoServer;
  let url: string;
  const start = async () => {
    server = await createServer(
      { db: t.db, env: { ALLOWED_ORIGINS: [], PUBLIC_WEB_URL: 'http://localhost' } },
      { snapshotEvery: 3 },
    );
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    url = `ws://127.0.0.1:${(server.app.server.address() as AddressInfo).port}/ws`;
  };
  afterAll(async () => {
    await server.app.close();
  });

  it('takes snapshots periodically and serves them to clients that are too far behind', async () => {
    await start();
    const board = await createBoard(t.db, 'snap');
    const alice = await TestClient.connect(url, 'alice');
    const welcome = alice.next('welcome');
    alice.hello(board.id, board.editToken);
    await welcome;
    const shape = alice.doc.create('rect', { x: 0 });
    for (let i = 1; i <= 4; i++) alice.doc.set(shape, 'x', i);
    await alice.push();
    alice.close();
    const snapshots = await t.db
      .selectFrom('snapshots')
      .selectAll()
      .where('board_id', '=', board.id)
      .execute();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.vv).toEqual({ alice: 5 });

    // After a restart the room only holds ops after the snapshot in memory.
    await server.app.close();
    await start();
    const bob = await TestClient.connect(url, 'bob');
    bob.doc.create('ellipse', {}); // offline edit made before joining
    const bobWelcome = bob.next('welcome');
    bob.hello(board.id, board.editToken);
    expect((await bobWelcome).snapshot).toBeDefined();
    expect(bob.doc.getProp(shape, 'x')).toBe(4);
    expect(bob.doc.shapeIds()).toHaveLength(2); // the offline shape survived the rebase
    await bob.push({ alice: 5 });

    // A client that is up to date gets plain ops, no snapshot.
    const carol = await TestClient.connect(url, 'carol');
    carol.doc.applyRemote(bob.doc.opsSince({ alice: 5 }));
    const carolWelcome = carol.next('welcome');
    carol.hello(board.id, board.editToken, { vv: { alice: 5 } });
    expect((await carolWelcome).snapshot).toBeUndefined();
    bob.close();
    carol.close();
  });
});
