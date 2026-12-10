/**
 * Presence (docs/PLAN.md §8.4): who else is on the board, where their cursor
 * is, what they selected, what they are typing in. Ephemeral: never stored,
 * dropped after 30 s without news, and sent at most 20 times a second.
 */
import type { ServerMessage } from '@trazo/protocol';
import { LIMITS, PRESENCE_HZ } from '@trazo/protocol';

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Peer {
  readonly replicaId: string;
  readonly name: string;
  readonly color: string;
  readonly cursor: Point | null;
  readonly selection: readonly string[];
  readonly typing: string | null;
  readonly updatedAt: number;
}

export interface PresenceFields {
  readonly cursor?: Point | null;
  readonly selection?: readonly string[];
  readonly typing?: string | null;
}

/** Peers silent for this long are dropped. */
export const PEER_TTL_MS = 30_000;
/** Unchanged presence is re-sent this often, so newcomers and the TTL see us. */
export const KEEPALIVE_MS = 10_000;

type PresenceMessage = Extract<ServerMessage, { type: 'presence' }>;

export class PresenceStore {
  #peers: ReadonlyMap<string, Peer> = new Map();
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getPeers = (): ReadonlyMap<string, Peer> => this.#peers;

  /** Feeds a server message; ignores everything but presence and leave. */
  handle(message: ServerMessage): void {
    if (message.type === 'presence') this.#upsert(message);
    else if (message.type === 'leave') this.#remove(message.replicaId);
  }

  /** Drops peers past their TTL; call periodically. */
  expire(): void {
    const cutoff = this.#now() - PEER_TTL_MS;
    const kept = [...this.#peers.values()].filter((p) => p.updatedAt >= cutoff);
    if (kept.length !== this.#peers.size) this.#set(new Map(kept.map((p) => [p.replicaId, p])));
  }

  clear(): void {
    if (this.#peers.size > 0) this.#set(new Map());
  }

  #upsert(m: PresenceMessage): void {
    const prev = this.#peers.get(m.replicaId);
    // Absent fields keep their previous value: senders only send what changed.
    const peer: Peer = {
      replicaId: m.replicaId,
      name: m.name,
      color: m.color,
      cursor: m.cursor === undefined ? (prev?.cursor ?? null) : m.cursor,
      selection: m.selection ?? prev?.selection ?? [],
      typing: m.typing === undefined ? (prev?.typing ?? null) : m.typing,
      updatedAt: this.#now(),
    };
    const next = new Map(this.#peers);
    next.set(m.replicaId, peer);
    this.#set(next);
  }

  #remove(id: string): void {
    if (!this.#peers.has(id)) return;
    const next = new Map(this.#peers);
    next.delete(id);
    this.#set(next);
  }

  #set(peers: ReadonlyMap<string, Peer>): void {
    this.#peers = peers;
    this.#listeners.forEach((l) => {
      l();
    });
  }
}

/**
 * Coalesces presence updates: at most one message per 1/PRESENCE_HZ s, with
 * only the fields that changed since the last one, plus a full keepalive.
 */
export class PresenceSender {
  readonly #send: (fields: PresenceFields) => void;
  #state: Required<PresenceFields> = { cursor: null, selection: [], typing: null };
  #sent: Required<PresenceFields> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #keepalive: ReturnType<typeof setInterval> | undefined;
  #lastSentAt = -Infinity;
  readonly #now: () => number;

  constructor(send: (fields: PresenceFields) => void, now: () => number = Date.now) {
    this.#send = send;
    this.#now = now;
  }

  start(): void {
    this.#keepalive = setInterval(() => {
      this.#sent = null; // force a full message
      this.#flush();
    }, KEEPALIVE_MS);
  }

  stop(): void {
    clearTimeout(this.#timer);
    clearInterval(this.#keepalive);
  }

  /** After a reconnect the server forgot us: send everything again. */
  resend(): void {
    this.#sent = null;
    this.#flush();
  }

  update(fields: PresenceFields): void {
    // Peers only highlight a selection: past the protocol limit, show its first
    // part rather than have the server refuse the message (and the connection).
    const selection = fields.selection;
    const shared =
      selection && selection.length > LIMITS.maxSelection
        ? { ...fields, selection: selection.slice(0, LIMITS.maxSelection) }
        : fields;
    this.#state = { ...this.#state, ...shared };
    if (this.#timer !== undefined) return;
    const wait = Math.max(0, this.#lastSentAt + 1000 / PRESENCE_HZ - this.#now());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#flush();
    }, wait);
  }

  #flush(): void {
    const s = this.#state;
    const prev = this.#sent;
    const diff: { -readonly [K in keyof PresenceFields]: PresenceFields[K] } = {};
    if (!prev || !sameCursor(prev.cursor, s.cursor)) diff.cursor = s.cursor;
    if (!prev || !sameList(prev.selection, s.selection)) diff.selection = s.selection;
    if (!prev || prev.typing !== s.typing) diff.typing = s.typing;
    if (Object.keys(diff).length === 0) return;
    this.#sent = s;
    this.#lastSentAt = this.#now();
    this.#send(diff);
  }
}

const sameCursor = (a: Point | null | undefined, b: Point | null | undefined) =>
  a === b ||
  (a !== null && a !== undefined && b !== null && b !== undefined && a.x === b.x && a.y === b.y);

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
