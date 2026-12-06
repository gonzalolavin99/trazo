/** HTTP API client (apps/server/src/http/app.ts). */

export interface CreatedBoard {
  readonly id: string;
  readonly title: string;
  readonly editToken: string;
  readonly viewToken: string;
  readonly editUrl: string;
  readonly viewUrl: string;
}

export async function createBoard(
  title = '',
  fetchImpl: typeof fetch = fetch,
): Promise<CreatedBoard> {
  const res = await fetchImpl('/api/boards', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(`Board creation failed (${res.status})`);
  return (await res.json()) as CreatedBoard;
}
