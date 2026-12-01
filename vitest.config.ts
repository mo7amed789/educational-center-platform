import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.mjs'],
    // Integration files share one SQLite fixture database.
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
    globalSetup: ['./tests/setup.ts'],
  },
});
