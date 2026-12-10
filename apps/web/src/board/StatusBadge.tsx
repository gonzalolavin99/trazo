import { t } from '../i18n/en';
import type { SyncStatus } from '../sync/client';

/** The full sentence for a status (PLAN §8.6: errors written for humans). */
export function statusText(status: SyncStatus): string {
  switch (status.kind) {
    case 'connecting':
      return t.status.connecting;
    case 'online':
      return status.pending > 0 ? t.status.syncing(status.pending) : t.status.online;
    case 'offline':
      return t.status.offline;
    case 'error':
      return status.code in t.errors
        ? t.errors[status.code as keyof typeof t.errors]
        : t.errors.generic;
  }
}

/** A short label that fits the board bar; null when the full sentence is short already. */
function shortLabel(status: SyncStatus): string | null {
  if (status.kind === 'offline') return t.status.offlineShort;
  if (status.kind === 'error') return t.status.errorShort;
  return null;
}

/**
 * Connection indicator (PLAN §8.2), announced politely to screen readers. The
 * bar shows a short label; screen readers get the whole sentence, and
 * {@link StatusBanner} shows it under the bar.
 */
export function StatusBadge({ status }: { readonly status: SyncStatus }) {
  const full = statusText(status);
  const label = shortLabel(status);
  return (
    <span
      className="status"
      data-status={status.kind}
      role="status"
      aria-live="polite"
      title={label === null ? undefined : full}
    >
      {label === null ? (
        full
      ) : (
        <>
          <span aria-hidden="true">{label}</span>
          <span className="visually-hidden">{full}</span>
        </>
      )}
    </span>
  );
}

/** The long offline or error sentence, over the top of the board (it never moves the canvas). */
export function StatusBanner({ status }: { readonly status: SyncStatus }) {
  if (status.kind !== 'offline' && status.kind !== 'error') return null;
  return (
    <p className="status-banner" data-status={status.kind} aria-hidden="true">
      {statusText(status)}
    </p>
  );
}
