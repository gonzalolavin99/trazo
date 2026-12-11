/**
 * WebSocket sync client (docs/PROTOCOL.md, docs/PLAN.md §6, §8.2).
 *
 * Keeps one replica (`doc`) in sync with the server: sends `hello` with its
 * version vector, pushes local ops the server has not acknowledged, applies
 * remote ops, and reconnects with exponential backoff + full jitter.
 * Framework-agnostic: React reads it through `onStatus` / `onDoc`.
 */
import type { DocSnapshot, Op, VersionVector } from '@trazo/crdt';
import { Doc, TooFarBehindError, vvGet, vvMerge } from '@trazo/crdt';
import type { ErrorCode, ServerMessage } from '@trazo/protocol';
import { PROTOCOL_VERSION, batchOps, decodeServerMessage, encodeMessage } from '@trazo/protocol';

export type SyncStatus =
  | { readonly kind: 'connecting'; readonly pending: number }
  | { readonly kind: 'online'; readonly pending: number }
  | { readonly kind: 'offline'; readonly pending: number; readonly retryInMs: number }
  | { readonly kind: 'error'; readonly code: ErrorCode; readonly message: string };

/** The subset of the browser WebSocket used here (injectable for tests). */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SyncClientOptions {
  readonly url: string;
  readonly boardId: string;
  readonly token: string;
  readonly name: string;
  readonly color: string;
  readonly doc: Doc;
  /** Uniform numbers in [0, 1): backoff jitter and the engine RNG after a snapshot. */
  readonly random: () => number;
  readonly createSocket?: (url: string) => SocketLike;
  /** Delay before pushing local ops, so bursts go out as one message. */
  readonly flushMs?: number;
  /** How often the client reports what it has applied (for GC). */
  readonly ackMs?: number;
  readonly backoff?: { readonly baseMs: number; readonly capMs: number };
}

const OPEN = 1;

export class SyncClient {
  #doc: Doc;
  #socket: SocketLike | undefined;
  #welcomed = false;
  #inFlight = false;
  #stopped = false;
  #attempt = 0;
  /** What the server has durably stored (from welcome and acks). */
  #serverVv: VersionVector = {};
  /** What the server holds of other replicas: its vv at welcome and acks, plus ops it sent. */
  #heard: VersionVector = {};
  #status: SyncStatus = { kind: 'connecting', pending: 0 };
  #flushTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #ackTimer: ReturnType<typeof setInterval> | undefined;
  #ackedVv: VersionVector = {};
  #unsubscribeDoc: () => void;
  readonly #statusListeners = new Set<(s: SyncStatus) => void>();
  readonly #docListeners = new Set<(d: Doc) => void>();
  readonly #messageListeners = new Set<(m: ServerMessage) => void>();
  readonly #opts: Required<Omit<SyncClientOptions, 'doc'>>;

