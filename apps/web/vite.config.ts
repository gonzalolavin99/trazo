import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** In development the API and WebSocket are proxied to the local server (npm run dev). */
const SERVER = process.env.TRAZO_SERVER_URL ?? 'http://127.0.0.1:8787';

/** Build id sent with client error reports: the commit on Vercel, `dev` locally. */
const RELEASE = (process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev').slice(0, 12);

export default defineConfig({
  plugins: [react()],
  define: { __RELEASE__: JSON.stringify(RELEASE) },
  server: {
    port: 5173,
    proxy: {
      '/api': SERVER,
      '/ws': { target: SERVER.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { target: 'es2022', sourcemap: true },
});
