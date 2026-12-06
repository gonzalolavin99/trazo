import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compareOpIds,
  compareTimestamps,
  isReplicaId,
  opIdEquals,
  opIdKey,
  parseOpIdKey,
  replicaIdFromBytes,
} from './ids';

describe('ids', () => {
  it('orders timestamps by lamport, then replica id', () => {
    expect(compareTimestamps({ lamport: 1, r: 'z' }, { lamport: 2, r: 'a' })).toBeLessThan(0);
    expect(compareTimestamps({ lamport: 2, r: 'a' }, { lamport: 2, r: 'b' })).toBeLessThan(0);
    expect(compareTimestamps({ lamport: 2, r: 'b' }, { lamport: 2, r: 'b' })).toBe(0);
  });

  it('timestamp order is a total order (antisymmetric and transitive)', () => {
    const ts = fc.record({ lamport: fc.nat(10), r: fc.constantFrom('a', 'b', 'c') });
    fc.assert(
      fc.property(ts, ts, ts, (a, b, c) => {
        expect(Math.sign(compareTimestamps(a, b)) + Math.sign(compareTimestamps(b, a))).toBe(0);
        if (compareTimestamps(a, b) <= 0 && compareTimestamps(b, c) <= 0) {
          expect(compareTimestamps(a, c)).toBeLessThanOrEqual(0);
        }
      }),
    );
  });

  it('orders op ids by replica, then counter', () => {
    expect(compareOpIds({ r: 'a', c: 9 }, { r: 'b', c: 1 })).toBeLessThan(0);
    expect(compareOpIds({ r: 'a', c: 1 }, { r: 'a', c: 2 })).toBeLessThan(0);
  });

  it('compares op ids for equality', () => {
    expect(opIdEquals({ r: 'a', c: 1 }, { r: 'a', c: 1 })).toBe(true);
    expect(opIdEquals({ r: 'a', c: 1 }, { r: 'a', c: 2 })).toBe(false);
    expect(opIdEquals({ r: 'a', c: 1 }, { r: 'b', c: 1 })).toBe(false);
  });

  it('round-trips op id keys', () => {
    const arbId = fc.record({
      r: fc.stringMatching(/^[A-Za-z0-9_-]{1,22}$/),
      c: fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }),
    });
    fc.assert(
      fc.property(arbId, (id) => {
        expect(parseOpIdKey(opIdKey(id))).toEqual(id);
      }),
    );
  });

  it('rejects malformed op id keys', () => {
    for (const key of ['', '@a', '0@a', '1@', '1.5@a', 'x@a', '1@a b']) {
      expect(() => parseOpIdKey(key)).toThrow();
    }
  });

  it('builds 22-char base64url replica ids from 16 bytes', () => {
    const id = replicaIdFromBytes(new Uint8Array(16).fill(255));
    expect(id).toBe('_____________________w');
    expect(isReplicaId(id)).toBe(true);
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 16, maxLength: 16 }), (bytes) => {
        const rid = replicaIdFromBytes(bytes);
        expect(rid).toHaveLength(22);
        expect(isReplicaId(rid)).toBe(true);
      }),
    );
    const arb16 = fc.uint8Array({ minLength: 16, maxLength: 16 });
    fc.assert(
      fc.property(arb16, arb16, (x, y) => {
        const same = x.every((b, i) => b === y[i]);
        expect(replicaIdFromBytes(x) === replicaIdFromBytes(y)).toBe(same);
      }),
    );
    expect(() => replicaIdFromBytes(new Uint8Array(8))).toThrow();
  });

  it('validates replica ids', () => {
    expect(isReplicaId('abc-_09')).toBe(true);
    expect(isReplicaId('')).toBe(false);
    expect(isReplicaId('a b')).toBe(false);
    expect(isReplicaId(42)).toBe(false);
  });
});
