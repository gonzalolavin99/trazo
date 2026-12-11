/**
 * WebSocket sync endpoint (docs/PROTOCOL.md, docs/PLAN.md §6–§7).
 *
 * One connection = one replica of one board. The server is a replica, relay
 * and store: it validates, persists, applies and broadcasts ops, and never
 * transforms them.
 */
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { DocSnapshot, Op } from '@trazo/crdt';
import { TooFarBehindError } from '@trazo/crdt';
import type { ClientMessage, ErrorCode, HelloMessage, ServerMessage } from '@trazo/protocol';
import {
  HEARTBEAT_MS,
  LIMITS,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  batchOps,
  decodeClientMessage,
  encodeMessage,
} from '@trazo/protocol';
import type { FastifyBaseLogger } from 'fastify';
import type { RawData } from 'ws';
import { WebSocket, WebSocketServer } from 'ws';
import type { Role } from '../boards';
import { authorize, deleteInactiveBoards, touchBoard } from '../boards';
import type { Db } from '../db';
import type { ConnectionRates, TrustProxy } from '../limits';
import { ConnectionCounter, DEFAULT_CONNECTION_RATES, TokenBucket, clientIp } from '../limits';
import { Metrics } from '../metrics';
import type { Rejection } from './room';
import { Room, SERVER_REPLICA_ID } from './room';
import { loadReplica, recordAck } from './store';

export const WS_PATH = '/ws';

export interface SyncOptions {
  readonly db: Db;
  readonly allowedOrigins: readonly string[];
  readonly log: FastifyBaseLogger;
  /** Time allowed between connect and `hello`. */
  readonly helloTimeoutMs?: number;
  /** Interval of WebSocket-level pings; a peer missing one round is dropped. */
  readonly heartbeatMs?: number;
  /** How long an empty room stays in memory. */
  readonly roomIdleMs?: number;
  /** Ops between two snapshots of a board. */
  readonly snapshotEvery?: number;
  readonly now?: () => number;
  /** Tombstone GC and compaction (PLAN §7.3, MR-14); `false` turns it off. */
  readonly gc?: GcOptions | false;
  /** Per-connection rate limits (PLAN §10); `false` turns them off. */
  readonly rates?: ConnectionRates | false;
  /** Concurrent WebSocket connections allowed from one client IP. */
  readonly maxConnectionsPerIp?: number;
  /** Behind a reverse proxy: the client IP is the first `X-Forwarded-For` entry. */
  readonly trustProxy?: TrustProxy;
  /** Where to count connections, ops, latencies and errors (PLAN §15.3). */
  readonly metrics?: Metrics;
  /** Deletion of boards nobody opened for a while (PLAN §10); `false` turns it off. */
  readonly retention?: RetentionOptions | false;
}

export interface RetentionOptions {
  readonly inactiveMs: number;
  /** How often to look for inactive boards. */
  readonly intervalMs: number;
}

