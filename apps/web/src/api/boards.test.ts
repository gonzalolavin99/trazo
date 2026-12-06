import { describe, expect, it, vi } from 'vitest';
import { createBoard } from './boards';

describe('createBoard', () => {
  it('posts to the configured API and returns the board', async () => {
    const board = {
      id: 'b',
      title: '',
      editToken: 'e',
      viewToken: 'v',
      editUrl: 'x',
      viewUrl: 'y',
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(board), { status: 201 }));
    await expect(createBoard('T', fetchImpl, 'https://api.test')).resolves.toEqual(board);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.test/api/boards',
      expect.objectContaining({ method: 'POST', body: '{"title":"T"}' }),
    );
  });

  it('throws on server errors', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{}', { status: 500 }));
    await expect(createBoard('', fetchImpl, '')).rejects.toThrow(/500/);
  });
});
