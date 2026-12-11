/**
 * Capability tokens arrive in the URL fragment (`#edit=…` / `#view=…`, ADR 0005).
 * They are kept on this device and removed from the address bar so they don't
 * end up in screenshots or browser sync of the visible URL.
 */
export type Role = 'edit' | 'view';

export interface Access {
  readonly role: Role;
  readonly token: string;
  /**
   * A view token kept next to an edit one: if the edit link was changed (the
   * token is refused), the view link the person opened still works.
   */
  readonly fallback?: { readonly role: 'view'; readonly token: string };
}

const key = (boardId: string) => `trazo:access:${boardId}`;
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;

export function parseFragment(hash: string): Access | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  for (const role of ['edit', 'view'] as const) {
    const token = params.get(role);
    if (token !== null && TOKEN.test(token)) return { role, token };
  }
  return undefined;
}

/** Reads the token from the fragment (and stores it) or from storage. */
export function resolveAccess(
  boardId: string,
  location: Location,
  storage: Storage,
): Access | undefined {
  const fromUrl = parseFragment(location.hash);
  if (fromUrl) {
    const stored = loadAccess(boardId, storage);
    // Never downgrade an edit token we already have to a view token, but keep
    // the view token in case the edit one was revoked. A new edit link (after
    // the links were changed) replaces the stored one.
    const access: Access =
      stored?.role === 'edit' && fromUrl.role === 'view'
        ? { role: 'edit', token: stored.token, fallback: { role: 'view', token: fromUrl.token } }
        : fromUrl;
    storage.setItem(key(boardId), JSON.stringify(access));
    history.replaceState(null, '', location.pathname + location.search);
    return access;
  }
  return loadAccess(boardId, storage);
}

function loadAccess(boardId: string, storage: Storage): Access | undefined {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(key(boardId)) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { role, token, fallback } = parsed as Record<string, unknown>;
    if (!((role === 'edit' || role === 'view') && typeof token === 'string' && TOKEN.test(token)))
      return undefined;
    const view = (fallback as Record<string, unknown> | undefined)?.token;
    return role === 'edit' && typeof view === 'string' && TOKEN.test(view)
      ? { role, token, fallback: { role: 'view', token: view } }
      : { role, token };
  } catch {
    return undefined;
  }
}

/** Share links for a board created on this device. */
export function rememberLinks(
  boardId: string,
  links: { editUrl: string; viewUrl: string },
  storage: Storage,
): void {
  storage.setItem(`trazo:links:${boardId}`, JSON.stringify(links));
}

export function loadLinks(
  boardId: string,
  storage: Storage,
): { editUrl: string; viewUrl: string } | undefined {
  try {
    return (JSON.parse(storage.getItem(`trazo:links:${boardId}`) ?? 'null') ?? undefined) as
      { editUrl: string; viewUrl: string } | undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a token on this device (after the links were changed here). */
export function storeAccess(boardId: string, access: Access, storage: Storage): void {
  storage.setItem(key(boardId), JSON.stringify(access));
}

/** Forgets a board's token and links (after it was deleted). */
export function forgetAccess(boardId: string, storage: Storage): void {
  storage.removeItem(key(boardId));
  storage.removeItem(`trazo:links:${boardId}`);
}

/** The link that gives `access` to a board, built from a token held on this device. */
export function linkFor(origin: string, boardId: string, access: Access): string {
  return `${origin}/b/${boardId}#${access.role}=${access.token}`;
}