export interface GcOptions {
  /** How often loaded boards are collected (each also once when it loads). */
  readonly intervalMs: number;
  readonly replicaTtlMs: number;
  readonly tombstoneTtlMs: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_GC: GcOptions = {
  intervalMs: 60 * 60 * 1000,
  replicaTtlMs: 30 * DAY_MS,
  tombstoneTtlMs: 7 * DAY_MS,
};

// TOO_FAR_BEHIND is final for a replica id: its unsent ops cannot be merged (MR-14).
const RETRYABLE: ReadonlySet<ErrorCode> = new Set(['RATE_LIMIT', 'INTERNAL']);

/** Close codes: 1008 policy violation, 1011 server error, 4xxx application-specific. */
const CLOSE_CODE: Partial<Record<ErrorCode, number>> = {
  BAD_TOKEN: 4001,
  BOARD_NOT_FOUND: 4004,
  UPGRADE_REQUIRED: 4026,
  RATE_LIMIT: 4029,
  INTERNAL: 1011,
};

interface Connection {
  readonly socket: WebSocket;
  replicaId: string;
  name: string;
  color: string;
  role: Role;
  room: Room<Connection> | undefined;
  alive: boolean;
  readonly limits: ConnectionLimits | undefined;
}

interface ConnectionLimits {
  readonly messages: TokenBucket;
  readonly bytes: TokenBucket;
  readonly ops: TokenBucket;
  /** Messages are not handled before this time (the connection is being throttled). */
  notBefore: number;
  /** Set once the connection went over its limits; later frames are ignored. */
  refused: boolean;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export class SyncServer {
  readonly #wss: WebSocketServer;
  readonly #rooms = new Map<string, Promise<Room<Connection>>>();
  readonly #idleTimers = new Map<string, NodeJS.Timeout>();
  readonly #heartbeat: NodeJS.Timeout;
  readonly #gcTimer: NodeJS.Timeout | undefined;
  readonly #retentionTimer: NodeJS.Timeout | undefined;
  readonly #connections = new Map<WebSocket, Connection>();
  /** Bumped when a board's links change or it is deleted: a hello that began before is refused. */
  readonly #generation = new Map<string, number>();
  readonly #deleted = new Set<string>();
  readonly #perIp: ConnectionCounter;
  readonly #opts: Required<Omit<SyncOptions, 'allowedOrigins' | 'gc' | 'rates' | 'retention'>> & {
    allowedOrigins: ReadonlySet<string>;
    gc: GcOptions | false;
    rates: ConnectionRates | false;
    retention: RetentionOptions | false;
  };

