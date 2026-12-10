/**
 * Reports uncaught errors to the server (POST /api/client-errors, PLAN §15.3),
 * so production problems show up in the server logs and metrics. Reports never
 * carry the URL fragment (it holds the board token) and are capped per page.
 */
export interface ErrorReport {
  readonly message: string;
  readonly stack?: string;
  readonly url: string;
  readonly release: string;
  readonly userAgent: string;
}

export interface ReportingOptions {
  readonly send: (report: ErrorReport) => void;
  readonly release: string;
  /** Reports sent per page load at most. */
  readonly max?: number;
  readonly target?: Pick<Window, 'addEventListener' | 'removeEventListener' | 'location'> & {
    readonly navigator: Pick<Navigator, 'userAgent'>;
  };
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** Starts reporting; returns a function that stops it. */
export function installErrorReporting({
  send,
  release,
  max = 5,
  target = window,
}: ReportingOptions): () => void {
  const seen = new Set<string>();
  const report = (error: unknown, fallback: string) => {
    if (seen.size >= max) return;
    const message = clip(
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : typeof error === 'string'
          ? error
          : fallback,
      1000,
    );
    if (seen.has(message)) return;
    seen.add(message);
    const stack = error instanceof Error && error.stack ? clip(error.stack, 8000) : undefined;
    const { origin, pathname } = target.location;
    try {
      send({
        message,
        ...(stack === undefined ? {} : { stack }),
        url: clip(`${origin}${pathname}`, 2000), // never the #fragment: it holds the token
        release,
        userAgent: clip(target.navigator.userAgent, 512),
      });
    } catch {
      // Reporting must never throw into the page.
    }
  };
  const onError = (e: Event) => {
    const event = e as ErrorEvent;
    report(event.error, event.message);
  };
  const onRejection = (e: Event) => {
    report((e as PromiseRejectionEvent).reason, 'Unhandled promise rejection');
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

/** Sends a report with `fetch` (keepalive, so it survives a page unload); failures are ignored. */
export function postReport(apiUrl: string, fetchImpl: typeof fetch = fetch) {
  return (report: ErrorReport): void => {
    void fetchImpl(`${apiUrl}/api/client-errors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => undefined);
  };
}
