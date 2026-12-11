import type { AddressInfo } from 'node:net';
import type { Op } from '@trazo/crdt';
import { PROTOCOL_VERSION } from '@trazo/protocol';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createBoard } from '../src/boards';
import type { TrazoServer } from '../src/server';
import { createServer } from '../src/server';
import { TestClient } from './client';
import type { TestDb } from './db';
import { createTestDb, hasTestDb } from './db';

const ORIGIN = 'http://localhost:5173';
let t: TestDb;
let server: TrazoServer;
let url: string;
const clients: TestClient[] = [];

async function start(options: Parameters<typeof createServer>[1] = {}): Promise<void> {
  server = await createServer(
    { db: t.db, env: { ALLOWED_ORIGINS: [ORIGIN], PUBLIC_WEB_URL: ORIGIN } },
    options,
  );
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  url = `ws://127.0.0.1:${(server.app.server.address() as AddressInfo).port}/ws`;
}

async function client(replicaId: string, headers?: Record<string, string>): Promise<TestClient> {
  const c = await TestClient.connect(url, replicaId, headers);
  clients.push(c);
  return c;
}

/** Connects and completes the handshake. */
async function join(replicaId: string, board: { id: string; token: string }) {
  const c = await client(replicaId);
  const welcome = c.next('welcome');
  c.hello(board.id, board.token);
  return { c, welcome: await welcome };
}

async function newBoard() {
  const b = await createBoard(t.db, 'test');
  return {
    id: b.id,
    edit: { id: b.id, token: b.editToken },
    view: { id: b.id, token: b.viewToken },
  };
}

beforeAll(async () => {
  if (!hasTestDb) return;
  t = await createTestDb();
  await start();
});
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
});
afterAll(async () => {
  if (!hasTestDb) return;
  await server.app.close();
  await t.drop();
});

describe.skipIf(!hasTestDb)('handshake', () => {
  it('welcomes an editor with the server version vector and role', async () => {
    const b = await newBoard();
    const { welcome } = await join('alice', b.edit);
    expect(welcome).toMatchObject({
      type: 'welcome',
      protocol: PROTOCOL_VERSION,
      vv: {},
      role: 'edit',
    });
    expect(welcome.serverTime).toBeGreaterThan(0);
  });

  it.each([
    [
      'a bad token',
      (b: Awaited<ReturnType<typeof newBoard>>) => ({ board: b.id, token: 'wrong' }),
      'BAD_TOKEN',
      4001,
    ],
    ['an unknown board', () => ({ board: 'missing_board', token: 'x' }), 'BOARD_NOT_FOUND', 4004],
    [
      'a non-integer protocol',
      (b: Awaited<ReturnType<typeof newBoard>>) => ({
        board: b.id,
        token: b.edit.token,
        protocol: 0.5,
      }),
      'INVALID_MESSAGE',
      1008,
    ],
    [
      'the reserved replica id',
      (b: Awaited<ReturnType<typeof newBoard>>) => ({
        board: b.id,
        token: b.edit.token,
        replicaId: 'server',
      }),
      'INVALID_MESSAGE',
      1008,
    ],
  ])('rejects %s and closes', async (_, make, code, closeCode) => {
    const b = await newBoard();
    const c = await client('bob');
    const error = c.next('error');
    const { board, token, ...rest } = make(b);
    c.hello(board, token, rest);
    expect(await error).toMatchObject({ code, retryable: false });
    expect((await c.closed).code).toBe(closeCode);
  });

  it('requires hello first, and only once', async () => {
    const b = await newBoard();
    const c = await client('carol');
    const error = c.next('error');
    c.send({ type: 'ping' });
    expect(await error).toMatchObject({ code: 'INVALID_MESSAGE' });

    const { c: d } = await join('dave', b.edit);
    const again = d.next('error');
    d.hello(b.id, b.edit.token);
    expect(await again).toMatchObject({ code: 'INVALID_MESSAGE', message: 'Already joined' });
  });

  it('closes connections that never say hello', async () => {
    await server.app.close();
    await start({ helloTimeoutMs: 50 });
    const c = await client('slow');
    expect((await c.closed).code).toBe(1008);
  });

  it('rejects malformed and binary frames', async () => {
    const b = await newBoard();
    const { c } = await join('erin', b.edit);
    const error = c.next('error');
    c.socket.send('{not json');
    expect(await error).toMatchObject({ code: 'INVALID_MESSAGE' });

    const { c: f } = await join('frank', b.edit);
    const binary = f.next('error');
    f.socket.send(Buffer.from([1, 2, 3]));
    expect(await binary).toMatchObject({ code: 'INVALID_MESSAGE' });
  });

  it('refuses WebSocket upgrades from foreign origins and other paths', async () => {
    await expect(TestClient.connect(url, 'x', { origin: 'https://evil.test' })).rejects.toThrow(
      /403/,
    );
    await expect(TestClient.connect(url.replace('/ws', '/other'), 'x')).rejects.toThrow(/404/);
    await client('ok', { origin: ORIGIN });
  });
});

