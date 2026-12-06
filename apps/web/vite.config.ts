import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** In development the API and WebSocket are proxied to the local server (pnpm dev). */
const SERVER = process.env.TRAZO_SERVER_URL ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': SERVER,
      '/ws': { target: SERVER.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { target: 'es2022', sourcemap: true },
});
