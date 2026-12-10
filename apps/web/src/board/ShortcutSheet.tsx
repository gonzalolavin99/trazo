import { useEffect, useRef } from 'react';
import { t } from '../i18n/en';
import { TOOL_KEYS } from './keymap';
import { TOOLS } from './interaction';

const mod =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const s = t.shortcuts.items;

const SHAPES: readonly (readonly [string, string])[] = [
  ['Enter', s.enter],
  ['Tab / Shift+Tab', s.cycle],
  ['← ↑ → ↓', s.nudge],
  ['Delete', s.delete],
  [`${mod}+A`, s.selectAll],
  [`${mod}+D`, s.duplicate],
  [`${mod}+] / ${mod}+[`, s.arrange],
  [`${mod}+Z / ${mod}+Shift+Z`, s.undo],
  ['Esc', s.escape],
];

const VIEW: readonly (readonly [string, string])[] = [
  [`${mod}+= / ${mod}+- / ${mod}+0`, s.zoom],
  ['Shift+1', s.fit],
  ['Space', s.pan],
  ['?', s.help],
];

/** The keyboard shortcut sheet (`?`), a modal dialog that keeps the focus inside. */
export function ShortcutSheet({ onClose }: { readonly onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    close.current?.focus();
    return () => {
      if (opener.current instanceof HTMLElement || opener.current instanceof SVGElement)
        opener.current.focus();
    };
  }, []);

  return (
    <div
      className="sheet-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        onKeyDown={(e) => {
          e.stopPropagation(); // the board's shortcuts are off while the sheet is open
          if (e.key === 'Escape' || e.key === '?') {
            e.preventDefault();
            onClose();
          } else if (e.key === 'Tab') {
            e.preventDefault(); // the close button is the only stop
          }
        }}
      >
        <h2 id="shortcuts-title">{t.shortcuts.title}</h2>
        <section aria-labelledby="sheet-tools">
          <h3 id="sheet-tools">{t.shortcuts.groups.tools}</h3>
          <dl>
            {TOOLS.map((tool) => (
              <div key={tool}>
                <dt>
                  <kbd>{TOOL_KEYS[tool]}</kbd>
                </dt>
                <dd>{t.tools[tool]}</dd>
              </div>
            ))}
          </dl>
        </section>
        {(
          [
            ['sheet-shapes', t.shortcuts.groups.shapes, SHAPES],
            ['sheet-view', t.shortcuts.groups.view, VIEW],
          ] as const
        ).map(([id, title, rows]) => (
          <section key={id} aria-labelledby={id}>
            <h3 id={id}>{title}</h3>
            <dl>
              {rows.map(([keys, what]) => (
                <div key={what}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <button ref={close} className="primary" onClick={onClose}>
          {t.shortcuts.close}
        </button>
      </div>
    </div>
  );
}
