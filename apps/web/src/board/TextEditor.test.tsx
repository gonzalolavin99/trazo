import { Doc, seededRandom } from '@trazo/crdt';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardStore } from './store';
import { TextEditor } from './TextEditor';

function setup(initial = 'hello') {
  const doc = new Doc({ replicaId: 'a', random: seededRandom(1) });
  const id = doc.create('sticky', { x: 0, y: 0, w: 200, h: 200 });
  doc.insertText(id, 0, initial);
  const store = new BoardStore(doc);
  const onDone = vi.fn();
  const view = render(
    <svg>
      <TextEditor store={store} id={id} onDone={onDone} />
    </svg>,
  );
  const textarea = view.getByRole('textbox', { name: 'Edit text' }) as HTMLTextAreaElement;
  return { doc, id, textarea, onDone };
}

const type = (el: HTMLTextAreaElement, value: string, caret = value.length) => {
  el.value = value;
  el.setSelectionRange(caret, caret);
  fireEvent.input(el);
};

afterEach(cleanup);

describe('TextEditor', () => {
  it('turns typing into RGA ops and focuses with the caret at the end', () => {
    const { doc, id, textarea } = setup();
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(5);
    type(textarea, 'hello!');
    type(textarea, 'Hhello!', 1);
    expect(doc.getText(id)).toBe('Hhello!');
  });

  it('keeps the caret beside the same text when a remote edit lands before it', () => {
    const { doc, id, textarea } = setup('hello world');
    textarea.setSelectionRange(5, 5);
    fireEvent.select(textarea);
    const remote = new Doc({ replicaId: 'b', random: seededRandom(2) });
    remote.applyRemote(doc.opsSince({}));
    remote.insertText(id, 0, '😀 ');
    act(() => {
      doc.applyRemote(remote.opsSince(doc.vv));
    });
    expect(textarea.value).toBe('😀 hello world');
    // "😀 " is 3 UTF-16 units: the caret moved from 5 to 8, still after "hello".
    expect(textarea.selectionStart).toBe(8);
  });

  it('never rewinds fast typing with a stale render', () => {
    const { doc, id, textarea } = setup('');
    // Several keystrokes land before React re-renders with the first one.
    act(() => {
      for (const value of ['w', 'wr', 'wri', 'writ', 'write']) type(textarea, value);
    });
    expect(textarea.value).toBe('write');
    expect(doc.getText(id)).toBe('write');
  });

  it('waits for IME composition to end before writing', () => {
    const { doc, id, textarea } = setup('');
    fireEvent.compositionStart(textarea);
    type(textarea, 'に');
    expect(doc.getText(id)).toBe('');
    textarea.value = '日本';
    fireEvent.compositionEnd(textarea);
    expect(doc.getText(id)).toBe('日本');
  });

  it('Escape and blur end editing', () => {
    const { textarea, onDone } = setup();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    fireEvent.blur(textarea);
    expect(onDone).toHaveBeenCalledTimes(2);
  });
});
