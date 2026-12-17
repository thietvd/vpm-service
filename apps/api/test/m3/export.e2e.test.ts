import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { ImportResult } from '@vpm/shared';
import { readSheet } from 'read-excel-file/node';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule, configureApp } from '../../src/app.module.js';
import { XLSX_MIME_TYPE } from '../../src/common/excel/excel-export.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { branches, customers } from '../../src/modules/m2-customers/schema.js';
import { EQUIPMENT_EXPORT_MAX_ROWS } from '../../src/modules/m3-equipment/equipment-export.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { createAndLoginUser, insertTestStation } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb } from '../helpers/test-db.js';

function binaryParser(res: request.Response, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('M3 Templates and Equipment Export (e2e)', { timeout: 30_000 }, () => {
  let activeApp: TestApp | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('downloads templates for equipment/modules/contacts, exports with prices (no bios) for ADMIN, round-trips dry_run=true, and masks scope/prices for COORD & APP', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'exp.admin',
      full_name: 'Admin Export',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const coord = await createAndLoginUser(testApp.db, server, {
      username: 'exp.coord',
      full_name: 'Coord Export',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });

    // 1. Download all 3 templates -> Vietnamese headers only, 0 data rows
    for (const kind of ['equipment', 'modules', 'contacts'] as const) {
      const tplRes = await request(server)
        .get(`/api/v1/equipment/import/template?kind=${kind}`)
        .set('Cookie', admin.cookie)
        .buffer(true)
        .parse(binaryParser);
      expect(tplRes.status).toBe(200);
      expect(tplRes.headers['content-type']).toContain(XLSX_MIME_TYPE);
      const rows = await readSheet(tplRes.body as Buffer, { trim: false });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.every((c) => typeof c === 'string' && c.length > 0)).toBe(true);
    }

    // Invalid kind -> 400; COORD -> 403
    expect(
      (
        await request(server)
          .get('/api/v1/equipment/import/template?kind=other')
          .set('Cookie', admin.cookie)
      ).status,
    ).toBe(400);
    expect(
      (
        await request(server)
          .get('/api/v1/equipment/import/template?kind=equipment')
          .set('Cookie', coord.cookie)
      ).status,
    ).toBe(403);

    // 2. Seed 2 machines: one in HN (with terminal_no '00123', prices, bios_password), one in HCM
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH Export', register_address: '10 Duong E' })
      .returning();
    const [br] = await testApp.db
      .insert(branches)
      .values({ customer_id: cust!.id, name: 'CN Export', address: 'Dia chi E', type: 'ONSITE' })
      .returning();

    const create1 = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        serial_no: '00001',
        terminal_no: '00123',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        branch_id: br!.id,
        station_id: hn.id,
        equipment_status: 'IN_USE',
        list_price: 10000,
        sales_price: 12000.5,
        bios_password: 'TopSecretBiosPassword!',
      });
    expect(create1.status).toBe(201);

    const create2 = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        serial_no: '00002',
        terminal_no: '00456',
        equipment_type: 'H68VL',
        customer_id: cust!.id,
        station_id: hcm.id,
        equipment_status: 'IN_USE',
        list_price: 20000,
      });
    expect(create2.status).toBe(201);

    // 3. ADMIN (WEB) export -> 2 machines, has price columns, NO bios_password, terminal_no '00123' is string
    const adminExpRes = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .buffer(true)
      .parse(binaryParser);
    expect(adminExpRes.status).toBe(200);
    expect(adminExpRes.headers['content-type']).toContain(XLSX_MIME_TYPE);
    const adminBuf = adminExpRes.body as Buffer;
    expect(adminBuf.length).toBeLessThan(10 * 1024 * 1024);

    const adminRows = await readSheet(adminBuf, { trim: false });
    expect(adminRows).toHaveLength(3); // header + 2 rows
    const adminHeaders = adminRows[0] as string[];
    expect(adminHeaders).toContain('Giá niêm yết');
    expect(adminHeaders).toContain('Giá bán');
    expect(adminHeaders).toContain('Giá quyết toán');
    expect(adminHeaders).toContain('Giá vốn');
    expect(adminHeaders).not.toContain('Mật khẩu BIOS');
    expect(adminHeaders).not.toContain('bios_password');

    const termIdx = adminHeaders.indexOf('Mã máy (Terminal No.)');
    expect(typeof adminRows[1]?.[termIdx]).toBe('string');
    expect(adminRows[1]?.[termIdx]).toBe('00123');
    // Secret password must never appear in exported file
    expect(JSON.stringify(adminRows)).not.toContain('TopSecretBiosPassword!');

    // Re-import exported file with dry_run=true -> valid_rows = 2, 0 errors, 0 writes
    const reimportRes = await request(server)
      .post('/api/v1/equipment/import')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .field('mode', 'ALL_OR_NOTHING')
      .field('dry_run', 'true')
      .attach('file', adminBuf, 'equipment-export.xlsx');
    expect(reimportRes.status).toBe(200);
    expect(reimportRes.body).toEqual<ImportResult>({
      total_rows: 2,
      valid_rows: 2,
      imported_rows: 0,
      created: 0,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });

    // 4. COORD (HN scope) export -> ONLY HN machine, NO 4 price columns, NO bios_password
    const coordExpRes = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', coord.cookie)
      .buffer(true)
      .parse(binaryParser);
    expect(coordExpRes.status).toBe(200);
    const coordRows = await readSheet(coordExpRes.body as Buffer, { trim: false });
    expect(coordRows).toHaveLength(2); // header + 1 HN row
    const coordHeaders = coordRows[0] as string[];
    expect(coordHeaders).not.toContain('Giá niêm yết');
    expect(coordHeaders).not.toContain('Giá bán');
    expect(coordHeaders).not.toContain('Giá quyết toán');
    expect(coordHeaders).not.toContain('Giá vốn');
    expect(coordHeaders).not.toContain('Mật khẩu BIOS');
    const snIdx = coordHeaders.indexOf('Số seri (S/N)');
    expect(coordRows[1]?.[snIdx]).toBe('00001');

    // 5. ADMIN from APP source -> NO 4 price columns, NO bios_password (Bổ sung Item 3)
    const appExpRes = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .set('X-VPM-Client', 'app')
      .buffer(true)
      .parse(binaryParser);
    expect(appExpRes.status).toBe(200);
    const appRows = await readSheet(appExpRes.body as Buffer, { trim: false });
    const appHeaders = appRows[0] as string[];
    expect(appHeaders).not.toContain('Giá niêm yết');
    expect(appHeaders).not.toContain('Giá bán');
    expect(appHeaders).not.toContain('Giá quyết toán');
    expect(appHeaders).not.toContain('Giá vốn');
    expect(appHeaders).not.toContain('Mật khẩu BIOS');
  });

  it('enforces EXPORT_MAX_ROWS override (3 rows OK, 4 rows -> 400 VALIDATION_FAILED)', async () => {
    const env = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
    const testDb = await createTestDb();
    const fakeHandle: DbHandle = {
      db: testDb.db,
      migrate: async () => {},
      close: async () => {},
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .overrideProvider(EQUIPMENT_EXPORT_MAX_ROWS)
      .useValue(3)
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app, env);

    let closing = false;
    if (process.platform === 'win32') {
      const httpServer = app.getHttpServer();
      httpServer.on('connection', (sock) => {
        const origDestroy = sock.destroy.bind(sock);
        sock.destroy = (...args: Parameters<typeof sock.destroy>) => {
          if (!closing && args.length === 0 && !sock.destroyed) {
            sock.end();
            return sock;
          }
          return origDestroy(...args);
        };
      });
    }

    await app.listen(0, '127.0.0.1');

    activeApp = {
      app,
      db: testDb.db,
      close: async () => {
        closing = true;
        try {
          await app.close();
        } finally {
          await testDb.close();
        }
      },
    };

    const server = app.getHttpServer();
    const hn = await insertTestStation(testDb.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testDb.db, server, {
      username: 'exp.limit.admin',
      full_name: 'Admin Export Limit',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testDb.db
      .insert(customers)
      .values({ name: 'KH Limit', register_address: '10 Duong L' })
      .returning();

    // 3 machines -> 200 with 3 data rows
    await testDb.db.insert(equipment).values([
      { serial_no: 'L1', equipment_type: 'I60XL', customer_id: cust!.id, station_id: hn.id },
      { serial_no: 'L2', equipment_type: 'I60XL', customer_id: cust!.id, station_id: hn.id },
      { serial_no: 'L3', equipment_type: 'I60XL', customer_id: cust!.id, station_id: hn.id },
    ]);

    const okRes = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .buffer(true)
      .parse(binaryParser);
    expect(okRes.status).toBe(200);
    const okRows = await readSheet(okRes.body as Buffer, { trim: false });
    expect(okRows).toHaveLength(4); // header + 3 data rows

    // 4th machine -> 400 VALIDATION_FAILED
    await testDb.db.insert(equipment).values({
      serial_no: 'L4',
      equipment_type: 'I60XL',
      customer_id: cust!.id,
      station_id: hn.id,
    });

    const tooManyRes = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie);
    expect(tooManyRes.status).toBe(400);
    expect((tooManyRes.body as { code: string }).code).toBe('VALIDATION_FAILED');
  });
});
