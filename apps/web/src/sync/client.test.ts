import { PROTOCOL_VERSION } from '@trazo/protocol';
import type { Op } from '@trazo/crdt';
import { Doc, seededRandom } from '@trazo/crdt';
import type { ClientMessage, ServerMessage } from '@trazo/protocol';
import { encodeMessage } from '@trazo/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SocketLike, SyncStatus } from './client';
import { SyncClient } from './client';

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: ClientMessage[] = [];
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as ClientMessage);
  }
  close() {
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: ServerMessage) {
    this.onmessage?.({ data: encodeMessage(message) });
  }
  last<T extends ClientMessage['type']>(type: T) {
    return this.sent.filter((m) => m.type === type).at(-1) as
      Extract<ClientMessage, { type: T }> | undefined;
  }
}

let sockets: FakeSocket[];
let client: SyncClient;
let statuses: SyncStatus[];

function setup(doc = new Doc({ replicaId: 'me', random: seededRandom(1) })) {
  sockets = [];
  statuses = [];
  client = new SyncClient({
    url: 'ws://test/ws',
    boardId: 'board_123',
    token: 'tok',
    name: 'Me',
    color: '#123456',
    doc,
    random: () => 0.5,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
  });
  client.onStatus((s) => statuses.push(s));
  client.start();
  return sockets[0] as FakeSocket;
}

const welcome = (vv: Record<string, number> = {}): ServerMessage => ({
  type: 'welcome',
  protocol: 1,
  vv,
  role: 'edit',
  serverTime: 0,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  client.stop();
  vi.useRealTimers();
});

