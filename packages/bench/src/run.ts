/**
 * Engine and sync benchmarks (TZ-27, docs/PLAN.md §11).
 *
 *   npm run bench                     prints a table
 *   npm run bench -- --json out.json  also writes the results (see compare.ts)
 *
 * Every case runs several times after a warm-up and the best time is kept:
 * on shared machines (CI) the minimum is much steadier than the median.
 */
import { writeFileSync } from 'node:fs';
import type { Op } from '@trazo/crdt';
import { Doc, seededRandom } from '@trazo/crdt';
import { LIMITS, batchOps, decodeServerMessage, encodeMessage } from '@trazo/protocol';
import { boardWorkload, shapesBoard } from './workload';

interface Case {
  readonly name: string;
  /** What one run does, for the table. */
  readonly what: string;
  /** Prepares the input (not timed) and returns the timed function. */
  readonly setup: () => () => void;
  readonly runs: number;
  /** Calls per timed run, for short cases; the time reported is per call. */
  readonly repeat?: number;
}

const fresh = (id = 'bench') => new Doc({ replicaId: id, random: seededRandom(3) });

const big = boardWorkload(100_000);
const sync50k = boardWorkload(50_000, 4, 200, 2);
const board10k = shapesBoard(10_000);

/** What a client receives when it joins a board it has never seen: ops in protocol frames. */
function framesOf(ops: readonly Op[]): string[] {
  return batchOps(ops).map((batch) => encodeMessage({ type: 'ops', ops: batch }));
}

const cases: Case[] = [
  {
    name: 'apply-100k',
    what: `apply ${big.ops.length} remote ops (4 people, ${big.shapes} shapes at the end)`,
    runs: 9,
    setup: () => () => {
      const doc = fresh();
      for (let i = 0; i < big.ops.length; i += LIMITS.maxOpsPerMessage) {
        doc.applyRemote(big.ops.slice(i, i + LIMITS.maxOpsPerMessage));
      }
    },
  },
  {
    name: 'materialize-10k',
    what: 'materialize a board of 10 000 shapes',
    runs: 9,
    repeat: 20,
    setup: () => () => {
      board10k.materialize();
    },
  },
  {
    name: 'sync-50k-ops',
    what: `join a ${sync50k.ops.length}-op board from scratch: opsSince, encode, decode, apply`,
    runs: 9,
    setup: () => {
      const server = fresh('server');
      server.applyRemote(sync50k.ops);
      return () => {
        const frames = framesOf(server.opsSince({}));
        const client = fresh('client');
        for (const frame of frames) {
          const decoded = decodeServerMessage(frame);
          if (!decoded.ok || decoded.message.type !== 'ops') throw new Error('bad frame');
          client.applyRemote(decoded.message.ops);
        }
      };
    },
  },
  {
    name: 'sync-50k-snapshot',
    what: `join the same board from a snapshot: snapshot, JSON round trip, fromSnapshot`,
    runs: 9,
    repeat: 5,
    setup: () => {
      const server = fresh('server');
      server.applyRemote(sync50k.ops);
      return () => {
        const json = JSON.stringify(server.snapshot());
        Doc.fromSnapshot(JSON.parse(json) as ReturnType<Doc['snapshot']>, {
          replicaId: 'client',
          random: seededRandom(4),
        });
      };
    },
  },
  {
    name: 'create-20k',
    what: 'create 20 000 shapes locally (each one on top)',
    runs: 9,
    setup: () => () => {
      shapesBoard(20_000);
    },
  },
  {
    name: 'type-10k-chars',
    what: 'type 10 000 characters one by one into one text',
    runs: 9,
    setup: () => () => {
      const doc = fresh();
      const id = doc.create('text', { x: 0, y: 0, w: 100, h: 20 });
      for (let i = 0; i < 10_000; i++) doc.insertText(id, i, 'a');
    },
  },
  {
    name: 'type-10k-backward',
    what: 'type 10 000 characters, each one at the start (Fugue left children)',
    runs: 5,
    setup: () => () => {
      const doc = fresh();
      const id = doc.create('text', { x: 0, y: 0, w: 100, h: 20 });
      for (let i = 0; i < 10_000; i++) doc.insertText(id, 0, 'a');
    },
  },
];

const results: Record<string, number> = {};
for (const c of cases) {
  const run = c.setup();
  run(); // warm-up
  const times: number[] = [];
  const repeat = c.repeat ?? 1;
  for (let i = 0; i < c.runs; i++) {
    const start = performance.now();
    for (let j = 0; j < repeat; j++) run();
    times.push((performance.now() - start) / repeat);
  }
  results[c.name] = Math.round(Math.min(...times) * 10) / 10;
  console.log(`${c.name.padEnd(20)} ${String(results[c.name]).padStart(9)} ms   ${c.what}`);
}

const out = process.argv.indexOf('--json');
if (out >= 0) {
  const path = process.argv[out + 1];
  if (!path) throw new Error('--json needs a file name');
  writeFileSync(path, `${JSON.stringify(results, null, 2)}\n`);
}