  constructor(options: SyncClientOptions) {
    this.#opts = {
      createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
      flushMs: 50,
      ackMs: 5000,
      backoff: { baseMs: 500, capMs: 30_000 },
      ...options,
    };
    this.#doc = options.doc;
    this.#unsubscribeDoc = this.#watch(this.#doc);
  }

  get doc(): Doc {
    return this.#doc;
  }

  get status(): SyncStatus {
    return this.#status;
  }

  /** Local ops not yet acknowledged by the server. */
  get pending(): number {
    return vvGet(this.#doc.vv, this.#doc.replicaId) - vvGet(this.#serverVv, this.#doc.replicaId);
  }

  /** Own ops the server has not acknowledged (offered for download on TOO_FAR_BEHIND). */
  unsentOps(): Op[] {
    try {
      return this.#ownSince(this.#serverVv);
    } catch (error) {
      if (error instanceof TooFarBehindError) return [];
      throw error;
    }
  }

  onStatus(listener: (s: SyncStatus) => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  /** Fires when the document is replaced (server sent a snapshot). */
  onDoc(listener: (d: Doc) => void): () => void {
    this.#docListeners.add(listener);
    return () => this.#docListeners.delete(listener);
  }

  /** Every valid server message (presence consumers, debugging). */
  onMessage(listener: (m: ServerMessage) => void): () => void {
    this.#messageListeners.add(listener);
    return () => this.#messageListeners.delete(listener);
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
    this.#ackTimer = setInterval(() => {
      this.#sendAck();
    }, this.#opts.ackMs);
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#flushTimer);
    clearTimeout(this.#retryTimer);
    clearInterval(this.#ackTimer);
    this.#unsubscribeDoc();
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(1000, 'bye');
  }

  /** Sends an ephemeral presence update if connected. */
  sendPresence(
    fields: Omit<Extract<Parameters<typeof encodeMessage>[0], { type: 'presence' }>, 'type'>,
  ): void {
    if (this.#welcomed) this.#send({ type: 'presence', ...fields });
  }

  // ───────────────────────────── connection ─────────────────────────────

  #connect(): void {
    this.#welcomed = false;
    this.#inFlight = false;
    this.#setStatus({ kind: 'connecting', pending: this.pending });
    const socket = this.#opts.createSocket(this.#opts.url);
    this.#socket = socket;
    socket.onopen = () => {
      this.#send({
        type: 'hello',
        protocol: PROTOCOL_VERSION,
        board: this.#opts.boardId,
        replicaId: this.#doc.replicaId,
        vv: this.#doc.vv,
        token: this.#opts.token,
        name: this.#opts.name,
        color: this.#opts.color,
      });
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      const decoded = decodeServerMessage(event.data);
      if (decoded.ok) this.#handle(decoded.message);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      this.#scheduleReconnect();
    };
    socket.onerror = () => {
      // A close event always follows; reconnection is handled there.
    };
  }

  #scheduleReconnect(): void {
    if (this.#stopped || this.#status.kind === 'error') return;
    const { baseMs, capMs } = this.#opts.backoff;
    const ceiling = Math.min(capMs, baseMs * 2 ** this.#attempt);
    const delay = Math.floor(this.#opts.random() * ceiling); // full jitter
    this.#attempt++;
    this.#setStatus({ kind: 'offline', pending: this.pending, retryInMs: delay });
    this.#retryTimer = setTimeout(() => {
      this.#connect();
    }, delay);
  }

  #handle(message: ServerMessage): void {
    switch (message.type) {
      case 'welcome':
        this.#attempt = 0;
        if (message.snapshot) this.#rebase(message.snapshot, message.vv);
        this.#serverVv = message.vv;
        this.#heard = message.vv;
        this.#welcomed = true;
        this.#online();
        this.#flush();
        break;
      case 'ops': {
        this.#doc.applyRemote(message.ops);
        const top: Record<string, number> = {};
        for (const op of message.ops) top[op.id.r] = Math.max(top[op.id.r] ?? 0, op.id.c);
        this.#heard = vvMerge(this.#heard, top);
        // Own ops may have been waiting for these (a seeded replica, see #flush).
        if (this.pending > 0) this.#flush();
        break;
      }
      case 'ack':
        this.#serverVv = vvMerge(this.#serverVv, message.vv);
        this.#heard = vvMerge(this.#heard, message.vv);
        this.#inFlight = false;
        this.#online();
        if (this.pending > 0) this.#flush();
        break;
      case 'error':
        if (message.retryable) {
          this.#socket?.close(4000, message.code);
        } else {
          this.#setStatus({ kind: 'error', code: message.code, message: message.message });
        }
        break;
      case 'purge':
        // GC removed these shapes on the server (MR-14): every replica drops them.
        this.#doc.purge(message.shapes);
        break;
      case 'ping':
        this.#send(message.t === undefined ? { type: 'pong' } : { type: 'pong', t: message.t });
        break;
      default:
        break;
    }
    this.#messageListeners.forEach((l) => {
      l(message);
    });
  }

  /**
   * Own ops after `vv`. Only this replica's range is asked for: a doc seeded
   * from another tab's copy has no log of that tab's ops (Doc.fromSnapshot).
   */
  #ownSince(vv: VersionVector): Op[] {
    const me = this.#doc.replicaId;
    return this.#doc.opsSince({ ...this.#doc.vv, [me]: vvGet(vv, me) });
  }

  /** Replaces the doc with the server's snapshot, keeping local ops it lacks. */
  #rebase(snapshot: DocSnapshot, serverVv: VersionVector): void {
    let local: Op[] = [];
    try {
      local = this.#ownSince(serverVv);
    } catch (error) {
      if (!(error instanceof TooFarBehindError)) throw error;
    }
    const next = Doc.fromSnapshot(snapshot, {
      replicaId: this.#doc.replicaId,
      random: this.#opts.random,
    });
    next.applyRemote(local);
    this.#unsubscribeDoc();
    this.#doc = next;
    this.#unsubscribeDoc = this.#watch(next);
    this.#docListeners.forEach((l) => {
      l(next);
    });
  }

  // ───────────────────────────── pushing ─────────────────────────────

  #watch(doc: Doc): () => void {
    return doc.onChange((event) => {
      if (event.origin !== 'local') return;
      this.#online();
      if (this.#flushTimer === undefined) {
        this.#flushTimer = setTimeout(() => {
          this.#flushTimer = undefined;
          this.#flush();
        }, this.#opts.flushMs);
      }
    });
  }

  #flush(): void {
    if (!this.#welcomed || this.#inFlight || this.#socket?.readyState !== OPEN) return;
    // A replica seeded from another tab's copy (seedDoc) may hold that tab's
    // unsent ops; its own ops can depend on them, and the server refuses ops
    // that reference what it has not got. Wait until the server has them.
    for (const [r, c] of Object.entries(this.#doc.vv)) {
      if (r !== this.#doc.replicaId && c > vvGet(this.#heard, r)) return;
    }
    // One message at a time, within the protocol's count and byte limits.
    const own = batchOps(this.#ownSince(this.#serverVv))[0];
    if (!own) return;
    this.#inFlight = true;
    this.#send({ type: 'ops', ops: own });
  }

  #sendAck(): void {
    if (!this.#welcomed || this.#ackedVv === this.#doc.vv) return;
    this.#ackedVv = this.#doc.vv;
    this.#send({ type: 'ack', vv: this.#doc.vv });
  }

  #send(message: Parameters<typeof encodeMessage>[0]): void {
    if (this.#socket?.readyState === OPEN) this.#socket.send(encodeMessage(message));
  }

  #online(): void {
    if (this.#welcomed) this.#setStatus({ kind: 'online', pending: this.pending });
    else if (this.#status.kind !== 'error')
      this.#setStatus({ ...this.#status, pending: this.pending });
  }

  #setStatus(status: SyncStatus): void {
    this.#status = status;
    this.#statusListeners.forEach((l) => {
      l(status);
    });
  }
}
