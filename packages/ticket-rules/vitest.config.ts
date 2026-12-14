import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['@vpm/source', 'module', 'node', 'import', 'default'],
  },
  ssr: {
    resolve: {
      conditions: ['@vpm/source', 'module', 'node', 'import', 'default'],
    },
  },
});
