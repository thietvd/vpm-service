import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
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

const ALLOWED_DEMO_FILES: ReadonlySet<string> = new Set([
  'mockServiceWorker.js',
  'mau/anh-1.webp',
  'mau/anh-2.webp',
  'mau/anh-3.webp',
  'mau/anh-4.webp',
]);

function blockDirectPublicDemoMiddleware(): Plugin {
  return {
    name: 'vpm-block-public-demo-direct',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) {
          next();
          return;
        }
        const pathname = new URL(req.url, 'http://localhost').pathname;
        if (pathname === '/public-demo' || pathname.startsWith('/public-demo/')) {
          res.statusCode = 404;
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export function publicDemoPlugin(rootDir: string, customDemoDir?: string): Plugin {
  const demoDir = customDemoDir ?? path.resolve(rootDir, 'public-demo');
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
        if (pathname === '/public-demo' || pathname.startsWith('/public-demo/')) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const relPath = pathname.replace(/^\/+/, '');
        if (relPath.startsWith('mau/') && !ALLOWED_DEMO_FILES.has(relPath)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        if (!ALLOWED_DEMO_FILES.has(relPath)) {
          next();
          return;
        }
        const candidate = path.resolve(demoDir, relPath);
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
      for (const relPath of ALLOWED_DEMO_FILES) {
        const src = path.resolve(demoDir, relPath);
        if (!existsSync(src) || !statSync(src).isFile()) {
          continue;
        }
        const dest = path.resolve(resolvedOutDir, relPath);
        mkdirSync(path.dirname(dest), { recursive: true });
        copyFileSync(src, dest);
      }
    },
  };
}

function createProxyAgent(target: string): http.Agent | https.Agent {
  const protocol = new URL(target).protocol;
  return protocol === 'https:'
    ? new https.Agent({ keepAlive: false })
    : new http.Agent({ keepAlive: false });
}

export default defineConfig(({ mode }) => {
  const isDemo = mode === 'demo';
  const disableDotEnv = mode === 'e2e-real' || process.env.VPM_DISABLE_DOTENV === '1';
  const apiTarget = process.env.VPM_API_TARGET?.trim() || 'http://127.0.0.1:3000';
  const apiProxy = isDemo
    ? undefined
    : {
        '/api': {
          target: apiTarget,
          changeOrigin: false,
          agent: createProxyAgent(apiTarget),
        },
      };

  return {
    ...(disableDotEnv ? { envDir: false } : {}),
    plugins: [
      react(),
      blockDirectPublicDemoMiddleware(),
      ...(isDemo ? [publicDemoPlugin(import.meta.dirname)] : []),
    ],
    define: {
      'import.meta.env.VITE_MOCK_API': JSON.stringify(isDemo ? '1' : '0'),
    },
    resolve: {
      conditions: ['@vpm/source', ...defaultClientConditions],
    },
    ...(apiProxy
      ? {
          server: {
            proxy: apiProxy,
          },
          preview: {
            proxy: apiProxy,
          },
        }
      : {}),
  };
});
