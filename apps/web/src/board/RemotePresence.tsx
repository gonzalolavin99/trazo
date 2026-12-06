import type { ShapeId } from '@trazo/crdt';
import { memo, useSyncExternalStore } from 'react';
import { t } from '../i18n/en';
import type { Peer, PresenceStore } from '../sync/presence';
import type { BoardStore } from './store';
import { useShape } from './store';
import { boundsOf } from './transform';

interface Props {
  readonly store: BoardStore;
  readonly presence: PresenceStore;
  readonly zoom: number;
}

/** Other people's cursors, selections and typing (PLAN §8.4), in board coordinates. */
export function RemotePresence({ store, presence, zoom }: Props) {
  const peers = useSyncExternalStore(presence.subscribe, presence.getPeers);
  const px = 1 / zoom;
  return (
    <g className="presence" aria-hidden="true">
      {[...peers.values()].map((peer) => (
        <g key={peer.replicaId} style={{ color: peer.color }}>
          {peer.selection.map((id) => (
            <RemoteOutline
              key={id}
              store={store}
              id={id}
              px={px}
              label={peer.typing === id ? t.presence.typing(peer.name) : null}
            />
          ))}
          {peer.cursor && <Cursor peer={peer} px={px} />}
        </g>
      ))}
    </g>
  );
}

const RemoteOutline = memo(function RemoteOutline({
  store,
  id,
  px,
  label,
}: {
  readonly store: BoardStore;
  readonly id: ShapeId;
  readonly px: number;
  readonly label: string | null;
}) {
  const shape = useShape(store, id);
  if (!shape || !store.doc.isVisible(id)) return null;
  const b = boundsOf(shape);
  const pad = 3 * px;
  return (
    <>
      <rect
        className="remote-selection"
        x={b.x - pad}
        y={b.y - pad}
        width={b.w + pad * 2}
        height={b.h + pad * 2}
        strokeWidth={2 * px}
      />
      {label && (
        <text className="remote-label" x={b.x} y={b.y - pad * 2} fontSize={12 * px}>
          {label}
        </text>
      )}
    </>
  );
});

function Cursor({ peer, px }: { readonly peer: Peer; readonly px: number }) {
  const { x, y } = peer.cursor ?? { x: 0, y: 0 };
  return (
    <g className="remote-cursor" transform={`translate(${x} ${y}) scale(${px})`}>
      <path d="M0 0 L0 16 L4.5 12 L7.5 19 L10 18 L7 11 L13 11 Z" />
      <rect x={14} y={14} rx={3} height={18} width={peer.name.length * 7 + 10} />
      <text x={19} y={27} fontSize={12}>
        {peer.name}
      </text>
    </g>
  );
}
