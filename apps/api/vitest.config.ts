import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        target: 'esnext',
        parser: {
          syntax: 'typescript',
          decorators: true,
        },
        transform: {
          legacyDecorator: true,
          decoratorMetadata: true,
        },
      },
    }),
  ],
  resolve: {
    alias: {
      '@vpm/shared': path.resolve(import.meta.dirname, '../../packages/shared/src/index.ts'),
      '@vpm/email-parser': path.resolve(
        import.meta.dirname,
        '../../packages/email-parser/src/index.ts',
      ),
      '@vpm/sla-engine': path.resolve(
        import.meta.dirname,
        '../../packages/sla-engine/src/index.ts',
      ),
    },
    conditions: ['@vpm/source'],
  },
  test: {
    globalSetup: ['./test/helpers/app-template.ts'],
    setupFiles: [path.resolve(import.meta.dirname, './test/setup/safe-request.ts')],
  },
});
