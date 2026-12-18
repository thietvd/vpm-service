import { inflateRawSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { ImportResult } from '@vpm/shared';
import { asc } from 'drizzle-orm';
import { readSheet } from 'read-excel-file/node';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import { AppModule, configureApp } from '../../src/app.module.js';
import { XLSX_MIME_TYPE } from '../../src/common/excel/excel-export.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts, customers } from '../../src/modules/m2-customers/schema.js';
import { EQUIPMENT_EXPORT_MAX_ROWS } from '../../src/modules/m3-equipment/equipment-export.service.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';
import { createAndLoginUser, insertTestStation } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb } from '../helpers/test-db.js';

function readZipEntryText(zipBuf: Buffer, targetName: string): string {
  // Locate End of Central Directory (PK\x05\x06)
  let eocdOffset = -1;
  for (let pos = zipBuf.length - 22; pos >= Math.max(0, zipBuf.length - 65557); pos -= 1) {
    if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP EOCD not found');
  }
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  while (cursor < cdEnd) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid central directory signature');
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const name = zipBuf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (name === targetName) {
      const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const raw = zipBuf.subarray(dataStart, dataStart + compSize);
      const content = method === 0 ? raw : inflateRawSync(raw);
      return content.toString('utf8');
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`ZIP entry not found: ${targetName}`);
}

function getExcelColumnLetter(colIdxZeroBased: number): string {
  let n = colIdxZeroBased + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function assertCellHasTextAtFormat(xlsxBuf: Buffer, cellRef: string): void {
  const stylesXml = readZipEntryText(xlsxBuf, 'xl/styles.xml');
  const sheetXml = readZipEntryText(xlsxBuf, 'xl/worksheets/sheet1.xml');

  const textNumFmtIds = new Set<string>(['49']); // Built-in Excel '@' Text format
  for (const match of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) {
    const tag = match[0];
    const idMatch = /\bnumFmtId="(\d+)"/.exec(tag);
    const codeMatch = /\bformatCode="([^"]*)"/.exec(tag);
    if (idMatch?.[1] && codeMatch?.[1] === '@') {
      textNumFmtIds.add(idMatch[1]);
    }
  }

  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  expect(cellXfsMatch?.[1]).toBeDefined();
  const xfNumFmtIds: string[] = [];
  for (const xfMatch of cellXfsMatch![1]!.matchAll(/<xf\b[^>]*>/g)) {
    const numFmtId = /\bnumFmtId="(\d+)"/.exec(xfMatch[0])?.[1] ?? '0';
    xfNumFmtIds.push(numFmtId);
  }

  const cellTagMatch = new RegExp(`<c\\b[^>]*\\br="${cellRef}"[^>]*>`).exec(sheetXml);
  expect(cellTagMatch?.[0]).toBeDefined();
  const styleIdxStr = /\bs="(\d+)"/.exec(cellTagMatch![0])?.[1];
  expect(styleIdxStr).toBeDefined();
  const resolvedNumFmtId = xfNumFmtIds[Number(styleIdxStr)];
  expect(textNumFmtIds.has(resolvedNumFmtId ?? '')).toBe(true);
}

