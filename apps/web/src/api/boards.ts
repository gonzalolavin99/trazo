/** HTTP API client (apps/server/src/http/app.ts). */

export interface CreatedBoard {
  readonly id: string;
  readonly title: string;
  readonly editToken: string;
  readonly viewToken: string;
  readonly editUrl: string;
  readonly viewUrl: string;
}

/** Base URL of the API: same origin in development, the sync server in production. */
export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(
  /\/$/,
  '',
);

export async function createBoard(
  title = '',
  fetchImpl: typeof fetch = fetch,
  apiUrl = API_URL,
): Promise<CreatedBoard> {
  const res = await fetchImpl(`${apiUrl}/api/boards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(`Board creation failed (${res.status})`);
  return (await res.json()) as CreatedBoard;
}

export interface BoardInfo {
  readonly id: string;
  readonly title: string;
  readonly role: 'edit' | 'view';
  /** Days without use after which the server deletes a board; null: never. */
  readonly retentionDays: number | null;
}

export interface NewLinks {
  readonly editToken: string;
  readonly viewToken: string;
  readonly editUrl: string;
  readonly viewUrl: string;
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

export async function getBoard(
  boardId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  apiUrl = API_URL,
): Promise<BoardInfo> {
  const res = await fetchImpl(`${apiUrl}/api/boards/${boardId}`, { headers: auth(token) });
  if (!res.ok) throw new Error(`Board lookup failed (${res.status})`);
  return (await res.json()) as BoardInfo;
}

/** Replaces the board's edit and view links; the old ones stop working (edit link only). */
export async function rotateLinks(
  boardId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  apiUrl = API_URL,
): Promise<NewLinks> {
  const res = await fetchImpl(`${apiUrl}/api/boards/${boardId}/rotate`, {
    method: 'POST',
    headers: auth(token),
  });
  if (!res.ok) throw new Error(`Changing the links failed (${res.status})`);
  return (await res.json()) as NewLinks;
}

/** Deletes the board for everyone (edit link only). */
export async function deleteBoard(
  boardId: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  apiUrl = API_URL,
): Promise<void> {
  const res = await fetchImpl(`${apiUrl}/api/boards/${boardId}`, {
    method: 'DELETE',
    headers: auth(token),
  });
  if (!res.ok && res.status !== 404) throw new Error(`Deleting failed (${res.status})`);
}
