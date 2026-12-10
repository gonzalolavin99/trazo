import { useEffect, useId, useRef, useState } from 'react';
import type { BoardInfo, NewLinks } from '../api/boards';
import { t } from '../i18n/en';
import type { Access } from './access';
import { linkFor } from './access';

export interface ShareActions {
  /** Board details from the server (retention); undefined while loading or offline. */
  readonly info: BoardInfo | undefined;
  readonly rotate: () => Promise<NewLinks>;
  readonly remove: () => Promise<void>;
}

interface Props {
  readonly boardId: string;
  readonly access: Access;
  /** The view link, when this device knows it (it created the board or changed its links). */
  readonly viewUrl: string | undefined;
  readonly actions: ShareActions;
  readonly onRotated: (links: NewLinks) => void;
  readonly onRemoved: () => void;
  readonly onClose: () => void;
}

type Step = 'idle' | 'confirmRotate' | 'confirmRemove' | 'busy';

/**
 * Share and manage a board (TZ-35): copy the links, change them (the old ones
 * stop working) or delete the board. A modal dialog; Escape closes it.
 */
export function SharePanel({
  boardId,
  access,
  viewUrl,
  actions,
  onRotated,
  onRemoved,
  onClose,
}: Props) {
  const [step, setStep] = useState<Step>('idle');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'edit' | 'view' | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const origin = location.origin;
  const editUrl = access.role === 'edit' ? linkFor(origin, boardId, access) : undefined;
  const view = access.role === 'view' ? linkFor(origin, boardId, access) : viewUrl;

  useEffect(() => {
    const opener = document.activeElement;
    first.current?.focus();
    return () => {
      if (opener instanceof HTMLElement || opener instanceof SVGElement) opener.focus();
    };
  }, []);

  const copy = (which: 'edit' | 'view', text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(which);
    });
  };

  const run = (action: () => Promise<void>, failed: string) => {
    setStep('busy');
    setError(null);
    action().catch(() => {
      setError(failed);
      setStep('idle');
    });
  };

  return (
    <div
      className="sheet-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="sheet share"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(e) => {
          e.stopPropagation(); // the board's shortcuts are off while this is open
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <h2 id={titleId}>{t.share.title}</h2>
        {editUrl !== undefined && (
          <LinkRow
            label={t.share.editLabel}
            url={editUrl}
            copied={copied === 'edit'}
            onCopy={() => {
              copy('edit', editUrl);
            }}
            buttonRef={first}
          />
        )}
        {view !== undefined ? (
          <LinkRow
            label={t.share.viewLabel}
            url={view}
            copied={copied === 'view'}
            onCopy={() => {
              copy('view', view);
            }}
            {...(editUrl === undefined ? { buttonRef: first } : {})}
          />
        ) : (
          <p className="hint">{t.share.viewUnknown}</p>
        )}
        {actions.info !== undefined && actions.info.retentionDays !== null && (
          <p className="hint">{t.share.retention(actions.info.retentionDays)}</p>
        )}

        {access.role === 'edit' && (
          <section aria-label={t.share.manage} className="manage">
            {step === 'confirmRotate' || step === 'confirmRemove' ? (
              <div role="alert" className="confirm">
                <p>{step === 'confirmRotate' ? t.share.rotateConfirm : t.share.removeConfirm}</p>
                <button
                  className={step === 'confirmRemove' ? 'danger' : 'primary'}
                  onClick={() => {
                    if (step === 'confirmRotate') {
                      run(async () => {
                        onRotated(await actions.rotate());
                      }, t.share.rotateFailed);
                    } else {
                      run(async () => {
                        await actions.remove();
                        onRemoved();
                      }, t.share.removeFailed);
                    }
                  }}
                >
                  {step === 'confirmRotate' ? t.share.rotateDo : t.share.removeDo}
                </button>
                <button
                  onClick={() => {
                    setStep('idle');
                  }}
                >
                  {t.share.cancel}
                </button>
              </div>
            ) : (
              <div className="actions">
                <button
                  disabled={step === 'busy'}
                  onClick={() => {
                    setStep('confirmRotate');
                  }}
                >
                  {t.share.rotate}
                </button>
                <button
                  className="danger-text"
                  disabled={step === 'busy'}
                  onClick={() => {
                    setStep('confirmRemove');
                  }}
                >
                  {t.share.remove}
                </button>
              </div>
            )}
            {error !== null && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
          </section>
        )}
        <button
          className="close"
          {...(editUrl === undefined && view === undefined ? { ref: first } : {})}
          onClick={onClose}
        >
          {t.share.close}
        </button>
      </div>
    </div>
  );
}

function LinkRow({
  label,
  url,
  copied,
  onCopy,
  buttonRef,
}: {
  readonly label: string;
  readonly url: string;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  const id = useId();
  return (
    <div className="link-row">
      <label htmlFor={id}>{label}</label>
      <div>
        <input
          id={id}
          readOnly
          value={url}
          onFocus={(e) => {
            e.currentTarget.select();
          }}
        />
        <button ref={buttonRef} onClick={onCopy}>
          {copied ? t.share.copied : t.share.copy}
        </button>
      </div>
    </div>
  );
}
