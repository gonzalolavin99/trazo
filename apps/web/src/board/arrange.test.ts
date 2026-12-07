import { codePoints, keyBetween, keysBetween } from '@trazo/crdt';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Arrange, Layer } from './arrange';
import { arrange, reorder } from './arrange';

const layers = (ids: string): Layer[] => {
  const keys = keysBetween(null, null, ids.length);
  return codePoints(ids).map((id, i) => ({ id, z: keys[i] ?? '' }));
};

const ids = (ls: readonly Layer[]) => ls.map((l) => l.id).join('');

describe('reorder', () => {
  const ls = layers('abcde');
  it.each<[Arrange, string, string]>([
    ['front', 'bd', 'acebd'],
    ['back', 'bd', 'bdace'],
    ['forward', 'bd', 'acbed'],
    ['backward', 'bd', 'badce'],
    ['forward', 'e', 'abcde'],
    ['backward', 'a', 'abcde'],
    ['forward', 'cd', 'abecd'],
  ])('%s %s → %s', (command, sel, expected) => {
    expect(ids(reorder(ls, new Set(sel), command))).toBe(expected);
  });
});

describe('arrange', () => {
  it('rekeys only selected shapes, and only when they move', () => {
    const ls = layers('abcde');
    const keys = arrange(ls, new Set(['b']), 'front', keyBetween);
    expect([...keys.keys()]).toEqual(['b']);
    expect((keys.get('b') ?? '') > (ls[4]?.z ?? '')).toBe(true);
    expect(arrange(ls, new Set(['e']), 'front', keyBetween).size).toBe(0);
  });

  it('paints in the reordered order (property)', () => {
    const arb = fc.record({
      n: fc.integer({ min: 1, max: 12 }),
      sel: fc.array(fc.integer({ min: 0, max: 11 })),
      command: fc.constantFrom<Arrange>('front', 'back', 'forward', 'backward'),
    });
    fc.assert(
      fc.property(arb, ({ n, sel, command }) => {
        const ls = layers('abcdefghijkl'.slice(0, n));
        const selected = new Set(sel.filter((i) => i < n).map((i) => ls[i]?.id ?? ''));
        const keys = arrange(ls, selected, command, keyBetween);
        const painted = ls
          .map((l) => ({ id: l.id, z: keys.get(l.id) ?? l.z }))
          .sort((x, y) => (x.z < y.z ? -1 : 1));
        expect(ids(painted)).toBe(ids(reorder(ls, selected, command)));
        for (const id of keys.keys()) expect(selected.has(id)).toBe(true);
      }),
    );
  });
});