describe.skipIf(!hasTestDb)('sync', () => {
  it('persists, acks and broadcasts ops; both clients converge', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const { c: bob } = await join('bob', b.edit);

    const shape = alice.doc.create('rect', { x: 1, y: 2 });
    alice.doc.set(shape, 'fill', '#ff0000');
    const incoming = bob.next('ops');
    expect(await alice.push()).toEqual({ type: 'ack', vv: { alice: 2 } });
    expect((await incoming).ops).toHaveLength(2);
    expect(bob.doc.materialize()).toEqual(alice.doc.materialize());

    // Concurrent edits of the same property converge everywhere.
    alice.doc.set(shape, 'x', 10);
    bob.doc.set(shape, 'x', 20);
    const toBob = bob.next('ops');
    const toAlice = alice.next('ops');
    await alice.push({ alice: 2 });
    await bob.push({ alice: 3 });
    await Promise.all([toBob, toAlice]);
    expect(alice.doc.materialize()).toEqual(bob.doc.materialize());
    expect(alice.doc.getProp(shape, 'x')).toBe(20); // same lamport, 'bob' > 'alice'

    const rows = await t.db
      .selectFrom('ops')
      .select(['replica', 'counter'])
      .where('board_id', '=', b.id)
      .execute();
    expect(rows).toHaveLength(4);
  });

  it('sends a late joiner exactly the ops it is missing', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    alice.doc.create('rect', {});
    alice.doc.create('ellipse', {});
    await alice.push();

    const { c: carol, welcome } = await join('carol', b.edit);
    expect(welcome.vv).toEqual({ alice: 2 });
    await carol.until(() => carol.doc.vv.alice === 2);
    expect(carol.doc.materialize()).toEqual(alice.doc.materialize());

    // Reconnecting with a version vector receives nothing already known.
    const dave = await client('dave');
    dave.doc.applyRemote(alice.doc.opsSince({}));
    const welcome2 = dave.next('welcome');
    dave.hello(b.id, b.edit.token);
    await welcome2;
    await new Promise((r) => setTimeout(r, 50));
    expect(dave.received.filter((m) => m.type === 'ops')).toEqual([]);
  });

  it('keeps every op across a server restart', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const shape = alice.doc.create('rect', { x: 1 });
    alice.doc.delete(shape);
    alice.doc.setMeta('title', 'Persisted');
    await alice.push();
    alice.close();

    await server.app.close();
    await start();
    expect(server.sync.loadedRooms).toBe(0);
    const { c: bob } = await join('bob', b.edit);
    await bob.until(() => bob.doc.vv.alice === 3);
    expect(bob.doc.materialize()).toEqual({ meta: { title: 'Persisted' }, shapes: [] });
    expect(bob.doc.isVisible(shape)).toBe(false);
  });

  it('accepts identical retransmissions without duplicating them', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    alice.doc.create('rect', {});
    await alice.push();
    alice.doc.create('rect', {});
    expect(await alice.push()).toEqual({ type: 'ack', vv: { alice: 2 } }); // resends op 1 too
    const count = await t.db
      .selectFrom('ops')
      .select((e) => e.fn.countAll().as('n'))
      .where('board_id', '=', b.id)
      .executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(2);
  });

  it('syncs concurrent text edits through the server (MR-10)', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const { c: bob } = await join('bob', b.edit);
    const note = alice.doc.create('sticky', {});
    alice.doc.insertText(note, 0, 'hello');
    const first = bob.next('ops');
    await alice.push();
    await first;

    alice.doc.insertText(note, 5, ' world');
    bob.doc.insertText(note, 0, '¡');
    bob.doc.deleteText(note, 1, 1); // bob's own char ref is in the same message
    const toBob = bob.next('ops');
    const toAlice = alice.next('ops');
    await alice.push({ alice: 2 });
    await bob.push({ alice: 3 });
    await Promise.all([toBob, toAlice]);
    expect(alice.doc.getText(note)).toBe('¡ello world');
    expect(bob.doc.materialize()).toEqual(alice.doc.materialize());

    // A fresh replica rebuilds the same text from storage.
    await server.app.close();
    await start();
    const { c: carol } = await join('carol', b.edit);
    await carol.until(() => carol.doc.vv.bob === 2);
    expect(carol.doc.getText(note)).toBe('¡ello world');
  });

  it('records client acks for garbage collection', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    alice.send({ type: 'ack', vv: { alice: 1, other: 3 } });
    alice.send({ type: 'ack', vv: { alice: 2 } });
    const pong = alice.next('pong');
    alice.send({ type: 'ping', t: 5 });
    expect(await pong).toEqual({ type: 'pong', t: 5 });
    const row = await t.db
      .selectFrom('replicas')
      .selectAll()
      .where('board_id', '=', b.id)
      .where('replica', '=', 'alice')
      .executeTakeFirstOrThrow();
    expect(row.last_ack_vv).toEqual({ alice: 2, other: 3 });
  });
});

