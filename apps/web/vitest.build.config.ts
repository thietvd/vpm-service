import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['@vpm/source', ...defaultClientConditions],
  },
  ssr: {
    resolve: {
      conditions: ['@vpm/source', ...defaultServerConditions],
    },
  },
  test: {
    environment: 'node',
    include: ['test/build-no-mock.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});
