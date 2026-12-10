import type { Op } from '@trazo/crdt';
import { MAX_TEXT_RUN } from '@trazo/crdt';
import { Simulation, arbActions } from '@trazo/sim';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  PROTOCOL_VERSION,
  batchOps,
  decodeClientMessage,
  decodeServerMessage,
  encodeMessage,
  isBoundedJson,
  opSchema,
  utf8Length,
} from './index';
import type { ClientMessage, ServerMessage } from './index';

const op = (o: Record<string, unknown>): unknown => ({ id: { r: 'a', c: 1 }, lamport: 1, ...o });
const valid = (o: unknown) => opSchema.safeParse(o).success;

const hello: ClientMessage = {
  type: 'hello',
  protocol: PROTOCOL_VERSION,
  board: 'board_123',
  replicaId: 'r1',
  vv: { a: 3 },
  token: 'secret',
  name: 'Ada',
  color: '#ff0080',
};

describe('op schema', () => {
  it('accepts every op the engine produces (client output always passes server validation)', () => {
    fc.assert(
      fc.property(arbActions({ minLength: 20, maxLength: 200 }), (actions) => {
        const sim = new Simulation({ replicas: 3 }).run(actions).settle();
        for (const o of sim.docs[0]?.opsSince({}) ?? []) {
          const result = opSchema.safeParse(JSON.parse(JSON.stringify(o)));
          expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
        }
      }),
      { numRuns: 30 },
    );
  });

  it('validates each kind', () => {
    expect(
      valid(op({ kind: 'create', type: 'rect', props: { x: 1, fill: '#fff000' }, z: 'a0' })),
    ).toBe(true);
    expect(
      valid(
        op({
          kind: 'create',
          type: 'path',
          props: {},
          z: 'a0',
          points: [
            [0, 0],
            [1, 1],
          ],
        }),
      ),
    ).toBe(true);
    expect(valid(op({ kind: 'set', shape: '1@a', key: 'x', value: 4 }))).toBe(true);
    expect(valid(op({ kind: 'setMany', shape: '1@a', values: { x: 1, y: 2 } }))).toBe(true);
    expect(valid(op({ kind: 'delete', shape: '1@a' }))).toBe(true);
    expect(valid(op({ kind: 'restore', shape: '1@a', tx: '1@a' }))).toBe(true);
    expect(valid(op({ kind: 'metaSet', key: 'title', value: 'Roadmap' }))).toBe(true);
    expect(valid(op({ kind: 'set', shape: '1@a', key: 'custom', value: { any: ['json'] } }))).toBe(
      true,
    );
    expect(valid(op({ kind: 'textInsert', shape: '1@a', after: 'HEAD', chars: 'hi 😀' }))).toBe(
      true,
    );
    expect(valid(op({ kind: 'textInsert', shape: '1@a', after: '3@b:12', chars: 'x' }))).toBe(true);
    expect(valid(op({ kind: 'textDelete', shape: '1@a', targets: ['3@b:0', '3@b:1'] }))).toBe(true);
    // null unsets a known prop (undo of a first write), except z.
    expect(valid(op({ kind: 'setMany', shape: '1@a', values: { x: null, fill: null } }))).toBe(
      true,
    );
    expect(valid(op({ kind: 'set', shape: '1@a', key: 'z', value: null }))).toBe(false);
    expect(valid(op({ kind: 'metaSet', key: 'title', value: null }))).toBe(true);
    // The engine splits runs at exactly the protocol's limit.
    expect(MAX_TEXT_RUN).toBe(LIMITS.maxTextChars);
    expect(
      valid(
        op({
          kind: 'textInsert',
          shape: '1@a',
          after: 'HEAD',
          chars: '😀'.repeat(LIMITS.maxTextChars),
        }),
      ),
    ).toBe(true);
  });

  it.each([
    ['unknown kind', op({ kind: 'teleport', shape: '1@a' })],
    ['extra field', op({ kind: 'delete', shape: '1@a', evil: true })],
    ['counter 0', { id: { r: 'a', c: 0 }, lamport: 1, kind: 'delete', shape: '1@a' }],
    ['unsafe lamport', { id: { r: 'a', c: 1 }, lamport: 2 ** 60, kind: 'delete', shape: '1@a' }],
    ['bad replica id', { id: { r: 'a b', c: 1 }, lamport: 1, kind: 'delete', shape: '1@a' }],
    ['bad shape id', op({ kind: 'delete', shape: '0@a' })],
    ['bad shape type', op({ kind: 'create', type: 'star', props: {}, z: 'a0' })],
    ['bad z', op({ kind: 'create', type: 'rect', props: {}, z: 'a10' })],
    ['points on a rect', op({ kind: 'create', type: 'rect', props: {}, z: 'a0', points: [] })],
    ['NaN coordinate', op({ kind: 'set', shape: '1@a', key: 'x', value: Number.NaN })],
    ['string coordinate', op({ kind: 'set', shape: '1@a', key: 'x', value: '10' })],
    ['opacity > 1', op({ kind: 'setMany', shape: '1@a', values: { opacity: 2 } })],
    ['bad color', op({ kind: 'set', shape: '1@a', key: 'fill', value: 'url(javascript:x)' })],
    ['bad z via set', op({ kind: 'set', shape: '1@a', key: 'z', value: '' })],
    ['bad binding', op({ kind: 'set', shape: '1@a', key: 'bindStart', value: 'nope' })],
    ['empty setMany', op({ kind: 'setMany', shape: '1@a', values: {} })],
    ['bad key', op({ kind: 'set', shape: '1@a', key: '__proto__', value: 1 })],
    ['long title', op({ kind: 'metaSet', key: 'title', value: 'x'.repeat(201) })],
    ['empty text insert', op({ kind: 'textInsert', shape: '1@a', after: 'HEAD', chars: '' })],
    ['bad char ref', op({ kind: 'textInsert', shape: '1@a', after: '1@a', chars: 'x' })],
    ['lone surrogate', op({ kind: 'textInsert', shape: '1@a', after: 'HEAD', chars: 'a\uD800' })],
    [
      'too many code points',
      op({ kind: 'textInsert', shape: '1@a', after: 'HEAD', chars: 'x'.repeat(10_001) }),
    ],
    ['empty text delete', op({ kind: 'textDelete', shape: '1@a', targets: [] })],
    ['bad delete target', op({ kind: 'textDelete', shape: '1@a', targets: ['HEAD'] })],
    [
      'too many props',
      op({
        kind: 'setMany',
        shape: '1@a',
        values: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])),
      }),
    ],
  ])('rejects %s', (_, o) => {
    expect(valid(o)).toBe(false);
  });
});

