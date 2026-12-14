import { cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, type Plugin } from 'vite';

const MIME_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function publicDemoPlugin(rootDir: string): Plugin {
  const demoDir = path.resolve(rootDir, 'public-demo');
  let resolvedOutDir = path.resolve(rootDir, 'dist');
  let isBuild = false;

  return {
    name: 'vpm-public-demo',
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
      isBuild = config.command === 'build';
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== 'GET' && req.method !== 'HEAD')) {
          next();
          return;
        }
        const pathname = new URL(req.url, 'http://localhost').pathname;
        const relPath = pathname.replace(/^\/+/, '');
        if (!relPath) {
          next();
          return;
        }
        const candidate = path.resolve(demoDir, relPath);
        const relCheck = path.relative(demoDir, candidate);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          next();
          return;
        }
        if (!existsSync(candidate) || !statSync(candidate).isFile()) {
          next();
          return;
        }
        const ext = path.extname(candidate).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.end(readFileSync(candidate));
      });
    },
    closeBundle() {
      if (!isBuild || !existsSync(demoDir)) {
        return;
      }
      cpSync(demoDir, resolvedOutDir, { recursive: true, force: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isDemo = mode === 'demo';
  return {
    plugins: [react(), ...(isDemo ? [publicDemoPlugin(import.meta.dirname)] : [])],
    define: {
      'import.meta.env.VITE_MOCK_API': JSON.stringify(isDemo ? '1' : '0'),
    },
    resolve: {
      conditions: ['@vpm/source', ...defaultClientConditions],
    },
  };
});
