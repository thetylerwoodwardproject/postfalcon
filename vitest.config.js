import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.js'],
    // web/ (the React front end) has its own Vitest setup: cd web && npm test.
    exclude: ['**/node_modules/**', 'web/**'],
    fileParallelism: false,
    hookTimeout: 20000,
    testTimeout: 20000,
  },
});
