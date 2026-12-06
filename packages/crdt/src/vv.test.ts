import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbVersionVector } from './testing';
import {
  EMPTY_VV,
  parseVersionVector,
  vvCovers,
  vvDiff,
  vvEquals,
  vvGet,
  vvIncludes,
  vvMeet,
  vvMerge,
  vvSize,
  vvWith,
} from './vv';

describe('version vector', () => {
  it('reads missing entries as 0 and never lowers entries', () => {
    const vv = vvWith(vvWith(EMPTY_VV, 'a', 3), 'a', 2);
    expect(vvGet(vv, 'a')).toBe(3);
    expect(vvGet(vv, 'b')).toBe(0);
    expect(vvGet(vv, 'toString')).toBe(0);
    expect(vvIncludes(vv, { r: 'a', c: 3 })).toBe(true);
    expect(vvIncludes(vv, { r: 'a', c: 4 })).toBe(false);
  });

  it('merge is commutative, associative and idempotent', () => {
    fc.assert(
      fc.property(arbVersionVector, arbVersionVector, arbVersionVector, (a, b, c) => {
        expect(vvMerge(a, b)).toEqual(vvMerge(b, a));
        expect(vvMerge(vvMerge(a, b), c)).toEqual(vvMerge(a, vvMerge(b, c)));
        expect(vvMerge(a, a)).toEqual(a);
      }),
    );
  });

  it('merge is the least upper bound', () => {
    fc.assert(
      fc.property(arbVersionVector, arbVersionVector, (a, b) => {
        const m = vvMerge(a, b);
        expect(vvCovers(m, a) && vvCovers(m, b)).toBe(true);
        expect(vvSize(m)).toBeLessThanOrEqual(vvSize(a) + vvSize(b));
      }),
    );
  });

  it('meet is the greatest lower bound', () => {
    fc.assert(
      fc.property(arbVersionVector, arbVersionVector, arbVersionVector, (a, b, c) => {
        const m = vvMeet([a, b, c]);
        expect(vvCovers(a, m) && vvCovers(b, m) && vvCovers(c, m)).toBe(true);
        expect(vvMeet([a])).toEqual(a);
      }),
    );
    expect(vvMeet([])).toEqual(EMPTY_VV);
  });

  it('diff lists exactly the missing ops', () => {
    fc.assert(
      fc.property(arbVersionVector, arbVersionVector, (have, known) => {
        let patched = known;
        for (const { r, from, to } of vvDiff(have, known)) {
          expect(from).toBe(vvGet(known, r) + 1);
          expect(to).toBe(vvGet(have, r));
          patched = vvWith(patched, r, to);
        }
        expect(vvEquals(patched, vvMerge(have, known))).toBe(true);
        expect(vvDiff(have, vvMerge(have, known))).toEqual([]);
      }),
    );
  });

  it('serializes equal vectors identically regardless of insertion order', () => {
    const x = vvWith(vvWith(EMPTY_VV, 'b', 1), 'a', 2);
    const y = vvWith(vvWith(EMPTY_VV, 'a', 2), 'b', 1);
    expect(JSON.stringify(x)).toBe(JSON.stringify(y));
    expect(JSON.stringify(x)).toBe('{"a":2,"b":1}');
  });

  it('parses untrusted input safely', () => {
    expect(parseVersionVector({ b: 2, a: 1 })).toEqual({ a: 1, b: 2 });
    const proto = parseVersionVector(JSON.parse('{"__proto__": 5}'));
    expect(vvGet(proto, '__proto__')).toBe(5);
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    for (const bad of [null, [], 'x', { a: 0 }, { a: -1 }, { a: 1.5 }, { 'a b': 1 }, { a: '1' }]) {
      expect(() => parseVersionVector(bad)).toThrow(TypeError);
    }
  });
});
