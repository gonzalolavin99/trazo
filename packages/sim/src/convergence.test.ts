import type { Op } from '@trazo/crdt';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Action } from './index';
import { Simulation, arbActions } from './index';

/** `FUZZ_RUNS=5000 pnpm test:fuzz` for the nightly job; reproduce with `FC_SEED` + `FC_PATH`. */
const RUNS = Number(process.env.FUZZ_RUNS ?? 200);
const seedFromEnv = process.env.FC_SEED === undefined ? {} : { seed: Number(process.env.FC_SEED) };
const pathFromEnv = process.env.FC_PATH === undefined ? {} : { path: process.env.FC_PATH };

let totalEdits = 0;

function converges(replicas: number, actions: readonly Action[]): void {
  const sim = new Simulation({ replicas }).run(actions).settle();
  totalEdits += sim.edits;
  const divergences = sim.divergences();
  expect(divergences, JSON.stringify(divergences[0])).toEqual([]);
  expect(sim.docs.every((d) => d.bufferedCount === 0)).toBe(true);
}

describe('convergence under network chaos', () => {
  it('all replicas converge after the network heals (2–8 replicas)', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 8 }), arbActions({ maxLength: 300 }), converges),
      { numRuns: RUNS, ...seedFromEnv, ...pathFromEnv },
    );
  });

  it('converges on long histories (thousands of ops)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 4 }),
        arbActions({ minLength: 2000, maxLength: 6000 }),
        converges,
      ),
      { numRuns: Math.max(5, Math.floor(RUNS / 20)), ...seedFromEnv },
    );
    // Guard against the generator silently producing tiny scripts.
    expect(totalEdits).toBeGreaterThan(5 * 1000);
  });

  it('is deterministic: the same script gives the same final state', () => {
    fc.assert(
      fc.property(arbActions({ maxLength: 200 }), (actions) => {
        const a = new Simulation({ replicas: 3 }).run(actions).settle();
        const b = new Simulation({ replicas: 3 }).run(actions).settle();
        expect(a.docs[0]?.materialize()).toEqual(b.docs[0]?.materialize());
      }),
      { numRuns: 50 },
    );
  });
});

describe('the harness catches bugs and shrinks them', () => {
  it('finds a divergence injected into one replica and shrinks it to a handful of actions', () => {
    // Injected bug: replica 1 silently ignores remote deletes.
    const buggy = (replica: number, ops: readonly Op[]) =>
      replica === 1 ? ops.filter((op) => op.kind !== 'delete') : ops;
    const result = fc.check(
      fc.property(arbActions({ maxLength: 200 }), (actions) => {
        const sim = new Simulation({ replicas: 2, corruptIncoming: buggy }).run(actions).settle();
        return sim.divergences().length === 0;
      }),
      { numRuns: 500, seed: 42 },
    );
    expect(result.failed).toBe(true);
    const [shrunk] = result.counterexample ?? [[]];
    // Minimal story: replica 0 creates and deletes a shape (2 edits), replica 1 hears about it.
    expect(shrunk.length).toBeLessThanOrEqual(4);
    expect(shrunk.filter((a) => a.kind === 'edit').length).toBeGreaterThanOrEqual(1);
  });

  it('simulates partitions, drops and duplicates without losing ops', () => {
    const sim = new Simulation({ replicas: 3 });
    sim.run([
      { kind: 'edit', replica: 0, seed: 1 },
      { kind: 'partition', a: 0, b: 1 },
      { kind: 'send', from: 0, to: 1, duplicate: false }, // blocked
      { kind: 'send', from: 0, to: 2, duplicate: true },
      { kind: 'drop', pick: 0 },
      { kind: 'deliver', pick: 0 },
      { kind: 'deliver', pick: 0 }, // nothing left: no-op
      { kind: 'send', from: 1, to: 1, duplicate: false }, // self: no-op
    ]);
    expect(sim.docs[1]?.vv).toEqual({});
    expect(sim.docs[2]?.vv).toEqual({ r0: 1 });
    sim.step({ kind: 'heal' });
    sim.settle();
    expect(sim.divergences()).toEqual([]);
    expect(sim.edits).toBe(1);
    expect(sim.inFlight).toBe(0);
    expect(() => new Simulation({ replicas: 0 })).toThrow(RangeError);
  });
});
