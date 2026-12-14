import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { build, createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { publicDemoPlugin } from '../vite.config';

const webRoot = path.resolve(import.meta.dirname, '..');

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

const FORBIDDEN_STRINGS = [
  'msw',
  '__mock',
  'vpm-mock-db',
  'dieuphoi.mb',
  'nganhang.a',
  'anh-1.webp',
];

function findForbiddenByteMatches(dir: string): Array<{ file: string; token: string }> {
  const hits: Array<{ file: string; token: string }> = [];
  for (const file of collectFiles(dir)) {
    const bytes = readFileSync(file);
    for (const forbidden of FORBIDDEN_STRINGS) {
      if (bytes.includes(Buffer.from(forbidden, 'utf8'))) {
        hits.push({ file: path.relative(dir, file), token: forbidden });
      }
    }
  }
  return hits;
}

describe('Production build vs Demo build isolation (Điểm cần soát 1 & W4)', () => {
  it('byte scanner catches forbidden tokens in .map, .svg, and extensionless files', () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-scan-check-'));
    try {
      writeFileSync(path.join(tmpDir, 'bundle.js.map'), '{"sources":["msw/browser"]}', 'utf8');
      writeFileSync(path.join(tmpDir, 'icon.svg'), '<svg><!-- __mock --></svg>', 'utf8');
      writeFileSync(path.join(tmpDir, 'noext-asset'), Buffer.from('prefix anh-1.webp suffix'));

      const hits = findForbiddenByteMatches(tmpDir);
      expect(hits).toEqual(
        expect.arrayContaining([
          { file: 'bundle.js.map', token: 'msw' },
          { file: 'icon.svg', token: '__mock' },
          { file: 'noext-asset', token: 'anh-1.webp' },
        ]),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('excludes mock code, service worker, demo assets, and forbidden byte sequences from ALL output files in normal build', async () => {
    const prodOutDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-prod-'));
    try {
      await build({
        root: webRoot,
        configFile: path.join(webRoot, 'vite.config.ts'),
        mode: 'production',
        logLevel: 'silent',
        build: {
          outDir: prodOutDir,
          emptyOutDir: true,
        },
      });

      expect(existsSync(path.join(prodOutDir, 'mockServiceWorker.js'))).toBe(false);
      expect(existsSync(path.join(prodOutDir, 'mau'))).toBe(false);

      const files = collectFiles(prodOutDir);
      expect(files.length).toBeGreaterThan(0);
      expect(findForbiddenByteMatches(prodOutDir)).toEqual([]);
    } finally {
      rmSync(prodOutDir, { recursive: true, force: true });
    }
  });

  it('includes allowed demo files and ignores unlisted files in isolated demo dir during build', async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-demo-'));
    const demoOutDir = path.join(tmpRoot, 'out');
    const customDemoDir = path.join(tmpRoot, 'public-demo');
    mkdirSync(path.join(customDemoDir, 'mau'), { recursive: true });
    writeFileSync(path.join(customDemoDir, 'mockServiceWorker.js'), '// mock worker', 'utf8');
    writeFileSync(path.join(customDemoDir, '_unlisted-sentinel.txt'), 'secret-unlisted', 'utf8');
    writeFileSync(path.join(customDemoDir, 'mau', 'unlisted.webp'), 'secret-webp', 'utf8');

    try {
      await build({
        root: webRoot,
        configFile: false,
        mode: 'demo',
        logLevel: 'silent',
        plugins: [react(), publicDemoPlugin(webRoot, customDemoDir)],
        define: {
          'import.meta.env.VITE_MOCK_API': JSON.stringify('1'),
        },
        resolve: {
          conditions: ['@vpm/source', 'module', 'browser', 'development|production'],
        },
        build: {
          outDir: demoOutDir,
          emptyOutDir: true,
        },
      });

      expect(existsSync(path.join(demoOutDir, 'mockServiceWorker.js'))).toBe(true);
      expect(existsSync(path.join(demoOutDir, '_unlisted-sentinel.txt'))).toBe(false);
      expect(existsSync(path.join(demoOutDir, 'mau', 'unlisted.webp'))).toBe(false);

      const jsFiles = collectFiles(demoOutDir).filter((f) => /\.js$/i.test(f));
      const hasMock = jsFiles.some((f) => readFileSync(f, 'utf8').includes('__mock'));
      expect(hasMock).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('serves only allowlisted demo files in Vite dev server and blocks direct /public-demo/* access', async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-dev-demo-'));
    const customDemoDir = path.join(tmpRoot, 'public-demo');
    mkdirSync(path.join(customDemoDir, 'mau'), { recursive: true });
    writeFileSync(path.join(customDemoDir, 'mockServiceWorker.js'), '// allowlisted-sw', 'utf8');
    writeFileSync(path.join(customDemoDir, 'unlisted.txt'), 'must-not-serve', 'utf8');
    writeFileSync(path.join(customDemoDir, 'mau', 'unlisted.webp'), 'must-not-serve-webp', 'utf8');

    const devServer = await createServer({
      root: tmpRoot,
      configFile: false,
      mode: 'demo',
      logLevel: 'silent',
      plugins: [publicDemoPlugin(tmpRoot, customDemoDir)],
      server: { port: 0, host: '127.0.0.1' },
    });

    try {
      await devServer.listen();
      const address = devServer.httpServer?.address();
      if (!address || typeof address === 'string') {
        throw new Error('Failed to get Vite dev server port');
      }
      const base = `http://127.0.0.1:${address.port}`;

      const swRes = await fetch(`${base}/mockServiceWorker.js`);
      expect(swRes.status).toBe(200);
      expect(await swRes.text()).toContain('allowlisted-sw');

      const directDemoRes = await fetch(`${base}/public-demo/unlisted.txt`);
      expect(directDemoRes.status).toBe(404);

      const directSwRes = await fetch(`${base}/public-demo/mockServiceWorker.js`);
      expect(directSwRes.status).toBe(404);

      const unlistedMauRes = await fetch(`${base}/mau/unlisted.webp`);
      expect(unlistedMauRes.status).toBe(404);

      const rootUnlistedRes = await fetch(`${base}/unlisted.txt`);
      expect(await rootUnlistedRes.text()).not.toContain('must-not-serve');
    } finally {
      await devServer.close();
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
