import type { ShapeState } from '@trazo/crdt';
import { describe, expect, it } from 'vitest';
import type { Peer } from '../sync/presence';
import { describePeers, describeSelection } from './announce';

const shape = (type: ShapeState['type'], text?: string): ShapeState => ({
  id: '1@a',
  type,
  z: 'a0',
  props: {},
  ...(text === undefined ? {} : { text }),
});

const peer = (replicaId: string, name: string): Peer => ({
  replicaId,
  name,
  color: '#336699',
  cursor: null,
  selection: [],
  typing: null,
  updatedAt: 0,
});

describe('live region sentences', () => {
  it('describes the selection, with a shape’s text', () => {
    expect(describeSelection([])).toBeNull();
    expect(describeSelection([shape('rect')])).toBe('Rectangle selected');
    expect(describeSelection([shape('sticky', '  Buy\n  milk ')])).toBe(
      'Sticky note “Buy milk” selected',
    );
    expect(describeSelection([shape('text', 'x'.repeat(80))])).toBe(
      `Text “${'x'.repeat(60)}…” selected`,
    );
    expect(describeSelection([shape('rect'), shape('path')])).toBe('2 shapes selected');
  });

  it('announces who joined and who left', () => {
    const before = new Map([['a', peer('a', 'Ana')]]);
    const after = new Map([['b', peer('b', 'Bea')]]);
    expect(describePeers(before, after)).toEqual(['Bea joined the board', 'Ana left the board']);
    expect(describePeers(after, after)).toEqual([]);
  });
});
