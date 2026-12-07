import type { Json, ShapeId } from '@trazo/crdt';
import { t } from '../i18n/en';
import type { Arrange } from './arrange';
import type { BoardStore } from './store';
import { useShape } from './store';

export const STROKES = ['#1f2937', '#3157d5', '#dc2626', '#16a34a', '#d97706', '#7c3aed'] as const;
export const FILLS = [
  'transparent',
  '#ffffff',
  '#fde68a',
  '#bfdbfe',
  '#bbf7d0',
  '#fecaca',
] as const;
export const WIDTHS = [1, 2, 4, 8] as const;
export const FONT_SIZES = [14, 20, 28, 40] as const;
const ARRANGE: readonly Arrange[] = ['front', 'forward', 'backward', 'back'];

interface Props {
  readonly store: BoardStore;
  readonly selection: readonly ShapeId[];
  readonly onStyle: (values: Readonly<Record<string, Json>>) => void;
  readonly onArrange: (command: Arrange) => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}

/** Style and arrange controls for the selection (TZ-23); values shown are the first shape's. */
export function StylePanel({ store, selection, onStyle, onArrange, onDuplicate, onDelete }: Props) {
  const first = useShape(store, selection[0] ?? '');
  if (!first) return null;
  const p = first.props;
  const lineLike = first.type === 'line' || first.type === 'arrow' || first.type === 'path';
  const texty = selection.some((id) => {
    const type = store.getShape(id)?.type;
    return type === 'text' || type === 'sticky';
  });
  const opacity = typeof p.opacity === 'number' ? p.opacity : 1;
  return (
    <aside className="style-panel" aria-label={t.style.panel}>
      <Swatches
        label={t.style.stroke}
        colors={STROKES}
        value={p.stroke}
        onPick={(stroke) => {
          onStyle({ stroke });
        }}
      />
      {!lineLike && (
        <Swatches
          label={t.style.fill}
          colors={FILLS}
          value={p.fill}
          onPick={(fill) => {
            onStyle({ fill });
          }}
        />
      )}
      <fieldset>
        <legend>{t.style.width}</legend>
        {WIDTHS.map((w) => (
          <button
            key={w}
            aria-pressed={p.strokeWidth === w}
            onClick={() => {
              onStyle({ strokeWidth: w });
            }}
          >
            {w}
          </button>
        ))}
      </fieldset>
      {texty && (
        <fieldset>
          <legend>{t.style.fontSize}</legend>
          {FONT_SIZES.map((size) => (
            <button
              key={size}
              aria-pressed={p.fontSize === size}
              onClick={() => {
                onStyle({ fontSize: size });
              }}
            >
              {size}
            </button>
          ))}
        </fieldset>
      )}
      <label className="opacity">
        {t.style.opacity}
        <input
          type="range"
          min={10}
          max={100}
          step={10}
          value={Math.round(opacity * 100)}
          onChange={(e) => {
            onStyle({ opacity: Number(e.currentTarget.value) / 100 });
          }}
        />
      </label>
      <fieldset>
        <legend>{t.arrange.label}</legend>
        {ARRANGE.map((command) => (
          <button
            key={command}
            onClick={() => {
              onArrange(command);
            }}
          >
            {t.arrange[command]}
          </button>
        ))}
      </fieldset>
      <div className="row">
        <button onClick={onDuplicate} title={`${t.duplicate} (Ctrl+D)`}>
          {t.duplicate}
        </button>
        <button onClick={onDelete} title={`${t.delete} (Del)`}>
          {t.delete}
        </button>
      </div>
    </aside>
  );
}

function Swatches({
  label,
  colors,
  value,
  onPick,
}: {
  readonly label: string;
  readonly colors: readonly string[];
  readonly value: Json | undefined;
  readonly onPick: (color: string) => void;
}) {
  return (
    <fieldset className="swatches">
      <legend>{label}</legend>
      {colors.map((c) => (
        <button
          key={c}
          className="swatch"
          data-color={c}
          aria-label={t.style.color(c)}
          aria-pressed={value === c}
          onClick={() => {
            onPick(c);
          }}
        >
          <svg width="16" height="16" aria-hidden="true">
            <rect
              x="1"
              y="1"
              width="14"
              height="14"
              rx="3"
              fill={c === 'transparent' ? '#ffffff' : c}
              stroke="#9ca3af"
            />
            {c === 'transparent' && <line x1="3" y1="13" x2="13" y2="3" stroke="#dc2626" />}
          </svg>
        </button>
      ))}
    </fieldset>
  );
}
