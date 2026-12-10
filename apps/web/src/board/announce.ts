/**
 * What the board's live region says (PLAN §8.6): selection changes and people
 * joining or leaving, as short sentences for screen readers.
 */
import type { ShapeState } from '@trazo/crdt';
import { t } from '../i18n/en';
import type { Peer } from '../sync/presence';

const MAX_TEXT = 60;

/** "Sticky note “Buy milk” selected", "3 shapes selected"; null for no selection. */
export function describeSelection(shapes: readonly ShapeState[]): string | null {
  if (shapes.length === 0) return null;
  if (shapes.length > 1) return t.a11y.selectedMany(shapes.length);
  const shape = shapes[0] as ShapeState;
  const name = t.a11y.shapeNames[shape.type] ?? t.a11y.shape;
  const text = shape.text?.trim().replace(/\s+/g, ' ');
  if (!text) return t.a11y.selected(name);
  const short = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
  return t.a11y.selected(`${name} “${short}”`);
}

/** Sentences for the people who joined or left between two presence snapshots. */
export function describePeers(
  before: ReadonlyMap<string, Peer>,
  after: ReadonlyMap<string, Peer>,
): string[] {
  const out: string[] = [];
  for (const [id, peer] of after) if (!before.has(id)) out.push(t.a11y.joined(peer.name));
  for (const [id, peer] of before) if (!after.has(id)) out.push(t.a11y.left(peer.name));
  return out;
}
