/** A scripted protocol client for integration tests. */
import { Doc, seededRandom } from '@trazo/crdt';
import type { ClientMessage, ServerMessage } from '@trazo/protocol';
import { PROTOCOL_VERSION, decodeServerMessage, encodeMessage } from '@trazo/protocol';
import { WebSocket } from 'ws';

type Of<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

export class TestClient {
  doc: Doc;
  readonly received: ServerMessage[] = [];
  #waiters: { test: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  closed: Promise<{ code: number; reason: string }>;

  private constructor(
    readonly socket: WebSocket,
    readonly replicaId: string,
  ) {
    this.doc = new Doc({ replicaId, random: seededRandom(replicaId.length * 7919) });
    socket.on('message', (data) => {
      const decoded = decodeServerMessage((data as Buffer).toString('utf8'));
      if (!decoded.ok) throw new Error(`Server sent an invalid message: ${decoded.error}`);
      const message = decoded.message;
      this.received.push(message);
      if (message.type === 'welcome' && message.snapshot) {
        // Rebase local ops the server does not have on top of the snapshot.
        const local = this.doc.opsSince(message.vv).filter((op) => op.id.r === replicaId);
        this.doc = Doc.fromSnapshot(message.snapshot, { replicaId, random: seededRandom(1) });
        this.doc.applyRemote(local);
      }
      if (message.type === 'ops') this.doc.applyRemote(message.ops);
      if (message.type === 'purge') this.doc.purge(message.shapes);
      const i = this.#waiters.findIndex((w) => w.test(message));
      if (i >= 0) this.#waiters.splice(i, 1)[0]?.resolve(message);
    });
    this.closed = new Promise((resolve) => {
      socket.on('close', (code, reason) => {
        resolve({ code, reason: reason.toString() });
      });
    });
  }

  static async connect(
    url: string,
    replicaId: string,
    headers: Record<string, string> = {},
  ): Promise<TestClient> {
    const socket = new WebSocket(url, { headers });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => {
        resolve();
      });
      socket.once('error', reject);
    });
    return new TestClient(socket, replicaId);
  }

  send(message: ClientMessage | Record<string, unknown>): void {
    this.socket.send(
      typeof message === 'string' ? message : encodeMessage(message as ClientMessage),
    );
  }

  hello(board: string, token: string, overrides: Partial<ClientMessage> = {}): void {
    this.send({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      board,
      replicaId: this.replicaId,
      vv: this.doc.vv,
      token,
      name: `user ${this.replicaId}`,
      color: '#336699',
      ...overrides,
    });
  }

  /** Sends every local op the server has not acknowledged and waits for the ack. */
  async push(serverVv: Record<string, number> = {}): Promise<Of<'ack'>> {
    const ops = this.doc.opsSince(serverVv).filter((op) => op.id.r === this.replicaId);
    const ack = this.next('ack');
    this.send({ type: 'ops', ops });
    return ack;
  }

  /** Resolves with the next message of `type` (already received ones are not reused). */
  next<T extends ServerMessage['type']>(type: T, timeoutMs = 3000): Promise<Of<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${type}`));
      }, timeoutMs);
      this.#waiters.push({
        test: (m) => m.type === type,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as Of<T>);
        },
      });
    });
  }

  /** Waits until the local doc has applied everything in `vv`. */
  async until(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error('Condition not met in time');
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  close(): void {
    this.socket.close();
  }
}
