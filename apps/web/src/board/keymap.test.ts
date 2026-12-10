import { describe, expect, it } from 'vitest';
import { commandFor, isTypingTarget } from './keymap';

const key = (
  k: string,
  mods: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {},
) =>
  commandFor({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods });

describe('keymap', () => {
  it('maps tool letters in either case', () => {
    expect(key('r')).toEqual({ kind: 'tool', tool: 'rect' });
    expect(key('V')).toEqual({ kind: 'tool', tool: 'select' });
    expect(key('l')).toEqual({ kind: 'tool', tool: 'line' });
    expect(key('t')).toEqual({ kind: 'tool', tool: 'text' });
    expect(key('s')).toEqual({ kind: 'tool', tool: 'sticky' });
    expect(key('Enter')).toEqual({ kind: 'edit' });
    expect(key('r', { ctrlKey: true })).toBeNull();
  });

  it('maps editing and view commands', () => {
    expect(key('Backspace')).toEqual({ kind: 'delete' });
    expect(key('a', { metaKey: true })).toEqual({ kind: 'selectAll' });
    expect(key('ArrowLeft')).toEqual({ kind: 'nudge', dx: -1, dy: 0 });
    expect(key('ArrowDown', { shiftKey: true })).toEqual({ kind: 'nudge', dx: 0, dy: 10 });
    expect(key('=', { ctrlKey: true })).toEqual({ kind: 'zoom', factor: 1.25 });
    expect(key('0', { ctrlKey: true })).toEqual({ kind: 'zoomReset' });
    expect(key('!', { shiftKey: true })).toEqual({ kind: 'zoomFit' });
    expect(key('x')).toBeNull();
    expect(key('Tab')).toEqual({ kind: 'cycle', back: false });
    expect(key('Tab', { shiftKey: true })).toEqual({ kind: 'cycle', back: true });
    expect(key('?', { shiftKey: true })).toEqual({ kind: 'help' });
    expect(key('z', { ctrlKey: true })).toEqual({ kind: 'undo' });
    expect(key('Z', { metaKey: true, shiftKey: true })).toEqual({ kind: 'redo' });
    expect(key('y', { ctrlKey: true })).toEqual({ kind: 'redo' });
  });

  it('maps drawing tools, duplicate and z-order (TZ-21, TZ-23)', () => {
    expect(key('a')).toEqual({ kind: 'tool', tool: 'arrow' });
    expect(key('p')).toEqual({ kind: 'tool', tool: 'pen' });
    expect(key('f')).toEqual({ kind: 'tool', tool: 'frame' });
    expect(key('d', { ctrlKey: true })).toEqual({ kind: 'duplicate' });
    expect(key(']', { ctrlKey: true })).toEqual({ kind: 'arrange', command: 'forward' });
    expect(key('}', { ctrlKey: true, shiftKey: true })).toEqual({
      kind: 'arrange',
      command: 'front',
    });
    expect(key('[', { metaKey: true })).toEqual({ kind: 'arrange', command: 'backward' });
    expect(key('{', { ctrlKey: true, shiftKey: true })).toEqual({
      kind: 'arrange',
      command: 'back',
    });
  });

  it('leaves text fields alone', () => {
    expect(isTypingTarget(document.createElement('input'))).toBe(true);
    expect(isTypingTarget(document.createElement('div'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
