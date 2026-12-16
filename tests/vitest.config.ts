import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/globalSetup.ts'],
    // The port-gate "--all" test boots a shell and runs every ported file
    // inside this budget. 30s was tight on a 2-core runner and flipped.
    testTimeout: 60000,
    hookTimeout: 60000,
    environment: 'node',
    // Integration tests share one live API + SurrealDB; running test files in
    // parallel creates artificial write contention. Run them sequentially.
    fileParallelism: false,
  },
  resolve: {
    alias: {
      '@memory-stack/core': path.resolve(__dirname, '../packages/core/dist/index.js'),
    },
  },
});
