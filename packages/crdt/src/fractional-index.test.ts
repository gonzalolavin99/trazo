import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DIGITS,
  JITTER_DIGITS,
  isValidKey,
  jitteredKeyBetween,
  keyBetween,
  keysBetween,
} from './fractional-index';
import { seededRandom } from './testing';

/** Generates a sorted pair of distinct valid keys by building them with the algorithm itself. */
const arbKeyPair = fc.array(fc.nat(), { minLength: 2, maxLength: 40 }).map((steps) => {
  const keys: string[] = [];
  for (const pick of steps) {
    if (keys.length === 0) {
      keys.push(keyBetween(null, null));
      continue;
    }
    const i = pick % (keys.length + 1);
    const lo = i === 0 ? null : (keys[i - 1] ?? null);
    const hi = i === keys.length ? null : (keys[i] ?? null);
    keys.splice(i, 0, keyBetween(lo, hi));
  }
  return keys;
});

describe('fractional index', () => {
  it('digits are in ascending code unit order', () => {
    expect(DIGITS.split('').sort().join('')).toBe(DIGITS);
  });

  it('starts at a0 and appends/prepends', () => {
    expect(keyBetween(null, null)).toBe('a0');
    expect(keyBetween('a0', null)).toBe('a1');
    expect(keyBetween(null, 'a0')).toBe('Zz');
    expect(keyBetween('a0', 'a1')).toBe('a0V');
    expect(keyBetween('az', null)).toBe('b00');
    expect(keyBetween(null, 'b00')).toBe('az');
  });

  it('every generated key is valid and strictly between its neighbours', () => {
    fc.assert(
      fc.property(arbKeyPair, (keys) => {
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i] ?? '';
          expect(isValidKey(k)).toBe(true);
          if (i > 0) expect((keys[i - 1] ?? '') < k).toBe(true);
        }
      }),
    );
  });

  it('jittered keys are valid and strictly between their neighbours', () => {
    fc.assert(
      fc.property(arbKeyPair, fc.integer(), fc.nat(), (keys, seed, pick) => {
        const random = seededRandom(seed);
        const i = pick % (keys.length + 1);
        const lo = i === 0 ? null : (keys[i - 1] ?? null);
        const hi = i === keys.length ? null : (keys[i] ?? null);
        const k = jitteredKeyBetween(lo, hi, random);
        expect(isValidKey(k)).toBe(true);
        if (lo !== null) expect(lo < k).toBe(true);
        if (hi !== null) expect(k < hi).toBe(true);
      }),
    );
  });

  it('jitter makes concurrent inserts at the same spot almost always distinct', () => {
    const r1 = seededRandom(1);
    const r2 = seededRandom(2);
    let collisions = 0;
    for (let i = 0; i < 1000; i++) {
      if (jitteredKeyBetween('a0', 'a1', r1) === jitteredKeyBetween('a0', 'a1', r2)) collisions++;
    }
    expect(collisions).toBeLessThan(5);
    expect(jitteredKeyBetween('a0', 'a1', r1)).toHaveLength(3 + JITTER_DIGITS);
  });

  it('jitter respects a tight upper bound that extends the base key', () => {
    // keyBetween('a0V', 'a0W1') = 'a0W', a prefix of the upper bound: the suffix must sort below '1'.
    expect(keyBetween('a0V', 'a0W1')).toBe('a0W');
    const high = jitteredKeyBetween('a0V', 'a0W1', () => 0.99); // every attempt too big → fallback
    expect(high).toBe('a0W0V');
    const low = jitteredKeyBetween('a0V', 'a0W1', () => 0);
    expect('a0V' < low && low < 'a0W1').toBe(true);
  });

  it('keys stay short when repeatedly inserting at the front or the back', () => {
    let front = keyBetween(null, null);
    let back = front;
    for (let i = 0; i < 10_000; i++) {
      front = keyBetween(null, front);
      back = keyBetween(back, null);
    }
    expect(front.length).toBeLessThanOrEqual(4);
    expect(back.length).toBeLessThanOrEqual(4);
  });

  it('documents linear growth when always inserting right after the same key', () => {
    let hi = 'a1';
    for (let i = 0; i < 600; i++) hi = keyBetween('a0', hi);
    // ~1 char per log2(62) ≈ 6 inserts; a rebalance would be needed for pathological use.
    expect(hi.length).toBeGreaterThan(50);
    expect(hi.length).toBeLessThan(150);
  });

  it('keysBetween returns n ordered keys within the bounds', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<[string | null, string | null]>(
          [null, null],
          ['a0', null],
          [null, 'a0'],
          ['a0', 'a1'],
          ['a0', 'a0V'],
        ),
        fc.nat(50),
        ([a, b], n) => {
          const keys = keysBetween(a, b, n);
          expect(keys).toHaveLength(n);
          const all = [a ?? '', ...keys, ...(b === null ? [] : [b])];
          for (let i = 1; i < all.length; i++)
            expect((all[i - 1] ?? '') < (all[i] ?? '')).toBe(true);
        },
      ),
    );
  });

  it('handles the extremes of the integer range', () => {
    const smallest = 'A' + '0'.repeat(26);
    const largest = 'z' + 'z'.repeat(26);
    expect(keyBetween('Zz', null)).toBe('a0');
    expect(keyBetween(largest, null)).toBe(largest + 'V');
    expect(keyBetween(null, smallest + '1')).toBe(smallest + '0V');
    expect(keyBetween(null, 'A' + '0'.repeat(25) + '1')).toBe(smallest + 'V');
    expect(keyBetween('b00', 'b01')).toBe('b00V');
  });

  it('rejects invalid input', () => {
    expect(() => keyBetween('a1', 'a0')).toThrow();
    expect(() => keyBetween('a0', 'a0')).toThrow();
    expect(() => keyBetween('a10', null)).toThrow(); // trailing zero
    expect(() => keyBetween('', null)).toThrow();
    expect(() => jitteredKeyBetween('a0', null, () => 1)).toThrow(RangeError);
    for (const bad of ['', 'a', 'a0 ', '!0', 'A00000000000000000000000000', 42, null]) {
      expect(isValidKey(bad)).toBe(false);
    }
  });
});