describe('SyncClient', () => {
  it('says hello with its version vector, then goes online', () => {
    const socket = setup();
    expect(client.status.kind).toBe('connecting');
    socket.open();
    expect(socket.sent[0]).toMatchObject({
      type: 'hello',
      board: 'board_123',
      replicaId: 'me',
      vv: {},
      token: 'tok',
      protocol: PROTOCOL_VERSION,
    });
    socket.receive(welcome());
    expect(client.status).toEqual({ kind: 'online', pending: 0 });
  });

  it('pushes local edits in batches and tracks pending ops until acked', () => {
    const socket = setup();
    socket.open();
    socket.receive(welcome());
    const id = client.doc.create('rect', { x: 1 });
    client.doc.set(id, 'x', 2);
    expect(client.status).toEqual({ kind: 'online', pending: 2 });
    expect(socket.last('ops')).toBeUndefined();
    vi.advanceTimersByTime(50);
    expect(socket.last('ops')?.ops).toHaveLength(2);

    client.doc.set(id, 'x', 3); // while the first batch is in flight
    vi.advanceTimersByTime(50);
    expect(socket.sent.filter((m) => m.type === 'ops')).toHaveLength(1);
    socket.receive({ type: 'ack', vv: { me: 2 } });
    expect(socket.last('ops')?.ops.map((o: Op) => o.id.c)).toEqual([3]);
    socket.receive({ type: 'ack', vv: { me: 3 } });
    expect(client.pending).toBe(0);
    expect(statuses.at(-1)).toEqual({ kind: 'online', pending: 0 });
  });

  it('sends offline edits after (re)connecting', () => {
    const doc = new Doc({ replicaId: 'me', random: seededRandom(1) });
    doc.create('rect', {});
    const socket = setup(doc);
    socket.open();
    socket.receive(welcome({ other: 4 }));
    expect(socket.last('ops')?.ops).toHaveLength(1);
  });

  it('holds own ops that may depend on another replica’s ops until the server has them', () => {
    // Seeded from another tab's copy (seedDoc): that tab's sticky is not on the server yet.
    const other = new Doc({ replicaId: 'tab1', random: seededRandom(3) });
    const sticky = other.create('sticky', {});
    const doc = Doc.fromSnapshot(other.snapshot(), { replicaId: 'me', random: seededRandom(1) });
    doc.set(sticky, 'x', 10); // depends on tab1's create
    const socket = setup(doc);
    socket.open();
    socket.receive(welcome({}));
    vi.advanceTimersByTime(100);
    expect(socket.last('ops')).toBeUndefined(); // the server would refuse it
    expect(client.status).toEqual({ kind: 'online', pending: 1 });
    // tab1 syncs; the server relays its op to us; now ours can go.
    socket.receive({ type: 'ops', ops: other.opsSince({}) });
    expect(socket.last('ops')?.ops.map((o: Op) => o.id.r)).toEqual(['me']);
  });

  it('applies remote ops', () => {
    const socket = setup();
    socket.open();
    socket.receive(welcome());
    const remote = new Doc({ replicaId: 'other', random: seededRandom(2) });
    const id = remote.create('ellipse', {});
    socket.receive({ type: 'ops', ops: remote.opsSince({}) });
    expect(client.doc.isVisible(id)).toBe(true);
  });

  it('reconnects with exponential backoff and full jitter, resetting after a welcome', () => {
    const socket = setup();
    socket.open();
    socket.close();
    expect(client.status).toEqual({ kind: 'offline', pending: 0, retryInMs: 250 }); // 0.5 × 500
    vi.advanceTimersByTime(250);
    expect(sockets).toHaveLength(2);
    sockets[1]?.close();
    expect(client.status).toMatchObject({ retryInMs: 500 }); // 0.5 × 1000
    vi.advanceTimersByTime(500);
    sockets[2]?.open();
    sockets[2]?.receive(welcome());
    sockets[2]?.close();
    expect(client.status).toMatchObject({ retryInMs: 250 });
  });

  it('stops on non-retryable errors and reconnects on retryable ones', () => {
    const socket = setup();
    socket.open();
    socket.receive({ type: 'error', code: 'RATE_LIMIT', message: 'slow down', retryable: true });
    expect(client.status.kind).toBe('offline');
    vi.advanceTimersByTime(1000);
    const next = sockets[1] as FakeSocket;
    next.open();
    next.receive({ type: 'error', code: 'BAD_TOKEN', message: 'no', retryable: false });
    next.close();
    expect(client.status).toEqual({ kind: 'error', code: 'BAD_TOKEN', message: 'no' });
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('replaces the doc with a server snapshot and keeps unsent local ops', () => {
    const doc = new Doc({ replicaId: 'me', random: seededRandom(1) });
    const mine = doc.create('rect', {});
    const socket = setup(doc);
    const server = new Doc({ replicaId: 'server', random: seededRandom(3) });
    server.applyRemote(new Doc({ replicaId: 'other', random: seededRandom(4) }).opsSince({}));
    const remote = new Doc({ replicaId: 'other', random: seededRandom(4) });
    const theirs = remote.create('ellipse', {});
    server.applyRemote(remote.opsSince({}));
    const replaced: Doc[] = [];
    client.onDoc((d) => replaced.push(d));
    socket.open();
    socket.receive({ ...welcome(server.vv), snapshot: server.snapshot() } as ServerMessage);
    expect(replaced).toHaveLength(1);
    expect(client.doc).toBe(replaced[0]);
    expect(client.doc.isVisible(theirs)).toBe(true);
    expect(client.doc.isVisible(mine)).toBe(true);
    expect(socket.last('ops')?.ops).toHaveLength(1);
    // Edits on the new doc are still pushed.
    client.doc.set(mine, 'x', 1);
    socket.receive({ type: 'ack', vv: { ...server.vv, me: 1 } });
    vi.advanceTimersByTime(50);
    expect(socket.last('ops')?.ops.map((o: Op) => o.id.c)).toEqual([2]);
  });

  it('answers pings, reports acks periodically and relays presence', () => {
    const socket = setup();
    const messages: ServerMessage[] = [];
    client.onMessage((m) => messages.push(m));
    client.sendPresence({ cursor: { x: 1, y: 1 } }); // not welcomed yet: dropped
    socket.open();
    socket.receive(welcome());
    socket.receive({ type: 'ping', t: 9 });
    expect(socket.last('pong')).toEqual({ type: 'pong', t: 9 });
    client.sendPresence({ cursor: { x: 1, y: 1 } });
    expect(socket.sent.filter((m) => m.type === 'presence')).toHaveLength(1);
    client.doc.create('rect', {});
    vi.advanceTimersByTime(5000);
    expect(socket.last('ack')).toEqual({ type: 'ack', vv: { me: 1 } });
    expect(messages.map((m) => m.type)).toEqual(['welcome', 'ping']);
  });

  it('stop closes the socket and does not reconnect', () => {
    const socket = setup();
    socket.open();
    client.stop();
    expect(socket.readyState).toBe(3);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it('drops purged shapes (MR-14) and stops for good on TOO_FAR_BEHIND, keeping unsent ops', () => {
    const doc = new Doc({ replicaId: 'me', random: seededRandom(1) });
    const s = doc.create('rect', {});
    doc.delete(s);
    const socket = setup(doc);
    socket.open();
    socket.receive(welcome());
    socket.receive({ type: 'purge', shapes: [s] });
    expect(client.doc.hasShape(s)).toBe(false);
    expect(client.unsentOps().map((op) => op.id.c)).toEqual([1, 2]);
    socket.receive({
      type: 'error',
      code: 'TOO_FAR_BEHIND',
      message: 'cleaned up',
      retryable: false,
    });
    expect(statuses.at(-1)).toMatchObject({ kind: 'error', code: 'TOO_FAR_BEHIND' });
  });
});
