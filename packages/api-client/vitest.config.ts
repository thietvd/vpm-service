import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['@vpm/source', 'module', 'browser', 'development|production'],
  },
  ssr: {
    resolve: {
      conditions: ['@vpm/source', 'module', 'node', 'development|production'],
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
