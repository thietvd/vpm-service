import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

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

describe('Production build vs Demo build isolation (Điểm cần soát 1)', () => {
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

      for (const file of files) {
        const bytes = readFileSync(file);
        for (const forbidden of FORBIDDEN_STRINGS) {
          expect(
            bytes.includes(Buffer.from(forbidden, 'utf8')),
            `Unexpected "${forbidden}" found in ${path.relative(prodOutDir, file)}`,
          ).toBe(false);
        }
      }
    } finally {
      rmSync(prodOutDir, { recursive: true, force: true });
    }
  });

  it('includes mockServiceWorker.js and __mock in demo build, and ignores unlisted files in public-demo', async () => {
    const demoOutDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-demo-'));
    const unlistedDemoFile = path.join(webRoot, 'public-demo', '_unlisted-test-sentinel.txt');
    writeFileSync(unlistedDemoFile, 'should-not-be-copied', 'utf8');
    try {
      await build({
        root: webRoot,
        configFile: path.join(webRoot, 'vite.config.ts'),
        mode: 'demo',
        logLevel: 'silent',
        build: {
          outDir: demoOutDir,
          emptyOutDir: true,
        },
      });

      expect(existsSync(path.join(demoOutDir, 'mockServiceWorker.js'))).toBe(true);
      expect(existsSync(path.join(demoOutDir, '_unlisted-test-sentinel.txt'))).toBe(false);

      const jsFiles = collectFiles(demoOutDir).filter((f) => /\.js$/i.test(f));
      const hasMock = jsFiles.some((f) => readFileSync(f, 'utf8').includes('__mock'));
      expect(hasMock).toBe(true);
    } finally {
      rmSync(unlistedDemoFile, { force: true });
      rmSync(demoOutDir, { recursive: true, force: true });
    }
  });
});
