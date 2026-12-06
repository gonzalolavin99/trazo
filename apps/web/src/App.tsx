import { useEffect, useState } from 'react';
import { BoardPage } from './board/BoardPage';
import { Home } from './Home';

const BOARD_PATH = /^\/b\/([A-Za-z0-9_-]{8,64})\/?$/;

/** Two routes: `/` and `/b/:id`. A router library is not worth it yet. */
export function App() {
  const [path, setPath] = useState(() => location.pathname);

  useEffect(() => {
    const onPop = () => {
      setPath(location.pathname);
    };
    addEventListener('popstate', onPop);
    return () => {
      removeEventListener('popstate', onPop);
    };
  }, []);

  const navigate = (url: string) => {
    history.pushState(null, '', url);
    setPath(location.pathname);
  };

  const match = BOARD_PATH.exec(path);
  return match?.[1] ? (
    <BoardPage key={match[1]} boardId={match[1]} />
  ) : (
    <Home navigate={navigate} />
  );
}