describe('bounded JSON', () => {
  it('accepts plain JSON and rejects everything else', () => {
    expect(isBoundedJson({ a: [1, 'x', null, true, { b: 2 }] })).toBe(true);
    expect(isBoundedJson(Object.create(null))).toBe(true);
    for (const bad of [
      undefined,
      Number.POSITIVE_INFINITY,
      () => 1,
      new Date(),
      'x'.repeat(LIMITS.maxStringLength + 1),
      [undefined],
    ]) {
      expect(isBoundedJson(bad)).toBe(false);
    }
    let deep: unknown = 1;
    for (let i = 0; i < LIMITS.maxJsonDepth + 1; i++) deep = [deep];
    expect(isBoundedJson(deep)).toBe(false);
    expect(isBoundedJson(new Array(LIMITS.maxJsonNodes + 1).fill(0))).toBe(false);
  });

  it('computes UTF-8 lengths like the platform', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (s) => {
        expect(utf8Length(s)).toBe(Buffer.byteLength(s, 'utf8'));
      }),
    );
    expect(utf8Length('\ud800')).toBe(3); // lone surrogate → U+FFFD
    expect(utf8Length('a\ud800b')).toBe(5);
  });
});

describe('codec', () => {
  it('round-trips client and server messages', () => {
    const clients: ClientMessage[] = [
      hello,
      { type: 'ops', ops: [op({ kind: 'delete', shape: '1@a' }) as Op] },
      { type: 'ack', vv: {} },
      {
        type: 'presence',
        cursor: { x: 1, y: 2 },
        selection: ['1@a'],
        typing: null,
        draft: [[0, 1]],
      },
      { type: 'ping', t: 1 },
      { type: 'pong' },
    ];
    for (const m of clients)
      expect(decodeClientMessage(encodeMessage(m))).toEqual({ ok: true, message: m });

    const servers: ServerMessage[] = [
      {
        type: 'welcome',
        protocol: 1,
        vv: { a: 1 },
        role: 'edit',
        serverTime: 0,
        snapshot: { format: 2, vv: {}, lamport: 0, meta: [], shapes: [], pending: [] },
      },
      { type: 'ack', vv: { a: 1 } },
      { type: 'presence', replicaId: 'r2', name: 'Bo', color: '#000000', cursor: null },
      { type: 'leave', replicaId: 'r2' },
      { type: 'error', code: 'READ_ONLY', message: 'View-only link', retryable: false },
    ];
    for (const m of servers)
      expect(decodeServerMessage(encodeMessage(m))).toEqual({ ok: true, message: m });
  });

  it('reports precise error codes', () => {
    expect(decodeClientMessage('{nope')).toMatchObject({ ok: false, code: 'INVALID_MESSAGE' });
    expect(decodeClientMessage('{"type":"shout"}')).toMatchObject({
      ok: false,
      code: 'INVALID_MESSAGE',
    });
    expect(decodeClientMessage(JSON.stringify({ ...hello, color: 'red' }))).toMatchObject({
      ok: false,
      code: 'INVALID_MESSAGE',
      error: expect.stringContaining('color') as unknown,
    });
    expect(
      decodeClientMessage(JSON.stringify({ type: 'ops', ops: [op({ kind: 'nope' })] })),
    ).toMatchObject({
      ok: false,
      code: 'INVALID_OP',
    });
    expect(decodeClientMessage(' '.repeat(LIMITS.maxMessageBytes + 1))).toMatchObject({
      ok: false,
      code: 'MESSAGE_TOO_LARGE',
    });
    expect(decodeClientMessage('"é"'.padEnd(LIMITS.maxMessageBytes - 1, 'é'))).toMatchObject({
      code: 'MESSAGE_TOO_LARGE',
    });
    const tooMany = Array.from({ length: LIMITS.maxOpsPerMessage + 1 }, () =>
      op({ kind: 'delete', shape: '1@a' }),
    );
    expect(decodeClientMessage(JSON.stringify({ type: 'ops', ops: tooMany }))).toMatchObject({
      ok: false,
    });
    expect(
      decodeServerMessage(
        '{"type":"welcome","protocol":1,"vv":{},"role":"edit","serverTime":0,"snapshot":{}}',
      ),
    ).toMatchObject({ ok: false });
  });
});

describe('batchOps', () => {
  const op = (c: number, text = 'x'): Op => ({
    id: { r: 'a', c },
    lamport: c,
    kind: 'create',
    type: 'text',
    props: { label: text },
    z: 'a0',
  });

  it('keeps order and splits by count', () => {
    const ops = Array.from({ length: 12 }, (_, i) => op(i + 1));
    const batches = batchOps(ops, LIMITS.maxMessageBytes, 5);
    expect(batches.map((b) => b.length)).toEqual([5, 5, 2]);
    expect(batches.flat()).toEqual(ops);
    expect(batchOps([])).toEqual([]);
  });

  it('keeps every encoded message within the byte limit, multi-byte text included', () => {
    const big = 'é€😀'.repeat(2_000); // ~18 KB of UTF-8 per op
    const ops = Array.from({ length: 200 }, (_, i) => op(i + 1, big));
    const batches = batchOps(ops);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat()).toEqual(ops);
    for (const b of batches) {
      const decoded = decodeClientMessage(encodeMessage({ type: 'ops', ops: b }));
      expect(decoded.ok).toBe(true);
    }
  });
});
