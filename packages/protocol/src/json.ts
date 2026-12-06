import type { Json } from '@trazo/crdt';
import { LIMITS } from './limits';

/**
 * Whether `value` is plain JSON within the size limits: finite numbers, bounded
 * strings, depth and node count. Rejects `undefined`, functions, NaN, class
 * instances and cycles.
 */
export function isBoundedJson(value: unknown): value is Json {
  let nodes = 0;
  const visit = (v: unknown, depth: number): boolean => {
    if (++nodes > LIMITS.maxJsonNodes || depth > LIMITS.maxJsonDepth) return false;
    if (v === null || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v === 'string') return v.length <= LIMITS.maxStringLength;
    if (Array.isArray(v)) return v.every((x) => visit(x, depth + 1));
    if (typeof v === 'object') {
      const proto: unknown = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return false;
      return Object.values(v).every((x) => visit(x, depth + 1));
    }
    return false;
  };
  return visit(value, 0);
}

/** UTF-8 byte length of a string without allocating (works in Node and browsers). */
export function utf8Length(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
