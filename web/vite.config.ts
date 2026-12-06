/// <reference types="vitest/config" />
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The React app for the logged-in pages. `npm run build` writes web/dist, which the Express
// server serves (app.js); `npm run dev` runs Vite's dev server on :5173 and forwards the API,
// uploads and the not-yet-migrated pages to Express on :3000, so you get hot reload against
// the real backend.
const backend = process.env.POSTFALCON_DEV_BACKEND || 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  build: {
    outDir: 'dist',
    // Hashed file names under /app-assets/, served with a long cache by app.js. Kept apart
    // from /assets so nothing in public/ can collide with them.
    assetsDir: 'app-assets',
  },
  server: {
    proxy: Object.fromEntries(
      ['/api', '/uploads', '/login', '/logout', '/pricing', '/dashboard', '/accounts', '/analytics', '/admin', '/oauth', '/style.css', '/common.js', '/csrf.js', '/theme-init.js', '/favicon.svg', '/vendor', '/images']
        .map((p) => [p, { target: backend, changeOrigin: false }])
    ),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
