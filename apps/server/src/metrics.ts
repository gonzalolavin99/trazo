/**
 * Prometheus metrics (docs/PLAN.md §15.3). One registry per server instance,
 * so tests do not share counters; `GET /metrics` serves it.
 */
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/** Seconds; from 1 ms to 2.5 s (a persist p95 over 200 ms is an alert, PLAN §15.3). */
const LATENCY_BUCKETS = [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.5, 1, 2.5];

export class Metrics {
  readonly registry = new Registry();
  /** Read at scrape time; the sync server sets it. */
  loadedBoards: () => number = () => 0;

  readonly connections = new Gauge({
    name: 'trazo_ws_connections',
    help: 'Open WebSocket connections',
    registers: [this.registry],
  });
  readonly boards = new Gauge({
    name: 'trazo_boards_loaded',
    help: 'Boards loaded in memory',
    registers: [this.registry],
    collect: () => {
      this.boards.set(this.loadedBoards());
    },
  });
  readonly opsIn = new Counter({
    name: 'trazo_ops_received_total',
    help: 'Ops accepted from clients',
    registers: [this.registry],
  });
  readonly opsOut = new Counter({
    name: 'trazo_ops_sent_total',
    help: 'Ops sent to clients (broadcasts and catch-up)',
    registers: [this.registry],
  });
  readonly persist = new Histogram({
    name: 'trazo_persist_seconds',
    help: 'Time to store one incoming ops message in Postgres',
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly apply = new Histogram({
    name: 'trazo_apply_seconds',
    help: 'Time to apply one incoming ops message to the in-memory board',
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly purged = new Counter({
    name: 'trazo_gc_purged_shapes_total',
    help: 'Deleted shapes purged by tombstone GC',
    registers: [this.registry],
  });
  readonly rateLimited = new Counter({
    name: 'trazo_rate_limited_total',
    help: 'Requests or connections refused by a rate limit',
    labelNames: ['kind'] as const,
    registers: [this.registry],
  });
  readonly syncErrors = new Counter({
    name: 'trazo_sync_errors_total',
    help: 'Errors sent to sync clients, by code',
    labelNames: ['code'] as const,
    registers: [this.registry],
  });
  readonly boardsDeleted = new Counter({
    name: 'trazo_boards_deleted_total',
    help: 'Boards deleted, by their owner or for inactivity',
    labelNames: ['reason'] as const,
    registers: [this.registry],
  });
  readonly clientErrors = new Counter({
    name: 'trazo_client_errors_total',
    help: 'Errors reported by web clients',
    registers: [this.registry],
  });

  constructor(options: { defaults?: boolean } = {}) {
    if (options.defaults !== false) {
      collectDefaultMetrics({ register: this.registry, prefix: 'trazo_' });
    }
  }
}

/** Seconds elapsed since `start` (from `performance.now()`). */
export const since = (start: number): number => (performance.now() - start) / 1000;