  constructor(options: SyncOptions) {
    this.#opts = {
      helloTimeoutMs: 10_000,
      heartbeatMs: HEARTBEAT_MS,
      roomIdleMs: 60_000,
      snapshotEvery: 1000,
      now: Date.now,
      maxConnectionsPerIp: 32,
      trustProxy: false,
      metrics: new Metrics({ defaults: false }),
      ...options,
      gc: options.gc ?? DEFAULT_GC,
      rates: options.rates ?? DEFAULT_CONNECTION_RATES,
      retention: options.retention ?? false,
      allowedOrigins: new Set(options.allowedOrigins),
    };
    this.#perIp = new ConnectionCounter(this.#opts.maxConnectionsPerIp);
    this.#opts.metrics.loadedBoards = () => this.#rooms.size;
    this.#wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxMessageBytes });
    this.#heartbeat = setInterval(() => {
      this.#beat();
    }, this.#opts.heartbeatMs);
    this.#heartbeat.unref();
    const gc = this.#opts.gc;
    if (gc) {
      this.#gcTimer = setInterval(() => {
        for (const boardId of this.#rooms.keys()) void this.collect(boardId).catch(() => undefined);
      }, gc.intervalMs);
      this.#gcTimer.unref();
    }
    const retention = this.#opts.retention;
    if (retention) {
      this.#retentionTimer = setInterval(() => {
        void this.deleteInactive().catch((error: unknown) => {
          this.#opts.log.error({ err: error }, 'retention failed');
        });
      }, retention.intervalMs);
      this.#retentionTimer.unref();
    }
  }

  /** Deletes boards inactive for longer than the retention period, except open ones. */
  async deleteInactive(): Promise<readonly string[]> {
    const retention = this.#opts.retention;
    if (!retention) return [];
    const before = new Date(this.#opts.now() - retention.inactiveMs);
    const deleted = await deleteInactiveBoards(this.#opts.db, before, [...this.#rooms.keys()]);
    if (deleted.length > 0) {
      this.#opts.metrics.boardsDeleted.inc({ reason: 'inactive' }, deleted.length);
      this.#opts.log.info({ boards: deleted.length }, 'deleted inactive boards');
    }
    return deleted;
  }

  /**
   * Disconnects everyone on a board whose links were changed (`BAD_TOKEN`) or
   * that was deleted (`BOARD_NOT_FOUND`, and the board leaves memory).
   */
  async revoke(boardId: string, code: 'BAD_TOKEN' | 'BOARD_NOT_FOUND'): Promise<void> {
    // First, so that hellos already past their token check cannot join afterwards.
    this.#generation.set(boardId, (this.#generation.get(boardId) ?? 0) + 1);
    if (code === 'BOARD_NOT_FOUND') this.#deleted.add(boardId);
    const loading = this.#rooms.get(boardId);
    if (!loading) return;
    const room = await loading.catch(() => undefined);
    if (!room) return;
    const message =
      code === 'BAD_TOKEN' ? 'The links of this board were changed' : 'This board was deleted';
    await room.run(() => {
      for (const member of [...room.members]) this.#fail(member, code, message);
      if (code === 'BOARD_NOT_FOUND') this.#rooms.delete(boardId);
    });
  }

  /**
   * Runs tombstone GC and compaction on a loaded board and tells its members
   * which shapes were purged (MR-14). Returns the purged ids.
   */
  async collect(boardId: string): Promise<readonly string[]> {
    const gc = this.#opts.gc;
    const loading = this.#rooms.get(boardId);
    if (!gc || !loading) return [];
    const room = await loading;
    return room.run(async () => {
      const result = await room.gc(this.#opts.db, {
        now: this.#opts.now(),
        replicaTtlMs: gc.replicaTtlMs,
        tombstoneTtlMs: gc.tombstoneTtlMs,
      });
      if (result.purged.length > 0) {
        this.#opts.metrics.purged.inc(result.purged.length);
        this.#broadcast(room, undefined, { type: 'purge', shapes: [...result.purged] });
      }
      if (result.purged.length > 0 || result.compactedOps > 0) {
        this.#opts.log.info(
          { board: boardId, purged: result.purged.length, compacted: result.compactedOps },
          'gc',
        );
      }
      return result.purged;
    });
  }

  /** Number of boards currently loaded in memory. */
  get loadedRooms(): number {
    return this.#rooms.size;
  }

  /** Handles HTTP upgrades on {@link WS_PATH} for the given server. */
  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== WS_PATH) {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      // Cross-site WebSocket hijacking protection (ADR 0005). Non-browser clients send no Origin.
      const origin = req.headers.origin;
      if (origin !== undefined && !this.#opts.allowedOrigins.has(origin)) {
        this.#opts.log.warn({ origin }, 'websocket upgrade from a non-allowed origin');
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const ip = clientIp(req, this.#opts.trustProxy);
      if (this.#perIp.count(ip) >= this.#perIp.max) {
        this.#opts.metrics.rateLimited.inc({ kind: 'ws_connections' });
        this.#opts.log.warn({ ip }, 'too many websocket connections from one address');
        socket.end('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30\r\n\r\n');
        return;
      }
      this.#wss.handleUpgrade(req, socket, head, (ws) => {
        if (!this.#perIp.acquire(ip)) {
          ws.close(1008, 'RATE_LIMIT');
          return;
        }
        ws.once('close', () => {
          this.#perIp.release(ip);
        });
        this.#accept(ws);
      });
    });
  }

  async close(): Promise<void> {
    clearInterval(this.#heartbeat);
    clearInterval(this.#gcTimer);
    clearInterval(this.#retentionTimer);
    for (const timer of this.#idleTimers.values()) clearTimeout(timer);
    for (const ws of this.#wss.clients) ws.close(1001, 'server shutting down');
    await new Promise<void>((resolve) => {
      this.#wss.close(() => {
        resolve();
      });
    });
    await Promise.allSettled(this.#rooms.values());
    this.#rooms.clear();
  }

  // ───────────────────────────── connection lifecycle ─────────────────────────────

  #accept(socket: WebSocket): void {
    const conn: Connection = {
      socket,
      replicaId: '',
      name: '',
      color: '',
      role: 'view',
      room: undefined,
      alive: true,
      limits: this.#newLimits(),
    };
    this.#connections.set(socket, conn);
    this.#opts.metrics.connections.inc();
    const helloTimer = setTimeout(() => {
      this.#fail(conn, 'INVALID_MESSAGE', 'Expected hello');
    }, this.#opts.helloTimeoutMs);
    // Messages are handled one at a time per connection, in arrival order.
    let chain: Promise<void> = Promise.resolve();

    socket.on('pong', () => {
      conn.alive = true;
    });
    socket.on('message', (data: RawData, isBinary: boolean) => {
      if (!this.#admit(conn, rawLength(data))) return;
      chain = chain.then(async () => {
        await this.#throttle(conn);
        if (socket.readyState !== WebSocket.OPEN) return;
        if (isBinary) {
          this.#fail(conn, 'INVALID_MESSAGE', 'Binary frames are not supported');
          return;
        }
        const frame = Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Buffer.concat(data as Buffer[]).toString('utf8');
        const decoded = decodeClientMessage(frame);
        if (!decoded.ok) {
          this.#fail(conn, decoded.code, decoded.error);
          return;
        }
        if (!conn.room) {
          if (decoded.message.type !== 'hello') {
            this.#fail(conn, 'INVALID_MESSAGE', 'The first message must be hello');
            return;
          }
          clearTimeout(helloTimer);
          await this.#hello(conn, decoded.message);
          return;
        }
        if (decoded.message.type === 'ops' && !this.#admitOps(conn, decoded.message.ops.length))
          return;
        await this.#throttle(conn);
        if (!isOpen(socket)) return; // closed while throttled
        await this.#handle(conn, conn.room, decoded.message);
      });
      chain = chain.catch((error: unknown) => {
        this.#opts.log.error({ err: error, board: conn.room?.boardId }, 'sync handler failed');
        this.#fail(conn, 'INTERNAL', 'Internal error');
      });
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      this.#connections.delete(socket);
      this.#opts.metrics.connections.dec();
      this.#leave(conn);
    });
    socket.on('error', (error) => {
      this.#opts.log.warn({ err: error }, 'websocket error');
    });
  }

  async #hello(conn: Connection, hello: HelloMessage): Promise<void> {
    if (hello.protocol < MIN_PROTOCOL_VERSION) {
      this.#fail(
        conn,
        'UPGRADE_REQUIRED',
        `Protocol ${hello.protocol} is no longer supported; reload the app`,
      );
      return;
    }
    if (hello.replicaId === SERVER_REPLICA_ID) {
      this.#fail(conn, 'INVALID_MESSAGE', 'Reserved replica id');
      return;
    }
    const generation = this.#generation.get(hello.board) ?? 0;
    const auth = await authorize(this.#opts.db, hello.board, hello.token);
    if (auth.status === 'not_found' || this.#deleted.has(hello.board)) {
      this.#fail(conn, 'BOARD_NOT_FOUND', 'Board not found');
      return;
    }
    if (auth.status === 'bad_token') {
      this.#fail(conn, 'BAD_TOKEN', 'Invalid token');
      return;
    }
    const room = await this.#room(hello.board);
    // A replica GC gave up on (dead, PLAN §7.3) cannot merge what it kept:
    // it must start over under a new id, after offering its unsent ops.
    const known = await loadReplica(this.#opts.db, hello.board, hello.replicaId);
    const now = this.#opts.now();
    const gc = this.#opts.gc;
    const lastGc = room.lastGcAt;
    if (
      known &&
      gc &&
      lastGc !== null &&
      known.lastSeenAt.getTime() < now - gc.replicaTtlMs &&
      known.lastSeenAt.getTime() < lastGc
    ) {
      this.#fail(
        conn,
        'TOO_FAR_BEHIND',
        'This board was cleaned up while this device was away; reload it',
      );
      return;
    }
    // A replica that may have missed a purge broadcast gets the snapshot,
    // which carries the purged ids (MR-14).
    const missedPurge =
      room.doc.purgedCount > 0 &&
      (!known || lastGc === null || known.lastSeenAt.getTime() < lastGc);
    await recordAck(this.#opts.db, room.boardId, hello.replicaId, hello.vv);
    await touchBoard(this.#opts.db, room.boardId);
    Object.assign(conn, {
      replicaId: hello.replicaId,
      name: hello.name,
      color: hello.color,
      role: auth.role,
      room,
    });

    await room.run(() => {
      // The links changed (or the board was deleted) while this hello was in flight.
      if ((this.#generation.get(room.boardId) ?? 0) !== generation) {
        const deleted = this.#deleted.has(room.boardId);
        this.#fail(
          conn,
          deleted ? 'BOARD_NOT_FOUND' : 'BAD_TOKEN',
          deleted ? 'This board was deleted' : 'The links of this board were changed',
        );
        if (deleted) this.#rooms.delete(room.boardId);
        else if (room.members.size === 0) this.#scheduleEviction(room.boardId);
        return;
      }
      room.members.add(conn);
      // Ops older than the room's snapshot are not in memory: such clients get
      // the snapshot instead and rebase their unsent ops on it (PROTOCOL.md).
      let missing: Op[] = [];
      let snapshot: DocSnapshot | undefined;
      if (missedPurge) {
        snapshot = room.doc.snapshot();
      } else {
        try {
          missing = room.doc.opsSince(hello.vv);
        } catch (error) {
          if (!(error instanceof TooFarBehindError)) throw error;
          snapshot = room.doc.snapshot();
        }
      }
      this.#send(conn, {
        type: 'welcome',
        protocol: PROTOCOL_VERSION,
        vv: room.doc.vv,
        role: auth.role,
        serverTime: this.#opts.now(),
        ...(snapshot ? { snapshot } : {}),
      });
      for (const ops of batchOps(missing)) this.#send(conn, { type: 'ops', ops });
      this.#opts.metrics.opsOut.inc(missing.length);
    });
  }

  async #handle(conn: Connection, room: Room<Connection>, message: ClientMessage): Promise<void> {
    switch (message.type) {
      case 'hello':
        this.#fail(conn, 'INVALID_MESSAGE', 'Already joined');
        return;
      case 'ops': {
        if (conn.role !== 'edit') {
          this.#fail(conn, 'READ_ONLY', 'This link is view-only');
          return;
        }
        const outcome = await room.run(async (): Promise<Rejection | undefined> => {
          const checked = room.validate(conn.replicaId, message.ops);
          if ('reject' in checked) return checked.reject;
          const took = await room.commit(this.#opts.db, checked.ops);
          const metrics = this.#opts.metrics;
          metrics.persist.observe(took.persist);
          metrics.apply.observe(took.apply);
          metrics.opsIn.inc(checked.ops.length);
          if (checked.ops.length > 0)
            this.#broadcast(room, conn, { type: 'ops', ops: checked.ops });
          this.#send(conn, { type: 'ack', vv: room.doc.vv });
          return undefined;
        });
        if (outcome) this.#fail(conn, outcome.code, outcome.message);
        return;
      }
      case 'ack':
        await recordAck(this.#opts.db, room.boardId, conn.replicaId, message.vv);
        return;
      case 'presence': {
        const { type: _type, ...fields } = message;
        // A viewer cannot edit, so it is never typing into a shape or drawing one.
        if (conn.role !== 'edit') {
          delete fields.typing;
          delete fields.draft;
        }
        this.#broadcast(room, conn, {
          type: 'presence',
          replicaId: conn.replicaId,
          name: conn.name,
          color: conn.color,
          ...fields,
        });
        return;
      }
      case 'ping':
        this.#send(
          conn,
          message.t === undefined ? { type: 'pong' } : { type: 'pong', t: message.t },
        );
        return;
      case 'pong':
        return;
    }
  }

  #leave(conn: Connection): void {
    const room = conn.room;
    if (!room || !room.members.delete(conn)) return;
    this.#broadcast(room, conn, { type: 'leave', replicaId: conn.replicaId });
    if (room.members.size === 0) this.#scheduleEviction(room.boardId);
  }

  // ───────────────────────────── rate limits ─────────────────────────────

  #newLimits(): ConnectionLimits | undefined {
    const rates = this.#opts.rates;
    if (!rates) return undefined;
    const now = this.#opts.now();
    return {
      messages: new TokenBucket(rates.messages, now),
      bytes: new TokenBucket(rates.bytes, now),
      ops: new TokenBucket(rates.ops, now),
      notBefore: 0,
      refused: false,
    };
  }

  /** Charges one received frame; false when the connection was refused. */
  #admit(conn: Connection, bytes: number): boolean {
    const limits = conn.limits;
    if (!limits) return true;
    if (limits.refused) return false;
    return this.#charge(conn, limits, [
      [limits.messages, 1],
      [limits.bytes, bytes],
    ]);
  }

  #admitOps(conn: Connection, count: number): boolean {
    const limits = conn.limits;
    if (!limits) return true;
    if (limits.refused) return false;
    return this.#charge(conn, limits, [[limits.ops, count]]);
  }

  #charge(
    conn: Connection,
    limits: ConnectionLimits,
    charges: readonly (readonly [TokenBucket, number])[],
  ): boolean {
    const rates = this.#opts.rates;
    if (!rates) return true;
    const now = this.#opts.now();
    let wait = 0;
    for (const [bucket, n] of charges) {
      // A bucket's delay already includes the debt of the messages queued before this one.
      const delay = bucket.take(n, now, rates.maxDelayMs);
      if (delay === undefined) {
        limits.refused = true;
        this.#opts.metrics.rateLimited.inc({ kind: 'ws_messages' });
        this.#opts.log.warn(
          { board: conn.room?.boardId, replica: conn.replicaId },
          'connection over its rate limit',
        );
        this.#fail(conn, 'RATE_LIMIT', 'Too many messages; slow down');
        return false;
      }
      wait = Math.max(wait, delay);
    }
    limits.notBefore = Math.max(limits.notBefore, now + wait);
    return true;
  }

  /** Holds a throttled connection back until its buckets are out of debt. */
  async #throttle(conn: Connection): Promise<void> {
    const limits = conn.limits;
    if (!limits) return;
    const wait = limits.notBefore - this.#opts.now();
    if (wait > 0) await sleep(wait);
  }

  // ───────────────────────────── rooms ─────────────────────────────

  #room(boardId: string): Promise<Room<Connection>> {
    const timer = this.#idleTimers.get(boardId);
    if (timer) {
      clearTimeout(timer);
      this.#idleTimers.delete(boardId);
    }
    let room = this.#rooms.get(boardId);
    if (!room) {
      room = Room.load<Connection>(this.#opts.db, boardId, {
        snapshotEvery: this.#opts.snapshotEvery,
      });
      this.#rooms.set(boardId, room);
      room.then(
        () => {
          void this.collect(boardId).catch((error: unknown) => {
            this.#opts.log.error({ err: error, board: boardId }, 'gc failed');
          });
        },
        () => this.#rooms.delete(boardId),
      );
    }
    return room;
  }

  #scheduleEviction(boardId: string): void {
    this.#idleTimers.set(
      boardId,
      setTimeout(() => {
        this.#idleTimers.delete(boardId);
        void this.#rooms.get(boardId)?.then((room) => {
          if (room.members.size === 0) this.#rooms.delete(boardId);
        });
      }, this.#opts.roomIdleMs).unref(),
    );
  }

  // ───────────────────────────── sending ─────────────────────────────

  #send(conn: Connection, message: ServerMessage): void {
    if (conn.socket.readyState === WebSocket.OPEN) conn.socket.send(encodeMessage(message));
  }

  #broadcast(room: Room<Connection>, except: Connection | undefined, message: ServerMessage): void {
    const frame = encodeMessage(message);
    let sent = 0;
    for (const member of room.members) {
      if (member !== except && member.socket.readyState === WebSocket.OPEN) {
        member.socket.send(frame);
        sent++;
      }
    }
    if (message.type === 'ops') this.#opts.metrics.opsOut.inc(message.ops.length * sent);
  }

  /** Sends an error; non-retryable and connection-level errors close the socket. */
  #fail(conn: Connection, code: ErrorCode, message: string): void {
    const retryable = RETRYABLE.has(code);
    this.#opts.metrics.syncErrors.inc({ code });
    this.#send(conn, { type: 'error', code, message, retryable });
    conn.socket.close(CLOSE_CODE[code] ?? 1008, code);
  }

  /** Drops peers that did not answer the previous ping (dead TCP connections). */
  #beat(): void {
    for (const conn of this.#connections.values()) {
      if (!conn.alive) {
        conn.socket.terminate();
        continue;
      }
      conn.alive = false;
      conn.socket.ping();
    }
  }
}

function rawLength(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.length;
  if (Array.isArray(data)) return data.reduce((n, b) => n + b.length, 0);
  return data.byteLength;
}

function isOpen(socket: WebSocket): boolean {
  return socket.readyState === WebSocket.OPEN;
}
