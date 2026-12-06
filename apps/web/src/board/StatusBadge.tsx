import { t } from '../i18n/en';
import type { SyncStatus } from '../sync/client';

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

/** Connection indicator (PLAN §8.2), announced politely to screen readers. */
export function StatusBadge({ status }: { readonly status: SyncStatus }) {
  return (
    <span className="status" data-status={status.kind} role="status" aria-live="polite">
      {statusText(status)}
    </span>
  );
}