describe.skipIf(!hasTestDb)('validation of ops', () => {
  async function rejected(build: (alice: TestClient) => Op[], code = 'INVALID_OP') {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const error = alice.next('error');
    alice.send({ type: 'ops', ops: build(alice) });
    const message = await error;
    expect(message).toMatchObject({ code, retryable: false });
    expect(await t.db.selectFrom('ops').selectAll().where('board_id', '=', b.id).execute()).toEqual(
      [],
    );
    return message;
  }

  it('rejects ops authored by another replica', async () => {
    await rejected(() => [
      { id: { r: 'mallory', c: 1 }, lamport: 1, kind: 'metaSet', key: 'title', value: 'x' },
    ]);
  });

  it('rejects Lamport values far in the future', async () => {
    await rejected(() => [
      { id: { r: 'alice', c: 1 }, lamport: 10_000_000, kind: 'metaSet', key: 'title', value: 'x' },
    ]);
  });

  it('rejects counter gaps', async () => {
    await rejected(() => [
      { id: { r: 'alice', c: 2 }, lamport: 1, kind: 'metaSet', key: 'title', value: 'x' },
    ]);
  });

  it('rejects edits of unknown shapes', async () => {
    const m = await rejected(() => [
      { id: { r: 'alice', c: 1 }, lamport: 1, kind: 'delete', shape: '1@nobody' },
    ]);
    expect(m.message).toMatch(/unknown shape/);
  });

  it('rejects text ops that reference chars the server has never seen', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const note = alice.doc.create('text', {});
    await alice.push();
    const error = alice.next('error');
    alice.send({
      type: 'ops',
      ops: [
        {
          id: { r: 'alice', c: 2 },
          lamport: 9,
          kind: 'textInsert',
          shape: note,
          after: '4@bob:0',
          chars: 'x',
        },
      ],
    });
    expect((await error).message).toMatch(/unknown char 4@bob:0/);
  });

  it('rejects a reused counter with a different payload', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    alice.doc.setMeta('title', 'one');
    await alice.push();
    const error = alice.next('error');
    alice.send({
      type: 'ops',
      ops: [{ id: { r: 'alice', c: 1 }, lamport: 1, kind: 'metaSet', key: 'title', value: 'two' }],
    });
    expect(await error).toMatchObject({ code: 'INVALID_OP' });
  });

  it('rejects schema violations before they reach the engine', async () => {
    await rejected(() => [
      {
        id: { r: 'alice', c: 1 },
        lamport: 1,
        kind: 'set',
        shape: '1@alice',
        key: 'x',
        value: 'NaN',
      },
    ]);
  });

  it('rejects ops on view-only links', async () => {
    const b = await newBoard();
    const { c: viewer, welcome } = await join('viewer', b.view);
    expect(welcome.role).toBe('view');
    viewer.doc.setMeta('title', 'nope');
    const error = viewer.next('error');
    viewer.send({ type: 'ops', ops: viewer.doc.opsSince({}) });
    expect(await error).toMatchObject({ code: 'READ_ONLY' });
  });
});

describe.skipIf(!hasTestDb)('presence', () => {
  it('relays presence to the other members and announces leaves', async () => {
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    const { c: bob } = await join('bob', b.view);
    const presence = bob.next('presence');
    alice.send({ type: 'presence', cursor: { x: 3, y: 4 }, selection: [] });
    expect(await presence).toEqual({
      type: 'presence',
      replicaId: 'alice',
      name: 'user alice',
      color: '#336699',
      cursor: { x: 3, y: 4 },
      selection: [],
    });
    expect(alice.received.some((m) => m.type === 'presence')).toBe(false);
    const leave = bob.next('leave');
    alice.close();
    expect(await leave).toEqual({ type: 'leave', replicaId: 'alice' });
  });
});

describe.skipIf(!hasTestDb)('liveness', () => {
  it('terminates peers that stop answering pings and evicts idle rooms', async () => {
    await server.app.close();
    await start({ heartbeatMs: 30, roomIdleMs: 20 });
    const b = await newBoard();
    const { c: alice } = await join('alice', b.edit);
    expect(server.sync.loadedRooms).toBe(1);
    // Stop answering pings: ws answers automatically, so pause the underlying socket.
    (alice.socket as unknown as { _socket: { pause(): void } })._socket.pause();
    // The server terminates the silent peer, the room empties and is evicted.
    await alice.until(() => server.sync.loadedRooms === 0);
    alice.socket.terminate();
  });
});