async function snapshotAllTables(testApp: TestApp) {
  const eqRows = await testApp.db.select().from(equipment).orderBy(asc(equipment.id));
  const brRows = await testApp.db.select().from(branches).orderBy(asc(branches.id));
  const modRows = await testApp.db
    .select()
    .from(equipmentModules)
    .orderBy(asc(equipmentModules.id));
  const ctRows = await testApp.db.select().from(contacts).orderBy(asc(contacts.id));
  const ecRows = await testApp.db
    .select()
    .from(equipmentContacts)
    .orderBy(asc(equipmentContacts.equipment_id), asc(equipmentContacts.contact_id));
  const auditRows = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
  return {
    equipment: eqRows,
    branches: brRows,
    equipmentModules: modRows,
    contacts: ctRows,
    equipmentContacts: ecRows,
    auditLog: auditRows,
  };
}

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

    // 1. Download all 3 templates -> exact hardcoded Vietnamese headers, 0 data rows (Item 16)
    const expectedNonSensitiveEquipmentHeaders = [
      'Số seri (S/N)',
      'Mã máy (Terminal No.)',
      'Loại thiết bị',
      'Model',
      'Hãng sản xuất',
      'Nhà phân phối',
      'Khách hàng',
      'Chi nhánh',
      'Địa chỉ chi nhánh',
      'Loại chi nhánh',
      'Trạm dịch vụ',
      'Trạng thái thiết bị',
      'Trạng thái dịch vụ',
      'Mức SLA',
      'Số hợp đồng',
      'Ngày lắp đặt',
      'Ngày dịch vụ',
      'Ngày di dời',
      'Ngày sản xuất',
      'Ngày xuất xưởng',
      'Ngày bắt đầu bảo hành',
      'Ngày kết thúc bảo hành',
      'Phiên bản phần mềm',
      'Phiên bản firmware',
      'Hệ điều hành',
      'Phiên bản hệ điều hành',
      'Ghi chú',
    ];
    const expectedAdminEquipmentTemplateHeaders = [
      ...expectedNonSensitiveEquipmentHeaders,
      'Mật khẩu BIOS',
      'Giá niêm yết',
      'Giá bán',
      'Giá quyết toán',
      'Giá vốn',
    ];
    const expectedModuleTemplateHeaders = [
      'Số seri thiết bị',
      'Mã linh kiện',
      'Số seri module',
      'Mô tả',
      'Hãng',
      'Loại module',
      'Số seri nhà máy',
      'Phiên bản phần cứng',
      'Phiên bản phần mềm',
      'Ngày sản xuất',
      'Ngày bắt đầu bảo hành',
      'Ngày kết thúc bảo hành',
    ];
    const expectedContactTemplateHeaders = [
      'Số seri thiết bị',
      'Họ tên',
      'Giới tính',
      'Chức danh',
      'Nhiệm vụ',
      'SĐT cơ quan',
      'SĐT di động',
      'SĐT nhà riêng',
      'Email',
    ];

    const expectedByKind = {
      equipment: expectedAdminEquipmentTemplateHeaders,
      modules: expectedModuleTemplateHeaders,
      contacts: expectedContactTemplateHeaders,
    } as const;

    for (const kind of ['equipment', 'modules', 'contacts'] as const) {
      const tplRes = await request(server)
        .get(`/api/v1/equipment/import/template?kind=${kind}`)
        .set('Cookie', admin.cookie)
        .buffer(true)
        .parse(binaryParser);
      expect(tplRes.status).toBe(200);
      expect(tplRes.headers['content-type']).toContain(XLSX_MIME_TYPE);
      const rows = await readSheet(tplRes.body as Buffer, { trim: false });
      expect(rows).toEqual([expectedByKind[kind]]);
    }

    // Equipment template for user with equipment.manage but NOT equipment.view_sensitive omits sensitive columns
    await request(server)
      .post('/api/v1/roles')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        code: 'TPL_NO_SENS',
        name_vi: 'Mẫu không nhạy cảm',
        name_en: 'Template No Sensitive',
        permissions: ['equipment.manage'],
      });
    const noSensMgr = await createAndLoginUser(testApp.db, server, {
      username: 'exp.nosens.tpl',
      full_name: 'No Sens Template',
      roleCodes: ['TPL_NO_SENS'],
      stationIds: [hn.id],
    });
    const noSensTplRes = await request(server)
      .get('/api/v1/equipment/import/template?kind=equipment')
      .set('Cookie', noSensMgr.cookie)
      .buffer(true)
      .parse(binaryParser);
    expect(noSensTplRes.status).toBe(200);
    expect(await readSheet(noSensTplRes.body as Buffer, { trim: false })).toEqual([
      expectedNonSensitiveEquipmentHeaders,
    ]);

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
        contract_no: '00789',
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
    const snAdminIdx = adminHeaders.indexOf('Số seri (S/N)');
    const contractIdx = adminHeaders.indexOf('Số hợp đồng');
    expect(typeof adminRows[1]?.[termIdx]).toBe('string');
    expect(adminRows[1]?.[termIdx]).toBe('00123');
    expect(typeof adminRows[1]?.[contractIdx]).toBe('string');
    expect(adminRows[1]?.[contractIdx]).toBe('00789');
    // Item 16: verify exported xlsx XML actually applies Excel '@' Text format to textOnly cells!
    assertCellHasTextAtFormat(adminBuf, `${getExcelColumnLetter(snAdminIdx)}2`);
    assertCellHasTextAtFormat(adminBuf, `${getExcelColumnLetter(termIdx)}2`);
    assertCellHasTextAtFormat(adminBuf, `${getExcelColumnLetter(contractIdx)}2`);
    // Secret password must never appear in exported file
    expect(JSON.stringify(adminRows)).not.toContain('TopSecretBiosPassword!');

    // Re-import exported file with dry_run=true -> valid_rows = 2, 0 errors, 0 writes across all tables + audit_log (Item 14)
    const beforeReimport = await snapshotAllTables(testApp);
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
    expect(await snapshotAllTables(testApp)).toEqual(beforeReimport);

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

    // 5. Bidirectional session client_type checks on template & export (việc 35)
    const adminApp = await createAndLoginUser(testApp.db, server, {
      username: 'exp.admin.app',
      full_name: 'Admin Export App',
      all_stations: true,
      roleCodes: ['ADMIN'],
      clientType: 'APP',
    });

    // 5a. WEB ADMIN sending opposite header (X-VPM-Client: app) STILL gets price/BIOS template cols and price export cols (no BIOS in export)
    const webTplWithAppHdr = await request(server)
      .get('/api/v1/equipment/import/template?kind=equipment')
      .set('Cookie', admin.cookie)
      .set('X-VPM-Client', 'app')
      .buffer(true)
      .parse(binaryParser);
    expect(webTplWithAppHdr.status).toBe(200);
    const webTplRows = await readSheet(webTplWithAppHdr.body as Buffer, { trim: false });
    expect(webTplRows).toEqual([expectedAdminEquipmentTemplateHeaders]);

    const webExpWithAppHdr = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .set('X-VPM-Client', 'app')
      .buffer(true)
      .parse(binaryParser);
    expect(webExpWithAppHdr.status).toBe(200);
    const webExpRows = await readSheet(webExpWithAppHdr.body as Buffer, { trim: false });
    const webExpHeaders = webExpRows[0] as string[];
    expect(webExpHeaders).toContain('Giá niêm yết');
    expect(webExpHeaders).toContain('Giá bán');
    expect(webExpHeaders).toContain('Giá quyết toán');
    expect(webExpHeaders).toContain('Giá vốn');
    expect(webExpHeaders).not.toContain('Mật khẩu BIOS');

    // 5b. APP ADMIN (both omitting header AND sending opposite X-VPM-Client: web) -> NO 4 price columns, NO bios_password in template or export
    for (const overrideHeader of [undefined, 'web']) {
      const tplReq = request(server)
        .get('/api/v1/equipment/import/template?kind=equipment')
        .set('Cookie', adminApp.cookie)
        .buffer(true)
        .parse(binaryParser);
      if (overrideHeader !== undefined) {
        tplReq.set('X-VPM-Client', overrideHeader);
      }
      const appTplRes = await tplReq;
      expect(appTplRes.status).toBe(200);
      const appTplRows = await readSheet(appTplRes.body as Buffer, { trim: false });
      expect(appTplRows).toEqual([expectedNonSensitiveEquipmentHeaders]);

      const expReq = request(server)
        .get('/api/v1/equipment/export')
        .set('Cookie', adminApp.cookie)
        .buffer(true)
        .parse(binaryParser);
      if (overrideHeader !== undefined) {
        expReq.set('X-VPM-Client', overrideHeader);
      }
      const appExpRes = await expReq;
      expect(appExpRes.status).toBe(200);
      const appRows = await readSheet(appExpRes.body as Buffer, { trim: false });
      const appHeaders = appRows[0] as string[];
      expect(appHeaders).not.toContain('Giá niêm yết');
      expect(appHeaders).not.toContain('Giá bán');
      expect(appHeaders).not.toContain('Giá quyết toán');
      expect(appHeaders).not.toContain('Giá vốn');
      expect(appHeaders).not.toContain('Mật khẩu BIOS');
    }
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

  it('enforces max 2 concurrent exports (429 RATE_LIMITED) independent from import slots', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'exp.conc.admin',
      full_name: 'Admin Export Conc',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH Conc', register_address: '10 Duong C' })
      .returning();
    await testApp.db.insert(equipment).values({
      serial_no: 'E-CONC-1',
      equipment_type: 'I60XL',
      customer_id: cust!.id,
      station_id: hn.id,
    });

    const eqService = testApp.app.get(EquipmentService);
    const origListForExport = eqService.listForExport.bind(eqService);

    let enteredCount = 0;
    let resolveBothEntered!: () => void;
    const bothEntered = new Promise<void>((resolve) => {
      resolveBothEntered = resolve;
    });
    let releaseGate1!: () => void;
    const gate1 = new Promise<void>((resolve) => {
      releaseGate1 = resolve;
    });
    let releaseGate2!: () => void;
    const gate2 = new Promise<void>((resolve) => {
      releaseGate2 = resolve;
    });

    const spy = vi.spyOn(eqService, 'listForExport').mockImplementation(async (...args) => {
      if (enteredCount < 2) {
        enteredCount += 1;
        const slot = enteredCount;
        if (enteredCount === 2) {
          resolveBothEntered();
        }
        await (slot === 1 ? gate1 : gate2);
      }
      return origListForExport(...args);
    });

    // Trigger supertest lazy thenables immediately so both exports are in-flight concurrently
    const p1 = request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .buffer(true)
      .parse(binaryParser)
      .then((r) => r);
    const p2 = request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .buffer(true)
      .parse(binaryParser)
      .then((r) => r);

    await bothEntered;

    // 3rd concurrent export -> 429 RATE_LIMITED
    const res3 = await request(server).get('/api/v1/equipment/export').set('Cookie', admin.cookie);
    expect(res3.status).toBe(429);
    expect((res3.body as { code: string }).code).toBe('RATE_LIMITED');

    // Import uses a separate concurrency counter and is NOT blocked by 2 in-flight exports
    const impBuf = await writeXlsxFile([
      [
        { value: 'serial_no', type: String },
        { value: 'customer_name', type: String },
        { value: 'station_name', type: String },
        { value: 'equipment_type', type: String },
      ],
      [
        { value: 'E-CONC-2', type: String, format: '@' },
        { value: 'KH Conc', type: String },
        { value: 'HN', type: String },
        { value: 'I60XL', type: String },
      ],
    ]).toBuffer();
    const impRes = await request(server)
      .post('/api/v1/equipment/import')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .field('mode', 'VALID_ONLY')
      .field('dry_run', 'true')
      .attach('file', impBuf, 'equipment.xlsx');
    expect(impRes.status).toBe(200);

    // Release one by one so single-connection PGlite never runs overlapping transactions
    releaseGate1();
    const firstDone = await Promise.race([
      p1.then((r) => ({ which: 1 as const, res: r })),
      p2.then((r) => ({ which: 2 as const, res: r })),
    ]);
    expect(firstDone.res.status).toBe(200);
    releaseGate2();
    const secondRes = await (firstDone.which === 1 ? p2 : p1);
    expect(secondRes.status).toBe(200);
    spy.mockRestore();

    // After slots are freed, subsequent export succeeds with 200
    const resAfter = await request(server)
      .get('/api/v1/equipment/export')
      .set('Cookie', admin.cookie)
      .buffer(true)
      .parse(binaryParser);
    expect(resAfter.status).toBe(200);
  });
});
