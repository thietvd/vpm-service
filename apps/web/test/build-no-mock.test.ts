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
import { build, createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../e2e/helpers-core';
import { publicDemoPlugin } from '../vite.config';

const webRoot = path.resolve(import.meta.dirname, '..');
const samplePhotos = ['mau/anh-1.webp', 'mau/anh-2.webp', 'mau/anh-3.webp', 'mau/anh-4.webp'];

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

function expectDemoAssets(sourceDir: string, outDir: string, photos: string[]) {
  const expected = ['mockServiceWorker.js', ...photos];
  const copied = collectFiles(outDir)
    .map((file) => path.relative(outDir, file).split(path.sep).join('/'))
    .filter(
      (file) =>
        file.startsWith('mau/') ||
        file.startsWith('public-demo/') ||
        existsSync(path.join(sourceDir, file)),
    );
  expect(copied.sort()).toEqual(expected.sort());
  for (const file of expected) {
    expect(readFileSync(path.join(outDir, file))).toEqual(readFileSync(path.join(sourceDir, file)));
  }
}

const FORBIDDEN_STRINGS = [
  'msw',
  '__mock',
  'vpm-mock-db',
  'dieuphoi.mb',
  'nganhang.a',
  'anh-1.webp',
  '/viec-cua-toi',
  '/hop-thu',
  '/cho-duyet',
  '/ky-xac-nhan',
  '/bao-cao',
  '/dashboard/widget',
  '/reports/tickets',
  '/emails',
  'ktv-bottom-nav',
  'mantine-BarChart',
  'mantine-DonutChart',
  'mantine-AreaChart',
  'mantine-LineChart',
  '.recharts-surface',
  '.recharts-brush-slide',
  '.recharts-brush-traveller',
  '--chart-grid-color',
  '--chart-cursor-fill',
  '--chart-bar-label-color',
  'mockServiceWorker',
  'ktv.mb1',
  'ktv.mb2',
  'anh-2.webp',
  'anh-3.webp',
  'anh-4.webp',
  '/ticket/moi',
];

/** Chuỗi cấm mà bản demo phải có, trừ nhóm CSS biểu đồ (có ca riêng): thiếu thì phép quét bản thường không còn bắt được gì. */
const LIVE_IN_DEMO = [
  'msw',
  '__mock',
  'vpm-mock-db',
  'dieuphoi.mb',
  'nganhang.a',
  'ktv.mb1',
  'ktv.mb2',
  'anh-1.webp',
  'anh-2.webp',
  'anh-3.webp',
  'anh-4.webp',
  '/viec-cua-toi',
  '/hop-thu',
  '/cho-duyet',
  '/ky-xac-nhan',
  '/bao-cao',
  '/dashboard/widget',
  '/emails',
  '/reports/tickets',
  'ktv-bottom-nav',
  'mockServiceWorker',
  '/ticket/moi',
] as const;

/** Chống trường hợp phép quét chạy trên một bản build rỗng hoặc thiếu màn. */
const REQUIRED_ROUTE_MODULES = [
  '/src/routes/management/audit.tsx',
  '/src/routes/management/customers.tsx',
  '/src/routes/management/equipment.tsx',
  '/src/routes/management/equipment-detail.tsx',
  '/src/routes/management/excel.tsx',
  '/src/routes/management/settings.tsx',
  '/src/routes/management/sla.tsx',
  '/src/routes/management/teams.tsx',
  '/src/routes/management/users.tsx',
] as const;

function findMissingModules(moduleIds: readonly string[]): string[] {
  return REQUIRED_ROUTE_MODULES.filter((id) => !moduleIds.some((item) => item.endsWith(id)));
}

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

/** Các chuỗi của `LIVE_IN_DEMO` không tìm thấy trong tệp nào dưới `dir`. */
function findMissingLiveStrings(dir: string): string[] {
  const found = new Set(findForbiddenByteMatches(dir).map((hit) => hit.token));
  return LIVE_IN_DEMO.filter((token) => !found.has(token));
}

/** Chỉ cho đường lịch sử ticket của một máy, viết liền trong một template literal. */
const ALLOWED_TICKET_BEFORE = /`\/equipment\/\$\{[^{}`]{1,80}\}$/;
const ALLOWED_TICKET_AFTER = /^`/;

function findTicketApiMatches(dir: string): Array<{ file: string; token: string }> {
  const token = '/tickets';
  const hits: Array<{ file: string; token: string }> = [];
  for (const file of collectFiles(dir)) {
    const text = readFileSync(file).toString('latin1');
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
      const before = text.slice(Math.max(0, at - 120), at);
      const after = text.slice(at + token.length, at + token.length + 1);
      if (!ALLOWED_TICKET_BEFORE.test(before) || !ALLOWED_TICKET_AFTER.test(after)) {
        hits.push({ file: path.relative(dir, file), token });
      }
    }
  }
  return hits;
}

describe('Production build vs Demo build isolation (Điểm cần soát 1 & W4)', () => {
  const scanTicketApi = (source: string) => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-ticket-scan-'));
    try {
      writeFileSync(path.join(tmpDir, 'bundle.js'), `const a=(e)=>http.get(${source});`, 'utf8');
      return findTicketApiMatches(tmpDir).map((hit) => hit.file);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  };

  it('13-N1: cho qua đúng đường lịch sử ticket của một máy', () => {
    expect(scanTicketApi('`/equipment/${e}/tickets`')).toEqual([]);
    expect(scanTicketApi('`/equipment/${encodeURIComponent(String(e))}/tickets`')).toEqual([]);
  });

  it.each([
    '`/tickets`',
    '`/tickets/${e}`',
    '`/me/tickets`',
    '`/customers/${e}/tickets`',
    '`/equipment/${e}/tickets/export`',
    '`/equipment/${e}/tickets?x=1`',
    '`${p(e)}/tickets`',
    '"/equipment/"+e+"/tickets"',
  ])('13-N1: bắt đường ticket khác: %s', (source) => {
    expect(scanTicketApi(source)).toEqual(['bundle.js']);
  });

  const inTempBundle = <T>(source: string, scan: (dir: string) => T): T => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-string-scan-'));
    try {
      writeFileSync(path.join(tmpDir, 'bundle.js'), source, 'utf8');
      return scan(tmpDir);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  };

  it('B1: tệp tạm chứa tài khoản demo KTV thì bị bắt', () => {
    const hits = inTempBundle('const u="ktv.mb1";', findForbiddenByteMatches);
    expectSafe(
      hits.length === 1 && hits[0]?.file === 'bundle.js' && hits[0]?.token === 'ktv.mb1',
      'Tệp tạm phải bị bắt đúng một chuỗi cấm',
    );
  });

  it('B4: thư mục thiếu một chuỗi của bản demo thì báo đúng chuỗi đó', () => {
    const source = LIVE_IN_DEMO.filter((token) => token !== 'ktv.mb2').join('\n');
    expect(inTempBundle(source, findMissingLiveStrings)).toEqual(['ktv.mb2']);
  });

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

  it('catches @mantine/charts/styles.css when imported without any chart JS (counterfactual for L2-6)', async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vpm-charts-css-only-'));
    const outDir = path.join(tmpRoot, 'out');
    try {
      const chartsCssPath = path
        .resolve(webRoot, 'node_modules/@mantine/charts/styles.css')
        .replace(/\\/g, '/');
      writeFileSync(
        path.join(tmpRoot, 'index.html'),
        '<!doctype html><html><body><script type="module" src="/entry.js"></script></body></html>',
        'utf8',
      );
      writeFileSync(path.join(tmpRoot, 'entry.js'), `import '${chartsCssPath}';\n`, 'utf8');

      await build({
        root: tmpRoot,
        configFile: false,
        mode: 'production',
        logLevel: 'silent',
        build: {
          outDir,
          emptyOutDir: true,
        },
      });

      const hits = findForbiddenByteMatches(outDir);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.some((h) => h.file.endsWith('.css'))).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('rejects demo JS modules, M5/email/ticket endpoints, and @mantine/charts CSS from normal build', async () => {
    const prodOutDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-prod-modules-'));
    try {
      const output = await build({
        root: webRoot,
        configFile: path.join(webRoot, 'vite.config.ts'),
        mode: 'production',
        logLevel: 'silent',
        build: {
          outDir: prodOutDir,
          emptyOutDir: true,
        },
      });

      const outputs = Array.isArray(output) ? output : [output];
      const bundledModules: Array<{ file: string; id: string; renderedLength: number }> = [];
      for (const roll of outputs) {
        if (!('output' in roll)) continue;
        for (const item of roll.output) {
          if (item.type === 'chunk') {
            for (const [modId, info] of Object.entries(item.modules)) {
              const normalizedId = modId.replace(/\\/g, '/');
              if (info.renderedLength > 0 || normalizedId.includes('@mantine/charts')) {
                bundledModules.push({
                  file: item.fileName,
                  id: normalizedId,
                  renderedLength: info.renderedLength,
                });
              }
            }
          }
        }
      }

      const forbiddenModulePatterns = [
        '/src/routes/coord.tsx',
        '/src/routes/ktv.tsx',
        '/src/routes/approvals.tsx',
        '/src/routes/samples.tsx',
        '/src/layout/KtvLayout.tsx',
        '/src/pages/tickets/',
        '/src/pages/emails/',
        '/src/pages/home/',
        '/src/pages/ktv/',
        '/src/pages/approvals/',
        '/src/pages/bank/',
        '/src/pages/samples/',
        '@mantine/charts',
      ];
      const leakedModules = bundledModules.filter((m) =>
        forbiddenModulePatterns.some((pattern) => m.id.includes(pattern)),
      );
      expect(leakedModules).toEqual([]);

      // B3: đủ module route quản trị, và bỏ một module thì bị báo đúng tên.
      const moduleIds = bundledModules.map((m) => m.id);
      expect(findMissingModules(moduleIds)).toEqual([]);
      const slaModule = '/src/routes/management/sla.tsx';
      expect(findMissingModules(moduleIds.filter((id) => !id.endsWith(slaModule)))).toEqual([
        slaModule,
      ]);
    } finally {
      rmSync(prodOutDir, { recursive: true, force: true });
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
      expect(findTicketApiMatches(prodOutDir)).toEqual([]);
    } finally {
      rmSync(prodOutDir, { recursive: true, force: true });
    }
  });

  it('builds demo with the real vite.config.ts, mock code and only allowlisted demo assets', async () => {
    const demoOutDir = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-real-demo-'));
    const demoDir = path.join(webRoot, 'public-demo');
    try {
      await build({
        root: webRoot,
        configFile: path.join(webRoot, 'vite.config.ts'),
        mode: 'demo',
        logLevel: 'silent',
        build: { outDir: demoOutDir, emptyOutDir: true },
      });

      // Task 5 includes all four sample photos in public-demo/mau/.
      expectDemoAssets(demoDir, demoOutDir, samplePhotos);
      const totalPhotoBytes = samplePhotos.reduce(
        (sum, file) => sum + readFileSync(path.join(demoOutDir, file)).byteLength,
        0,
      );
      expect(totalPhotoBytes).toBeGreaterThan(0);
      expect(totalPhotoBytes).toBeLessThan(1024 * 1024);
      const jsFiles = collectFiles(path.join(demoOutDir, 'assets')).filter((f) =>
        f.endsWith('.js'),
      );
      expect(jsFiles.some((file) => readFileSync(file, 'utf8').includes('__mock'))).toBe(true);
      // B4: chuỗi cấm của dữ liệu và màn demo vẫn còn hiệu lực.
      expect(findMissingLiveStrings(demoOutDir)).toEqual([]);
    } finally {
      rmSync(demoOutDir, { recursive: true, force: true });
    }
  });

  it('includes allowed demo files and ignores unlisted files in isolated demo dir during build', async () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vpm-web-demo-'));
    const demoOutDir = path.join(tmpRoot, 'out');
    const customDemoDir = path.join(tmpRoot, 'public-demo');
    try {
      mkdirSync(path.join(customDemoDir, 'mau'), { recursive: true });
      writeFileSync(path.join(tmpRoot, 'index.html'), '<!doctype html>', 'utf8');
      writeFileSync(path.join(customDemoDir, 'mockServiceWorker.js'), '// mock worker', 'utf8');
      for (const file of samplePhotos) {
        writeFileSync(path.join(customDemoDir, file), file, 'utf8');
      }
      writeFileSync(path.join(customDemoDir, '_unlisted-sentinel.txt'), 'secret-unlisted', 'utf8');
      writeFileSync(path.join(customDemoDir, 'mau', 'unlisted.webp'), 'secret-webp', 'utf8');

      await build({
        root: tmpRoot,
        configFile: false,
        mode: 'demo',
        logLevel: 'silent',
        plugins: [publicDemoPlugin(tmpRoot)],
        build: {
          outDir: demoOutDir,
          emptyOutDir: true,
        },
      });

      expectDemoAssets(customDemoDir, demoOutDir, samplePhotos);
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
