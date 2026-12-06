/**
 * Bridges a <textarea> (UTF-16 indices) and the RGA text (code-point indices,
 * MR-10). Pure, for tests.
 */
import { codePoints } from '@trazo/crdt';

/** Code-point index of a UTF-16 offset (an offset inside a pair counts as after it). */
export function toCodePoint(s: string, utf16: number): number {
  let cp = 0;
  for (let i = 0; i < utf16 && i < s.length; cp++) {
    const code = s.charCodeAt(i);
    i += code >= 0xd800 && code <= 0xdbff && i + 1 < s.length ? 2 : 1;
  }
  return cp;
}

/** UTF-16 offset of a code-point index. */
export function toUtf16(s: string, cp: number): number {
  let i = 0;
  for (let n = 0; n < cp && i < s.length; n++) {
    const code = s.charCodeAt(i);
    i += code >= 0xd800 && code <= 0xdbff && i + 1 < s.length ? 2 : 1;
  }
  return i;
}

export interface TextEdit {
  /** Code-point range of `before` that is replaced. */
  readonly start: number;
  readonly end: number;
  readonly insert: string;
}

/**
 * The single replacement that turns `before` into `after`: longest common
 * prefix, then longest common suffix. `cursor` (code points, in `after`)
 * disambiguates repeated characters, e.g. typing "a" into "aa".
 */
export function diffText(before: string, after: string, cursor?: number): TextEdit | null {
  if (before === after) return null;
  const a = codePoints(before);
  const b = codePoints(after);
  let prefix = 0;
  // The inserted text ends at the cursor, so the common prefix cannot pass its start.
  const insertStart = cursor === undefined ? Infinity : cursor - Math.max(0, b.length - a.length);
  const maxPrefix = Math.max(0, Math.min(a.length, b.length, insertStart));
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  return {
    start: prefix,
    end: a.length - suffix,
    insert: b.slice(prefix, b.length - suffix).join(''),
  };
}
