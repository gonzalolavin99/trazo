/**
 * Registers the app shell service worker (public/sw.js, TZ-36) in production
 * builds, so a board opened once also opens with no network.
 */
export function registerServiceWorker(
  release: string,
  nav: { readonly serviceWorker?: Pick<ServiceWorkerContainer, 'register'> } = navigator,
): void {
  const container = nav.serviceWorker;
  if (container === undefined) return; // old browsers, some private modes
  container
    .register(`/sw.js?v=${encodeURIComponent(release)}`, { scope: '/' })
    .catch((error: unknown) => {
      console.warn('Service worker registration failed; no offline start.', error);
    });
}
