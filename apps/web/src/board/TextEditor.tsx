import type { CharRef, ShapeId } from '@trazo/crdt';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { t } from '../i18n/en';
import { geometryOf } from './geometry';
import type { BoardStore } from './store';
import { useShape } from './store';
import { diffText, toCodePoint, toUtf16 } from './textDiff';

interface Props {
  readonly store: BoardStore;
  readonly id: ShapeId;
  readonly onDone: () => void;
}

/**
 * Edits a shape's RGA text in place (TZ-20). Each input becomes one
 * replaceText transaction; remote edits update the textarea while the caret
 * and selection stay next to the same characters (anchors, PLAN §5.4).
 */
export function TextEditor({ store, id, onDone }: Props) {
  const shape = useShape(store, id);
  const ref = useRef<HTMLTextAreaElement>(null);
  const anchors = useRef<{ start: CharRef; end: CharRef } | null>(null);
  const composing = useRef(false);
  const text = shape?.text ?? '';

  const rememberSelection = () => {
    const el = ref.current;
    if (!el) return;
    const value = el.value;
    anchors.current = {
      start: store.doc.textAnchor(id, toCodePoint(value, el.selectionStart)),
      end: store.doc.textAnchor(id, toCodePoint(value, el.selectionEnd)),
    };
  };

  // Focus once, caret at the end.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    rememberSelection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remote edits: rewrite the textarea, keep the caret beside the same chars.
  useLayoutEffect(() => {
    const el = ref.current;
    // Compare with the doc, not with the rendered `text`: renders lag behind fast
    // typing, and every local keystroke is already in the doc when we get here.
    const current = store.doc.getText(id);
    if (!el || composing.current || el.value === current) return;
    el.value = current;
    const a = anchors.current;
    if (a) {
      el.setSelectionRange(
        toUtf16(current, store.doc.textIndex(id, a.start)),
        toUtf16(current, store.doc.textIndex(id, a.end)),
      );
    }
  }, [text, id, store]);

  const commit = () => {
    const el = ref.current;
    if (!el || composing.current) return;
    const edit = diffText(store.doc.getText(id), el.value, toCodePoint(el.value, el.selectionEnd));
    if (edit) store.doc.replaceText(id, edit.start, edit.end, edit.insert);
    rememberSelection();
  };

  if (!shape) return null;
  const { x, y, w, h, rotation } = geometryOf(shape);
  const fontSize = typeof shape.props.fontSize === 'number' ? shape.props.fontSize : 20;
  return (
    <foreignObject
      x={x}
      y={y}
      width={w}
      height={h}
      transform={rotation ? `rotate(${rotation} ${x + w / 2} ${y + h / 2})` : undefined}
    >
      <textarea
        ref={ref}
        className={`text-editor ${shape.type}`}
        aria-label={t.editText}
        defaultValue={text}
        spellCheck
        style={{ fontSize }}
        onInput={commit}
        onSelect={rememberSelection}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            // Keyboard users go back to the board (the blur ends the editing).
            const board = e.currentTarget.closest('svg');
            if (board) board.focus();
            else onDone();
          }
          e.stopPropagation();
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onBlur={onDone}
      />
    </foreignObject>
  );
}
