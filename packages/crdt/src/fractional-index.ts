/**
 * Fractional indexing for z-order (docs/PLAN.md §5.3).
 *
 * Keys are base-62 strings that sort with plain string comparison. A key is an
 * *integer part* whose length is encoded by its first character ('a'..'z' for
 * non-negative, 'A'..'Z' for negative) followed by an optional *fraction* that
 * never ends in '0'. Appending or prepending only increments/decrements the
 * integer part, so keys grow logarithmically for those common cases; repeated
 * inserts between the same two neighbours grow by about one character every six
 * inserts (see the rebalance note in docs/MERGE_RULES.md).
 *
 * Based on the algorithm described by David Greenspan ("Implementing Fractional
 * Indexing", Observable, 2020), reimplemented here.
 */

export const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;
const ZERO = '0';
const SMALLEST_INTEGER = 'A' + ZERO.repeat(26);

/** Number of random fraction digits appended by {@link jitteredKeyBetween}. */
export const JITTER_DIGITS = 3;

/** Source of uniformly distributed numbers in [0, 1). Injected; never `Math.random` here. */
export type Random = () => number;

function digit(c: string): number {
  const d = DIGITS.indexOf(c);
  if (d < 0 || c.length !== 1) throw new Error(`Invalid fractional index digit: ${c}`);
  return d;
}

function integerLength(head: string): number {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  if (head >= 'A' && head <= 'Z') return 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  throw new Error(`Invalid fractional index head: ${head}`);
}

function integerPart(key: string): string {
  const len = integerLength(key.charAt(0));
  if (len > key.length) throw new Error(`Invalid fractional index: ${key}`);
  return key.slice(0, len);
}

/** Whether `key` is a well-formed fractional index key. */
export function isValidKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key === SMALLEST_INTEGER) return false;
  try {
    const int = integerPart(key);
    for (const c of key.slice(1)) digit(c);
    return !key.slice(int.length).endsWith(ZERO);
  } catch {
    return false;
  }
}

function assertKey(key: string): void {
  if (!isValidKey(key)) throw new Error('Invalid fractional index: ' + JSON.stringify(key));
}

/** A string strictly between fractions `a` and `b` (b = null means 1). No trailing zeros. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a.charAt(n) || ZERO) === b.charAt(n)) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? digit(a.charAt(0)) : 0;
  const db = b !== null ? digit(b.charAt(0)) : BASE;
  if (db - da > 1) return DIGITS.charAt(Math.round((da + db) / 2));
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS.charAt(da) + midpoint(a.slice(1), null);
}

function incrementInteger(x: string): string | null {
  const head = x.charAt(0);
  const digs = x.slice(1).split('');
  for (let i = digs.length - 1; i >= 0; i--) {
    const d = digit(digs[i] ?? ZERO) + 1;
    if (d < BASE) {
      digs[i] = DIGITS.charAt(d);
      return head + digs.join('');
    }
    digs[i] = ZERO;
  }
  if (head === 'Z') return 'a' + ZERO;
  if (head === 'z') return null;
  const h = String.fromCharCode(head.charCodeAt(0) + 1);
  if (h > 'a') digs.push(ZERO);
  else digs.pop();
  return h + digs.join('');
}

function decrementInteger(x: string): string | null {
  const head = x.charAt(0);
  const digs = x.slice(1).split('');
  const top = DIGITS.charAt(BASE - 1);
  for (let i = digs.length - 1; i >= 0; i--) {
    const d = digit(digs[i] ?? ZERO) - 1;
    if (d >= 0) {
      digs[i] = DIGITS.charAt(d);
      return head + digs.join('');
    }
    digs[i] = top;
  }
  if (head === 'a') return 'Z' + top;
  if (head === 'A') return null;
  const h = String.fromCharCode(head.charCodeAt(0) - 1);
  if (h < 'Z') digs.push(top);
  else digs.pop();
  return h + digs.join('');
}

/**
 * Deterministic key strictly between `a` and `b` (`null` = open end).
 * Throws if `a >= b` or a key is malformed.
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null) assertKey(a);
  if (b !== null) assertKey(b);
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);

  if (a === null) {
    if (b === null) return 'a' + ZERO;
    const ib = integerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST_INTEGER) return ib + midpoint('', fb);
    if (ib < b) return ib;
    // ib > SMALLEST_INTEGER here, so the decrement always succeeds; landing on the
    // reserved smallest integer needs a fraction to stay a valid key.
    const dec = decrementInteger(ib) as string;
    return dec === SMALLEST_INTEGER ? dec + midpoint('', null) : dec;
  }

  const ia = integerPart(a);
  const fa = a.slice(ia.length);
  if (b === null) {
    return incrementInteger(ia) ?? ia + midpoint(fa, null);
  }

  const ib = integerPart(b);
  const fb = b.slice(ib.length);
  if (ia === ib) return ia + midpoint(fa, fb);
  const inc = incrementInteger(ia);
  if (inc === null) throw new Error('keyBetween: cannot increment any further');
  return inc < b ? inc : ia + midpoint(fa, null);
}

/**
 * Key strictly between `a` and `b` with a random fraction suffix, so two replicas
 * inserting at the same spot concurrently almost never produce the same key
 * (equal keys still sort deterministically by shape id, but nothing can be
 * inserted between them).
 */
export function jitteredKeyBetween(a: string | null, b: string | null, random: Random): string {
  const base = keyBetween(a, b);
  // Any suffix keeps the key above `base` (> a). It stays below `b` unless `base`
  // is a prefix of `b`, in which case the suffix must sort below b's remainder.
  const limit = b?.startsWith(base) ? b.slice(base.length) : null;
  for (let attempt = 0; attempt < 8; attempt++) {
    let suffix = '';
    for (let i = 0; i < JITTER_DIGITS - 1; i++) suffix += DIGITS.charAt(randomInt(random, BASE));
    suffix += DIGITS.charAt(1 + randomInt(random, BASE - 1)); // never a trailing zero
    if (limit === null || suffix < limit) return base + suffix;
  }
  return base + midpoint('', limit);
}

function randomInt(random: Random, n: number): number {
  const x = random();
  if (!(x >= 0 && x < 1)) throw new RangeError(`random() must return a number in [0, 1): ${x}`);
  return Math.floor(x * n);
}

/** `n` evenly spread keys between `a` and `b`, in order (e.g. for paste or initial load). */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  if (b === null) {
    const out: string[] = [];
    let prev = a;
    for (let i = 0; i < n; i++) out.push((prev = keyBetween(prev, null)));
    return out;
  }
  if (a === null) {
    const out: string[] = [];
    let next: string = b;
    for (let i = 0; i < n; i++) out.unshift((next = keyBetween(null, next)));
    return out;
  }
  const mid = Math.floor(n / 2);
  const c = keyBetween(a, b);
  return [...keysBetween(a, c, mid), c, ...keysBetween(c, b, n - mid - 1)];
}
