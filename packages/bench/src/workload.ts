/**
 * Deterministic workloads: op streams that look like real boards (several
 * people creating, moving, styling, typing into and deleting shapes).
 */
import type { Doc, Op, ShapeId, ShapeType } from '@trazo/crdt';
import { Doc as DocClass, seededRandom } from '@trazo/crdt';

const TYPES: readonly ShapeType[] = ['rect', 'ellipse', 'sticky', 'text'];
const COLORS = ['#1f2937', '#3157d5', '#dc2626', '#16a34a'];

export interface Workload {
  /** Every op, in an order a server could have relayed them. */
  readonly ops: Op[];
  /** Visible shapes at the end. */
  readonly shapes: number;
}

/**
 * About `total` ops from `replicas` people who sync every `syncEvery` ops each:
 * 20 % creates, 55 % moves, 10 % style changes, 10 % text runs, 5 % deletes.
 */
export function boardWorkload(total: number, replicas = 4, syncEvery = 200, seed = 1): Workload {
  const rnd = seededRandom(seed);
  const docs: Doc[] = Array.from(
    { length: replicas },
    (_, i) => new DocClass({ replicaId: `r${i}`, random: seededRandom(seed * 100 + i) }),
  );
  const ops: Op[] = [];
  const owned: ShapeId[][] = docs.map(() => []);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;

  let delivered = 0;
  while (ops.length < total) {
    for (let r = 0; r < replicas && ops.length < total; r++) {
      const doc = docs[r] as Doc;
      const mine = owned[r] as ShapeId[];
      const before = doc.vv[doc.replicaId] ?? 0;
      for (let i = 0; i < syncEvery; i++) {
        const roll = rnd();
        if (roll < 0.2 || mine.length === 0) {
          const type = pick(TYPES);
          mine.push(
            doc.create(type, {
              x: Math.round(rnd() * 4000),
              y: Math.round(rnd() * 3000),
              w: 40 + Math.round(rnd() * 200),
              h: 40 + Math.round(rnd() * 150),
              stroke: pick(COLORS),
            }),
          );
        } else if (roll < 0.75) {
          doc.setMany(pick(mine), { x: Math.round(rnd() * 4000), y: Math.round(rnd() * 3000) });
        } else if (roll < 0.85) {
          doc.set(pick(mine), 'stroke', pick(COLORS));
        } else if (roll < 0.95) {
          const id = pick(mine);
          doc.insertText(id, doc.getText(id).length, 'hello ');
        } else {
          const id = mine.splice(Math.floor(rnd() * mine.length), 1)[0] as ShapeId;
          doc.delete(id);
        }
      }
      ops.push(...doc.opsSince({ ...doc.vv, [doc.replicaId]: before }));
    }
    // Everyone receives everyone's ops (as the server would relay them).
    const fresh = ops.slice(delivered);
    delivered = ops.length;
    for (const doc of docs) doc.applyRemote(fresh.filter((op) => op.id.r !== doc.replicaId));
  }
  const final = new DocClass({ replicaId: 'final', random: seededRandom(0) });
  final.applyRemote(ops);
  return { ops, shapes: final.shapeIds().filter((id) => final.isVisible(id)).length };
}

/** A board of `count` visible shapes made by one replica, plus its ops. */
export function shapesBoard(count: number): Doc {
  const doc = new DocClass({ replicaId: 'author', random: seededRandom(7) });
  for (let i = 0; i < count; i++) {
    doc.create(TYPES[i % TYPES.length] as ShapeType, {
      x: (i % 100) * 50,
      y: Math.floor(i / 100) * 50,
      w: 40,
      h: 40,
      stroke: COLORS[i % COLORS.length] as string,
    });
  }
  return doc;
}
