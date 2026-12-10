import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { API_URL } from './api/boards';
import { locale } from './i18n';
import { installErrorReporting, postReport } from './errors';
import { registerServiceWorker } from './serviceWorker';
import './styles/tokens.css';
import './styles/app.css';

document.documentElement.lang = locale;
installErrorReporting({ send: postReport(API_URL), release: __RELEASE__ });
if (import.meta.env.PROD) registerServiceWorker(__RELEASE__);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
