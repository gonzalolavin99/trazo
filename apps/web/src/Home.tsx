import { useState } from 'react';
import { createBoard } from './api/boards';
import { rememberLinks } from './board/access';
import { t } from './i18n/en';

export function Home({ navigate }: { readonly navigate: (url: string) => void }) {
  const [state, setState] = useState<'idle' | 'creating' | 'failed'>('idle');

  const onCreate = async () => {
    setState('creating');
    try {
      const board = await createBoard();
      rememberLinks(board.id, board, localStorage);
      navigate(`/b/${board.id}#edit=${board.editToken}`);
    } catch {
      setState('failed');
    }
  };

  return (
    <main className="home">
      <h1>{t.appName}</h1>
      <p>{t.tagline}</p>
      <button className="primary" disabled={state === 'creating'} onClick={() => void onCreate()}>
        {state === 'creating' ? t.creatingBoard : t.newBoard}
      </button>
      {state === 'failed' && (
        <p role="alert" className="error">
          {t.createFailed}
        </p>
      )}
    </main>
  );
}
