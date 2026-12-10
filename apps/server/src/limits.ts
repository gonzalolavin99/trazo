/**
 * Rate limits (docs/PLAN.md §10): token buckets for per-connection traffic,
 * per-IP board creation, and a counter of concurrent connections per IP.
 */
import type { IncomingMessage } from 'node:http';

/** A rate: `perSecond` tokens refill continuously up to `burst`. */
export interface Rate {
  readonly perSecond: number;
  readonly burst: number;
}

/**
 * A token bucket that may go into debt: `take` always succeeds when the debt
 * can be repaid within `maxDelayMs`, and returns how long the caller must wait
 * before acting (0 when tokens were available). Waiting instead of refusing
 * smooths honest bursts (a reconnect flushing its outbox); a sender that keeps
 * going over the rate ends up beyond `maxDelayMs` and is refused.
 */
export class TokenBucket {
  #tokens: number;
  #at: number;

  constructor(
    readonly rate: Rate,
    now: number,
  ) {
    this.#tokens = rate.burst;
    this.#at = now;
  }

  #refill(now: number): void {
    if (now > this.#at) {
      this.#tokens = Math.min(
        this.rate.burst,
        this.#tokens + ((now - this.#at) / 1000) * this.rate.perSecond,
      );
      this.#at = now;
    }
  }

  /** Takes `n` tokens; returns the wait in ms, or `undefined` (nothing taken) if over `maxDelayMs`. */
  take(n: number, now: number, maxDelayMs = 0): number | undefined {
    this.#refill(now);
    const after = this.#tokens - n;
    const delay = after >= 0 ? 0 : (-after / this.rate.perSecond) * 1000;
    if (delay > maxDelayMs) return undefined;
    this.#tokens = after;
    return delay;
  }

  /** True when the bucket is back to full (it can be forgotten). */
  isFull(now: number): boolean {
    this.#refill(now);
    return this.#tokens >= this.rate.burst;
  }
}

/** Token buckets keyed by client (IP); full buckets are swept so the map stays small. */
export class KeyedLimiter {
  readonly #buckets = new Map<string, TokenBucket>();

  constructor(
    readonly rate: Rate,
    private readonly maxKeys = 10_000,
  ) {}

  /** Takes one token for `key`; returns false when the key is over its rate. */
  take(key: string, now: number): boolean {
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      if (this.#buckets.size >= this.maxKeys) this.#sweep(now);
      bucket = new TokenBucket(this.rate, now);
      this.#buckets.set(key, bucket);
    }
    return bucket.take(1, now) !== undefined;
  }

  /** Seconds until `key` gets a token back (for `Retry-After`). */
  retryAfterSeconds(): number {
    return Math.max(1, Math.ceil(1 / this.rate.perSecond));
  }

  get size(): number {
    return this.#buckets.size;
  }

  #sweep(now: number): void {
    for (const [key, bucket] of this.#buckets) if (bucket.isFull(now)) this.#buckets.delete(key);
    // Still full of active keys: forget the oldest rather than grow without bound.
    for (const key of this.#buckets.keys()) {
      if (this.#buckets.size < this.maxKeys) break;
      this.#buckets.delete(key);
    }
  }
}

/** Counts open connections per key. */
export class ConnectionCounter {
  readonly #open = new Map<string, number>();

  constructor(readonly max: number) {}

  /** Registers a connection; false (nothing registered) when the key is at the limit. */
  acquire(key: string): boolean {
    const n = this.#open.get(key) ?? 0;
    if (n >= this.max) return false;
    this.#open.set(key, n + 1);
    return true;
  }

  release(key: string): void {
    const n = (this.#open.get(key) ?? 0) - 1;
    if (n > 0) this.#open.set(key, n);
    else this.#open.delete(key);
  }

  count(key: string): number {
    return this.#open.get(key) ?? 0;
  }
}

/**
 * The client address of a request. Behind a trusted proxy this is the first
 * `X-Forwarded-For` entry, the same rule Fastify applies to HTTP requests
 * (`trustProxy: true`), so HTTP and WebSocket limits agree.
 */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for'];
    const first = (Array.isArray(header) ? header[0] : header)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Per-connection limits of the sync endpoint. */
export interface ConnectionRates {
  /** Every frame, presence and pings included. */
  readonly messages: Rate;
  /** UTF-8 bytes received. */
  readonly bytes: Rate;
  /** Ops received in `ops` messages. */
  readonly ops: Rate;
  /** How long a connection may be held back before it is refused with `RATE_LIMIT`. */
  readonly maxDelayMs: number;
}

/**
 * Defaults sized for honest clients with room to spare: presence is sent at
 * ~20 Hz and ops are coalesced every 50 ms (PLAN §8.4), so a busy tab sends
 * well under 60 messages/s; a reconnect may flush a large outbox at once.
 */
export const DEFAULT_CONNECTION_RATES: ConnectionRates = {
  messages: { perSecond: 60, burst: 300 },
  bytes: { perSecond: 1_000_000, burst: 4_000_000 },
  ops: { perSecond: 2_000, burst: 20_000 },
  maxDelayMs: 2_000,
};
