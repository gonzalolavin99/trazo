/** Keyboard shortcuts (TZ-16), as a pure mapping so they are testable and documented in one place. */
import type { Arrange } from './arrange';
import type { Tool } from './interaction';

export type Command =
  | { readonly kind: 'tool'; readonly tool: Tool }
  | { readonly kind: 'delete' }
  | { readonly kind: 'selectAll' }
  | { readonly kind: 'escape' }
  | { readonly kind: 'nudge'; readonly dx: number; readonly dy: number }
  | { readonly kind: 'zoom'; readonly factor: number }
  | { readonly kind: 'zoomReset' }
  | { readonly kind: 'zoomFit' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'edit' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'arrange'; readonly command: Arrange }
  /** Tab / Shift+Tab: next or previous shape, while the board has the focus. */
  | { readonly kind: 'cycle'; readonly back: boolean }
  /** `?`: the keyboard shortcut sheet. */
  | { readonly kind: 'help' }
  | { readonly kind: 'redo' };

export interface KeyLike {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

export const TOOL_KEYS: Readonly<Record<Tool, string>> = {
  select: 'V',
  hand: 'H',
  rect: 'R',
  ellipse: 'O',
  line: 'L',
  arrow: 'A',
  pen: 'P',
  text: 'T',
  sticky: 'S',
  frame: 'F',
};

const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function commandFor(e: KeyLike): Command | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') return { kind: e.shiftKey ? 'redo' : 'undo' };
  if (mod && e.key.toLowerCase() === 'y') return { kind: 'redo' };
  if (mod && e.key.toLowerCase() === 'a') return { kind: 'selectAll' };
  if (mod && e.key.toLowerCase() === 'd') return { kind: 'duplicate' };
  // Ctrl+] / Ctrl+[ step; with Shift (']' becomes '}' on most layouts) go all the way.
  if (mod && (e.key === ']' || e.key === '}')) {
    return { kind: 'arrange', command: e.shiftKey || e.key === '}' ? 'front' : 'forward' };
  }
  if (mod && (e.key === '[' || e.key === '{')) {
    return { kind: 'arrange', command: e.shiftKey || e.key === '{' ? 'back' : 'backward' };
  }
  if (mod && (e.key === '=' || e.key === '+')) return { kind: 'zoom', factor: 1.25 };
  if (mod && e.key === '-') return { kind: 'zoom', factor: 0.8 };
  if (mod && e.key === '0') return { kind: 'zoomReset' };
  if (mod || e.altKey) return null;
  if (e.key === 'Tab') return { kind: 'cycle', back: e.shiftKey };
  if (e.key === '?') return { kind: 'help' };
  if (e.key === 'Delete' || e.key === 'Backspace') return { kind: 'delete' };
  if (e.key === 'Escape') return { kind: 'escape' };
  if (e.key === 'Enter') return { kind: 'edit' };
  if (e.key === '!' || (e.shiftKey && e.key === '1')) return { kind: 'zoomFit' };
  const arrow = ARROWS[e.key];
  if (arrow) {
    const step = e.shiftKey ? 10 : 1;
    return { kind: 'nudge', dx: arrow[0] * step, dy: arrow[1] * step };
  }
  for (const [tool, key] of Object.entries(TOOL_KEYS) as [Tool, string][]) {
    if (e.key.toUpperCase() === key && !e.shiftKey) return { kind: 'tool', tool };
  }
  return null;
}

/** True when the key press is meant for a text field, not the board. */
/** Buttons and links handle Enter and Space themselves. */
export function isControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && ['BUTTON', 'A', 'SUMMARY'].includes(target.tagName);
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
