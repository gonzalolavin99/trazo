/**
 * Z-order commands (TZ-23): bring forward / send backward / to front / to
 * back. Only the selected shapes get new z keys (MR-09: z is a plain LWW
 * prop), each strictly between unselected neighbours that keep theirs, so
 * concurrent reorders by others interleave instead of being overwritten.
 */
import type { ShapeId } from '@trazo/crdt';

export type Arrange = 'forward' | 'backward' | 'front' | 'back';

export interface Layer {
  readonly id: ShapeId;
  readonly z: string;
}

/** Key strictly between two keys (either may be null for an open end). */
export type KeyBetween = (below: string | null, above: string | null) => string;

/** The order after the command, bottom to top. */
export function reorder(
  layers: readonly Layer[],
  selected: ReadonlySet<ShapeId>,
  command: Arrange,
): Layer[] {
  const out = [...layers];
  const isSel = (l: Layer | undefined) => l !== undefined && selected.has(l.id);
  switch (command) {
    case 'front':
      return [...out.filter((l) => !isSel(l)), ...out.filter(isSel)];
    case 'back':
      return [...out.filter(isSel), ...out.filter((l) => !isSel(l))];
    case 'forward':
      // From the top down, each selected shape swaps with an unselected one above it.
      for (let i = out.length - 2; i >= 0; i--) {
        if (isSel(out[i]) && !isSel(out[i + 1])) {
          [out[i], out[i + 1]] = [out[i + 1] as Layer, out[i] as Layer];
        }
      }
      return out;
    case 'backward':
      for (let i = 1; i < out.length; i++) {
        if (isSel(out[i]) && !isSel(out[i - 1])) {
          [out[i], out[i - 1]] = [out[i - 1] as Layer, out[i] as Layer];
        }
      }
      return out;
  }
}

/** New z keys for the selected shapes so that the board paints in `next` order. */
export function arrange(
  layers: readonly Layer[],
  selected: ReadonlySet<ShapeId>,
  command: Arrange,
  between: KeyBetween,
): Map<ShapeId, string> {
  const next = reorder(layers, selected, command);
  const keys = new Map<ShapeId, string>();
  let i = 0;
  while (i < next.length) {
    if (!selected.has((next[i] as Layer).id)) {
      i++;
      continue;
    }
    // A run of selected shapes between two unselected ones (or the ends).
    let j = i;
    while (j < next.length && selected.has((next[j] as Layer).id)) j++;
    const below = i > 0 ? (next[i - 1] as Layer).z : null;
    const above = j < next.length ? (next[j] as Layer).z : null;
    const run = next.slice(i, j);
    const fits = run.every(
      (l, k) =>
        (below === null || l.z > below) &&
        (above === null || l.z < above) &&
        (k === 0 || l.z > (run[k - 1] as Layer).z),
    );
    if (!fits) {
      let prev = below;
      for (const l of run) {
        prev = between(prev, above);
        keys.set(l.id, prev);
      }
    }
    i = j;
  }
  return keys;
}
