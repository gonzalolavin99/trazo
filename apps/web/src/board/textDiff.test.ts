import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { diffText, toCodePoint, toUtf16 } from './textDiff';

const apply = (s: string, e: ReturnType<typeof diffText>) => {
  if (!e) return s;
  const cps = Array.from(s);
  return [...cps.slice(0, e.start), e.insert, ...cps.slice(e.end)].join('');
};

describe('textDiff', () => {
  it('maps UTF-16 offsets to code points and back', () => {
    const s = 'a😀b';
    expect([0, 1, 3, 4].map((i) => toCodePoint(s, i))).toEqual([0, 1, 2, 3]);
    expect([0, 1, 2, 3].map((i) => toUtf16(s, i))).toEqual([0, 1, 3, 4]);
    expect(toUtf16(s, 99)).toBe(4);
  });

  it('finds typing, deletion and replacement', () => {
    expect(diffText('helo', 'hello')).toEqual({ start: 3, end: 3, insert: 'l' });
    expect(diffText('hello', 'hllo')).toEqual({ start: 1, end: 2, insert: '' });
    expect(diffText('a cat', 'a dog')).toEqual({ start: 2, end: 5, insert: 'dog' });
    expect(diffText('same', 'same')).toBeNull();
  });

  it('uses the cursor to place an insert among repeated chars', () => {
    // Typing "a" at the start of "aa": without the cursor this looks like an append.
    expect(diffText('aa', 'aaa', 1)).toEqual({ start: 0, end: 0, insert: 'a' });
    expect(diffText('aa', 'aaa')).toEqual({ start: 2, end: 2, insert: 'a' });
  });

  it('applying the diff always yields the new text (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme' }), fc.string({ unit: 'grapheme' }), (a, b) => {
        expect(apply(a, diffText(a, b))).toBe(b);
      }),
    );
  });
});
