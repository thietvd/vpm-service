import react from '@vitejs/plugin-react';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

const sharedResolve = {
  resolve: {
    conditions: ['@vpm/source', ...defaultClientConditions],
  },
  ssr: {
    resolve: {
      conditions: ['@vpm/source', ...defaultServerConditions],
    },
  },
};

export default defineConfig({
  plugins: [react()],
  ...sharedResolve,
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['scripts/**/*.test.ts', 'test/**/*.test.ts', 'src/**/*.test.ts'],
          exclude: ['test/build-no-mock.test.ts'],
          setupFiles: ['./test/setup.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          include: ['src/**/*.test.tsx'],
          setupFiles: ['./test/setup.ts'],
          css: {
            include: [/restore-cover\.css$/],
          },
        },
      },
    ],
  },
});
