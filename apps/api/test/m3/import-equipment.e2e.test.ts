import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ImportResult } from '@vpm/shared';
import { asc, eq, gt, type Logger, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { ApiError } from '../../src/common/errors.js';
import { CatalogService } from '../../src/modules/m1-platform/core/catalog.service.js';
import { auditLog, catalogs, roles } from '../../src/modules/m1-platform/schema.js';
import { BranchesService } from '../../src/modules/m2-customers/branches.service.js';
import { branches, contacts, customers } from '../../src/modules/m2-customers/schema.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

async function buildXlsx(headers: string[], dataRows: Row[]): Promise<Buffer> {
  const headerRow: Row = headers.map((h) => ({ value: h, type: String }));
  return writeXlsxFile([headerRow, ...dataRows]).toBuffer();
}

function textCell(
  v: string | null,
): { value: string; type: StringConstructor; format: '@' } | null {
  return v === null ? null : { value: v, type: String, format: '@' };
}

function strCell(v: string | null): { value: string; type: StringConstructor } | null {
  return v === null ? null : { value: v, type: String };
}

async function getMaxAuditId(testApp: TestApp): Promise<number> {
  const [row] = await testApp.db
    .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
    .from(auditLog);
  return row?.maxId ?? 0;
}

async function getAuditAfter(testApp: TestApp, afterId: number) {
  return testApp.db
    .select({
      entity: auditLog.entity,
      entity_id: auditLog.entity_id,
      field: auditLog.field,
      old_value: auditLog.old_value,
      new_value: auditLog.new_value,
    })
    .from(auditLog)
    .where(gt(auditLog.id, afterId))
    .orderBy(asc(auditLog.id));
}

async function countRows(testApp: TestApp) {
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

type RowSnapshot = Awaited<ReturnType<typeof countRows>>;

function expectSameSnapshot(label: string, actual: RowSnapshot, expected: RowSnapshot): void {
  // Hai lần SELECT trả cùng tập cột, dùng null cho SQL NULL và giữ thứ tự hàng.
  const same = isDeepStrictEqual(actual, expected);
  expect(same, label).toBe(true);
}

async function captureTxSql(testApp: TestApp, fn: () => Promise<void>): Promise<string[]> {
  const queries: string[] = [];
  const origTransaction = testApp.db.transaction.bind(testApp.db);
  testApp.db.transaction = (cb, cfg) =>
    origTransaction(async (tx) => {
      // Both PGlite and node-postgres call logQuery in execute/all, after preparation.
      const session = tx._.session as unknown as { logger: Logger };
      const origLogger = session.logger;
      session.logger = {
        logQuery(query, params) {
          queries.push(query);
          origLogger.logQuery(query, params);
        },
      };
      try {
        return await cb(tx);
      } finally {
        session.logger = origLogger;
      }
    }, cfg);
  try {
    await fn();
  } finally {
    testApp.db.transaction = origTransaction;
  }
  return queries;
}

interface BaseFixtures {
  testApp: TestApp;
  admin: LoggedInTestUser;
  coord: LoggedInTestUser;
  hnId: number;
  hcmId: number;
  custAId: number;
  custBId: number;
}

async function setupBase(): Promise<BaseFixtures> {
  const testApp = await createTestApp();
  const server = testApp.app.getHttpServer();

  const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
  const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });

  const admin = await createAndLoginUser(testApp.db, server, {
    username: 'imp.eq.admin',
    full_name: 'Admin Import Eq',
    all_stations: true,
    roleCodes: ['ADMIN'],
  });
  const coord = await createAndLoginUser(testApp.db, server, {
    username: 'imp.eq.coord',
    full_name: 'Coord Import Eq',
    roleCodes: ['COORD'],
    stationIds: [hn.id],
  });

  const [custA] = await testApp.db
    .insert(customers)
    .values({ name: 'KH A', register_address: '10 Duong A' })
    .returning();
  const [custB] = await testApp.db
    .insert(customers)
    .values({ name: 'KH B', register_address: '20 Duong B' })
    .returning();

  return {
    testApp,
    admin,
    coord,
    hnId: hn.id,
    hcmId: hcm.id,
    custAId: custA!.id,
    custBId: custB!.id,
  };
}

async function postEquipmentImport(
  testApp: TestApp,
  user: LoggedInTestUser,
  fileBuf: Buffer,
  opts: {
    filename?: string;
    mode?: string;
    dry_run?: string;
    create_missing_branches?: string;
    clientHeader?: string;
  } = {},
) {
  const req = request(testApp.app.getHttpServer())
    .post('/api/v1/equipment/import')
    .set('Cookie', user.cookie)
    .set('X-CSRF-Token', user.csrfToken);

  if (opts.clientHeader) {
    req.set('X-VPM-Client', opts.clientHeader);
  }
  if (opts.mode !== undefined) {
    req.field('mode', opts.mode);
  }
  if (opts.dry_run !== undefined) {
    req.field('dry_run', opts.dry_run);
  }
  if (opts.create_missing_branches !== undefined) {
    req.field('create_missing_branches', opts.create_missing_branches);
  }

  return awaitSensitiveRequest(
    'POST equipment import',
    req.attach('file', fileBuf, opts.filename ?? 'equipment.xlsx'),
  );
}

describe('M3 Equipment Import (e2e)', { timeout: 30_000 }, () => {
  let activeApp: TestApp | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('rejects renamed CSV, >20000 rows, invalid mode (400 VALIDATION_FAILED), and 11 MB file (413 PAYLOAD_TOO_LARGE)', async () => {
    const f = await setupBase();
    activeApp = f.testApp;
    const before = await countRows(f.testApp);

    // 1. CSV renamed to .xlsx -> 400
    const csvRes = await postEquipmentImport(
      f.testApp,
      f.admin,
      Buffer.from('serial_no,customer_name,station_name\nM1,KH A,HN\n'),
      { filename: 'fake.xlsx', mode: 'VALID_ONLY', dry_run: 'false' },
    );
    expect(csvRes.status).toBe(400);
    expectSafe(
      Object.is((csvRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'csvRes.body.code must match the expected value (value withheld)',
    );

    // 2. mode=OTHER -> 400
    const validBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type'],
      [[textCell('M1'), strCell('KH A'), strCell('HN'), strCell('I60XL')]],
    );
    const badModeRes = await postEquipmentImport(f.testApp, f.admin, validBuf, {
      mode: 'OTHER',
      dry_run: 'false',
    });
    expect(badModeRes.status).toBe(400);
    expectSafe(
      Object.is((badModeRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'badModeRes.body.code must match the expected value (value withheld)',
    );

    // 3. 20,001 rows under 10 MB -> 400 VALIDATION_FAILED
    const manyRows: Row[] = Array.from({ length: 20_001 }, (_, idx) => [
      { value: `S${idx}`, type: String },
      { value: 'KH A', type: String },
      { value: 'HN', type: String },
    ]);
    const bigRowsBuf = await buildXlsx(['serial_no', 'customer_name', 'station_name'], manyRows);
    expect(bigRowsBuf.length).toBeLessThan(10 * 1024 * 1024);
    const tooManyRowsRes = await postEquipmentImport(f.testApp, f.admin, bigRowsBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(tooManyRowsRes.status).toBe(400);
    expectSafe(
      Object.is((tooManyRowsRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'tooManyRowsRes.body.code must match the expected value (value withheld)',
    );

    // 4. 11 MB file -> 413 PAYLOAD_TOO_LARGE
    const elevenMb = Buffer.alloc(11 * 1024 * 1024, 0x41);
    elevenMb[0] = 0x50;
    elevenMb[1] = 0x4b;
    elevenMb[2] = 0x03;
    elevenMb[3] = 0x04;
    const largeRes = await postEquipmentImport(f.testApp, f.admin, elevenMb, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(largeRes.status).toBe(413);
    expectSafe(
      Object.is((largeRes.body as { code: string }).code, 'PAYLOAD_TOO_LARGE'),
      'largeRes.body.code must match the expected value (value withheld)',
    );

    // 5. ZIP bomb declaring >50MB entry -> 400 VALIDATION_FAILED before read-excel-file (Sol 1)
    const nameBuf = Buffer.from('xl/sheet1.xml', 'utf8');
    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt32LE(60 * 1024 * 1024, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);
    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt32LE(60 * 1024 * 1024, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    nameBuf.copy(cdh, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdh.length, 12);
    eocd.writeUInt32LE(lfh.length, 16);
    const zipBombBuf = Buffer.concat([lfh, cdh, eocd]);
    const zipBombRes = await postEquipmentImport(f.testApp, f.admin, zipBombBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(zipBombRes.status).toBe(400);
    expectSafe(
      Object.is((zipBombRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'zipBombRes.body.code must match the expected value (value withheld)',
    );

    // 6. Isolated multipart limits (Item 5 & Sol 5): each request exceeds ONLY one Multer limit and asserts
    //    exact Multer error message (NO Zod details), so removing ANY limit turns the test RED!
    // 6a. fields > 5 (6 valid small fields, 0 files -> parts=6 <= 6, ONLY fields exceeds 5)
    const tooManyFieldsRes = await request(f.testApp.app.getHttpServer())
      .post('/api/v1/equipment/import')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .field('mode', 'VALID_ONLY')
      .field('dry_run', 'false')
      .field('create_missing_branches', 'false')
      .field('f4', 'a')
      .field('f5', 'b')
      .field('f6', 'c');
    expect(tooManyFieldsRes.status).toBe(400);
    expectSafeEqual(
      tooManyFieldsRes.body,
      {
        code: 'VALIDATION_FAILED',
        message: 'Too many fields',
      },
      'tooManyFieldsRes body must equal the expected value (body withheld)',
    );

    // 6b. parts > 6 (1 valid file + 2 valid fields + 4 non-form-data parts = 7 parts; files=1 <= 1, fields=2 <= 5, ONLY parts exceeds 6!)
    // If parts: 6 is removed, busboy skips non-form-data parts and this request returns 200 -> test goes RED!
    const boundary = '----vpmPartsLimitBoundary';
    const rawPartsBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="mode"\r\n\r\nVALID_ONLY\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="dry_run"\r\n\r\ntrue\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="equipment.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
      ),
      validBuf,
      Buffer.from(
        `\r\n` +
          `--${boundary}\r\nContent-Type: text/plain\r\n\r\np4\r\n` +
          `--${boundary}\r\nContent-Type: text/plain\r\n\r\np5\r\n` +
          `--${boundary}\r\nContent-Type: text/plain\r\n\r\np6\r\n` +
          `--${boundary}\r\nContent-Type: text/plain\r\n\r\np7\r\n` +
          `--${boundary}--\r\n`,
      ),
    ]);
    const tooManyPartsRes = await request(f.testApp.app.getHttpServer())
      .post('/api/v1/equipment/import')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
      .send(rawPartsBody);
    expect(tooManyPartsRes.status).toBe(400);
    expectSafeEqual(
      tooManyPartsRes.body,
      {
        code: 'VALIDATION_FAILED',
        message: 'Too many parts',
      },
      'tooManyPartsRes body must equal the expected value (body withheld)',
    );

    // 6c. fieldSize > 1024 on valid 'mode' field (all other parts valid -> hits Multer fieldSize limit, NOT Zod!)
    const bigFieldRes = await request(f.testApp.app.getHttpServer())
      .post('/api/v1/equipment/import')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .field('mode', `VALID_ONLY${' '.repeat(1020)}`)
      .field('dry_run', 'false')
      .attach('file', validBuf, 'equipment.xlsx');
    expect(bigFieldRes.status).toBe(400);
    expectSafeEqual(
      bigFieldRes.body,
      {
        code: 'VALIDATION_FAILED',
        message: 'Field value too long - mode',
      },
      'bigFieldRes body must equal the expected value (body withheld)',
    );

    // 6d. files > 1 (2 valid files on 'file', only 2 fields -> parts=4 <= 6, ONLY files exceeds 1)
    const twoFilesRes = await request(f.testApp.app.getHttpServer())
      .post('/api/v1/equipment/import')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .field('mode', 'VALID_ONLY')
      .field('dry_run', 'false')
      .attach('file', validBuf, 'a.xlsx')
      .attach('file', validBuf, 'b.xlsx');
    expect(twoFilesRes.status).toBe(400);
    expectSafeEqual(
      twoFilesRes.body,
      {
        code: 'VALIDATION_FAILED',
        message: 'Too many files',
      },
      'twoFilesRes body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Tệp không hợp lệ', await countRows(f.testApp), before);

    // 7. Sensitive column check runs BEFORE 20,000-row limit (Astra 3): 20,001 rows + sales_price without view_sensitive -> 403 (NOT 400)
    await request(f.testApp.app.getHttpServer())
      .post('/api/v1/roles')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .send({
        code: 'NO_SENS_IMP',
        name_vi: 'Không nhạy cảm',
        name_en: 'No Sensitive Importer',
        permissions: ['equipment.manage'],
      });
    const noSensUser = await createAndLoginUser(f.testApp.db, f.testApp.app.getHttpServer(), {
      username: 'imp.nosens.20k',
      full_name: 'No Sens 20k',
      roleCodes: ['NO_SENS_IMP'],
      stationIds: [f.hnId],
    });
    const manyPriceRows: Row[] = Array.from({ length: 20_001 }, (_, idx) => [
      { value: `P${idx}`, type: String },
      { value: 'KH A', type: String },
      { value: 'HN', type: String },
      null,
    ]);
    const bigPriceBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'sales_price'],
      manyPriceRows,
    );
    const beforeSensLimit = await countRows(f.testApp);
    const sensBeforeLimitRes = await postEquipmentImport(f.testApp, noSensUser, bigPriceBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
    });
    expect(sensBeforeLimitRes.status).toBe(403);
    expectSafe(
      Object.is((sensBeforeLimitRes.body as { code: string }).code, 'FORBIDDEN'),
      'sensBeforeLimitRes.body.code must match the expected value (value withheld)',
    );

    expectSameSnapshot('Thiếu quyền nhập giá', await countRows(f.testApp), beforeSensLimit);

    // 8. Catalog label_en length > 40 (150 chars) resolves to canonical code BEFORE length check (Astra 6)
    const longLabel = 'Long Equipment Model Label '.repeat(6).trim().slice(0, 150);
    expect(longLabel.length).toBe(150);
    await f.testApp.db.insert(catalogs).values({
      group: 'EQUIPMENT_TYPE',
      code: 'LONG_LBL_1',
      label_vi: 'Nhãn dài',
      label_en: longLabel,
      sort: 99,
      active: true,
    });
    const longLabelBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type'],
      [[textCell('M-LONG-LBL'), strCell('KH A'), strCell('HN'), strCell(longLabel)]],
    );
    const auditBeforeLongLbl = await getMaxAuditId(f.testApp);
    const longLabelRes = await postEquipmentImport(f.testApp, f.admin, longLabelBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(longLabelRes.status).toBe(200);
    expectSafeMatch(
      longLabelRes.body,
      { created: 1, errors: [] },
      'longLabelRes body must match the expected value (body withheld)',
    );
    const [longEq] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-LONG-LBL'));
    expectSafe(
      Object.is(longEq?.equipment_type, 'LONG_LBL_1'),
      'longEq.equipment_type must match the expected value (value withheld)',
    );
    // Item 3: full 5-field audit_log assertion for M-LONG-LBL
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeLongLbl),
      [
        {
          entity: 'equipment',
          entity_id: String(longEq!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-LONG-LBL',
        },
        {
          entity: 'equipment',
          entity_id: String(longEq!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'LONG_LBL_1',
        },
        {
          entity: 'equipment',
          entity_id: String(longEq!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(longEq!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'M-LONG-LBL import must emit expected equipment audit rows',
    );
  });

  it('enforces equipment.manage, customer.manage for create_missing_branches, and sensitive field permissions (incl. APP source)', async () => {
    const f = await setupBase();
    activeApp = f.testApp;
    const server = f.testApp.app.getHttpServer();

    const [cnCu] = await f.testApp.db
      .insert(branches)
      .values({
        customer_id: f.custAId,
        name: 'CN Cũ',
        type: 'ONSITE',
      })
      .returning();

    // COORD -> 403 FORBIDDEN
    const fileOldBranch = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [[textCell('M-PERM-1'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN Cũ')]],
    );
    const coordRes = await postEquipmentImport(f.testApp, f.coord, fileOldBranch, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(coordRes.status).toBe(403);
    expectSafe(
      Object.is((coordRes.body as { code: string }).code, 'FORBIDDEN'),
      'coordRes.body.code must match the expected value (value withheld)',
    );

    // Create custom role with ONLY equipment.manage
    const createRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .send({
        code: 'EQ_IMPORTER',
        name_vi: 'Nhập thiết bị',
        name_en: 'Equipment Importer',
        permissions: ['equipment.manage'],
      });
    expect(createRoleRes.status).toBe(201);
    const customRoleId = (createRoleRes.body as { id: number }).id;

    const importer = await createAndLoginUser(f.testApp.db, server, {
      username: 'imp.custom.hn',
      full_name: 'Importer HN',
      roleCodes: ['EQ_IMPORTER'],
      stationIds: [f.hnId],
    });

    // Omit create_missing_branches -> succeeds
    const auditBeforeOmit = await getMaxAuditId(f.testApp);
    const omitRes = await postEquipmentImport(f.testApp, importer, fileOldBranch, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(omitRes.status).toBe(200);
    expect((omitRes.body as ImportResult).created).toBe(1);
    const [mPerm1] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-PERM-1'));
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeOmit),
      [
        {
          entity: 'equipment',
          entity_id: String(mPerm1!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-PERM-1',
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm1!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm1!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(cnCu!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm1!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'M-PERM-1 import must emit expected equipment audit rows',
    );

    // Send create_missing_branches=false -> succeeds
    const falseRes = await postEquipmentImport(f.testApp, importer, fileOldBranch, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'false',
    });
    expect(falseRes.status).toBe(200);
    expect((falseRes.body as ImportResult).valid_rows).toBe(1);

    // Send create_missing_branches=true without customer.manage -> 403 on BOTH dry_run and real (even though CN Cũ exists!)
    for (const dryRun of ['true', 'false']) {
      const forbiddenCreateBranch = await postEquipmentImport(f.testApp, importer, fileOldBranch, {
        mode: 'VALID_ONLY',
        dry_run: dryRun,
        create_missing_branches: 'true',
      });
      expect(forbiddenCreateBranch.status).toBe(403);
      expectSafe(
        Object.is((forbiddenCreateBranch.body as { code: string }).code, 'FORBIDDEN'),
        'forbiddenCreateBranch.body.code must match the expected value (value withheld)',
      );
    }

    // Sensitive column (even empty cell!) without equipment.view_sensitive -> 403 on BOTH dry_run and real
    const fileWithBlankPrice = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'sales_price'],
      [[textCell('M-PRICE-1'), strCell('KH A'), strCell('HN'), strCell('I60XL'), null]],
    );
    const fileWithBlankBios = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'bios_password'],
      [[textCell('M-BIOS-1'), strCell('KH A'), strCell('HN'), strCell('I60XL'), null]],
    );
    for (const buf of [fileWithBlankPrice, fileWithBlankBios]) {
      for (const dryRun of ['true', 'false']) {
        const res = await postEquipmentImport(f.testApp, importer, buf, {
          mode: 'VALID_ONLY',
          dry_run: dryRun,
        });
        expect(res.status).toBe(403);
        expectSafe(
          Object.is((res.body as { code: string }).code, 'FORBIDDEN'),
          'res.body.code must match the expected value (value withheld)',
        );
      }
    }

    // Grant customer.manage to EQ_IMPORTER -> now dry_run and real import with CN Mới both succeed!
    const updateRoleRes = await request(server)
      .put(`/api/v1/roles/${customRoleId}`)
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .send({
        name_vi: 'Nhập thiết bị',
        name_en: 'Equipment Importer',
        permissions: ['equipment.manage', 'customer.manage'],
        base_version: await versionOf(f.testApp.db, 'role', customRoleId),
      });
    expect(updateRoleRes.status).toBe(200);

    const fileNewBranch = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [[textCell('M-PERM-2'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN Mới')]],
    );

    const beforeDry = await countRows(f.testApp);
    const dryNewRes = await postEquipmentImport(f.testApp, importer, fileNewBranch, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(dryNewRes.status).toBe(200);
    expectSafeEqual(
      dryNewRes.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN Mới' }],
        errors: [],
        warnings: [],
      },
      'dryNewRes body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử tạo chi nhánh', await countRows(f.testApp), beforeDry);

    const auditBeforeNewBr = await getMaxAuditId(f.testApp);
    const realNewRes = await postEquipmentImport(f.testApp, importer, fileNewBranch, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(realNewRes.status).toBe(200);
    expectSafeEqual(
      realNewRes.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN Mới' }],
        errors: [],
        warnings: [],
      },
      'realNewRes body must equal the expected value (body withheld)',
    );
    const [cnMoi] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN Mới'));
    const [mPerm2] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-PERM-2'));
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeNewBr),
      [
        {
          entity: 'branch',
          entity_id: String(cnMoi!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(cnMoi!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN Mới',
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm2!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-PERM-2',
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm2!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm2!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm2!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(cnMoi!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mPerm2!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'new-branch import must audit CN Moi and M-PERM-2 rows',
    );
    // Ensure role table still intact
    expect((await f.testApp.db.select().from(roles)).length).toBeGreaterThan(0);
  });

  it('handles nullable fields, blank branch_name on create/update, update preservation, single-pass normalize, and bios/price limits', async () => {
    const f = await setupBase();
    activeApp = f.testApp;
    const server = f.testApp.app.getHttpServer();

    const [oldBranch] = await f.testApp.db
      .insert(branches)
      .values({ customer_id: f.custAId, name: 'CN Cũ', type: 'ONSITE' })
      .returning();

    // 1. New M1: empty status & SLA, branch_name = "  '' ", branch_type = 'XYZ' -> NULLs, no branch created (dry_run + real)
    const createNullsBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'equipment_status',
        'sla_level_name',
        'branch_name',
        'branch_type',
      ],
      [
        [
          textCell('M1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          null,
          null,
          strCell("  '' "),
          strCell('XYZ'),
        ],
      ],
    );
    const beforeCreateDry = await countRows(f.testApp);
    const res1Dry = await postEquipmentImport(f.testApp, f.admin, createNullsBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(res1Dry.status).toBe(200);
    expectSafeEqual(
      res1Dry.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res1Dry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử tạo thiết bị', await countRows(f.testApp), beforeCreateDry);

    const auditBeforeCreate = await getMaxAuditId(f.testApp);
    const res1 = await postEquipmentImport(f.testApp, f.admin, createNullsBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(res1.status).toBe(200);
    expectSafeEqual(
      res1.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res1 body must equal the expected value (body withheld)',
    );

    const [m1] = await f.testApp.db.select().from(equipment).where(eq(equipment.serial_no, 'M1'));
    expect(m1?.equipment_status).toBeNull();
    expectSafe(
      Object.is(m1?.branch_id, null),
      'm1.branch_id must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(m1?.sla_level_id, null),
      'm1.sla_level_id must match the expected value (value withheld)',
    );
    // Item 12: exact full audit_log array for M1 creation
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeCreate),
      [
        {
          entity: 'equipment',
          entity_id: String(m1!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M1',
        },
        {
          entity: 'equipment',
          entity_id: String(m1!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(m1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(m1!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'M1 creation must audit expected equipment rows',
    );

    // Attach CN Cũ + model 'A' + status IN_USE to M1 via DB update, then test blank branch_name & update preservation (dry_run + real)
    await f.testApp.db
      .update(equipment)
      .set({ branch_id: oldBranch!.id, model: 'A', equipment_status: 'IN_USE' })
      .where(eq(equipment.id, m1!.id));

    const updateBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'branch_name', 'model', 'equipment_status'],
      [[textCell('M1'), strCell('KH A'), strCell('HN'), strCell('   '), null, strCell('3')]],
    );
    const beforeUpdateDry = await countRows(f.testApp);
    const res2Dry = await postEquipmentImport(f.testApp, f.admin, updateBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(res2Dry.status).toBe(200);
    expectSafeEqual(
      res2Dry.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res2Dry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử cập nhật', await countRows(f.testApp), beforeUpdateDry);

    const auditBeforeUpdate = await getMaxAuditId(f.testApp);
    const res2 = await postEquipmentImport(f.testApp, f.admin, updateBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(res2.status).toBe(200);
    expectSafeEqual(
      res2.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 1,
        created: 0,
        updated: 1,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res2 body must equal the expected value (body withheld)',
    );

    const [m1After] = await f.testApp.db.select().from(equipment).where(eq(equipment.id, m1!.id));
    expect(m1After?.branch_id).toBe(oldBranch!.id);
    expectSafe(
      Object.is(m1After?.model, 'A'),
      'm1After.model must match the expected value (value withheld)',
    );
    expect(m1After?.equipment_status).toBe('SUSPENDED_SERVICE');
    // Trap 1: exact full audit_log diff array (NO branch_id change!)
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeUpdate),
      [
        {
          entity: 'equipment',
          entity_id: String(m1!.id),
          field: 'equipment_status',
          old_value: 'IN_USE',
          new_value: 'SUSPENDED_SERVICE',
        },
      ],
      'M1 update with blank branch_name must audit only equipment_status',
    );

    // 2. Item 10 (Astra 4): "' 'SN01" still starts with "'" after normalizeText -> VALIDATION_FAILED (no lookup/write);
    //    "''00123" normalizes to "00123" and succeeds; verbatim bios_password & Task 7 limits (price >= 0, BIOS <= 256)
    const secretBios = " 'SecBios#123 ";
    const tooLongBios = 'X'.repeat(257);
    const sensitiveBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'bios_password',
        'sales_price',
      ],
      [
        [
          textCell("''00123"),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell(secretBios),
          strCell('1500.5'),
        ],
        [
          textCell('SN-BAD-LIMIT'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell(tooLongBios),
          strCell('-5'),
        ],
        [textCell("' 'SN01"), strCell('KH A'), strCell('HN'), strCell('I60XL'), null, null],
      ],
    );
    const auditBeforeSens = await getMaxAuditId(f.testApp);
    const sensRes = await awaitSensitiveRequest(
      'POST equipment import sensitive values',
      postEquipmentImport(f.testApp, f.admin, sensitiveBuf, {
        mode: 'VALID_ONLY',
        dry_run: 'false',
      }),
    );
    expect(sensRes.status).toBe(200);
    const sensBody = sensRes.body as ImportResult;
    expect(sensBody.total_rows).toBe(3);
    expect(sensBody.valid_rows).toBe(1);
    expect(sensBody.imported_rows).toBe(1);
    expect(sensBody.created).toBe(1);
    const expectedSensErrors = [
      { row: 3, column: 'bios_password', code: 'VALIDATION_FAILED' },
      { row: 3, column: 'sales_price', code: 'VALIDATION_FAILED' },
      { row: 4, column: 'serial_no', code: 'VALIDATION_FAILED' },
    ];
    expect(
      Array.isArray(sensBody.errors) &&
        sensBody.errors.length === expectedSensErrors.length &&
        expectedSensErrors.every(
          (exp, idx) =>
            sensBody.errors[idx]?.row === exp.row &&
            sensBody.errors[idx]?.column === exp.column &&
            sensBody.errors[idx]?.code === exp.code,
        ),
    ).toBe(true);
    // Ensure secret BIOS values NEVER appear in response or audit_log
    const sensBodyJson = JSON.stringify(sensBody);
    expect(sensBodyJson.includes(secretBios)).toBe(false);
    expect(sensBodyJson.includes(tooLongBios)).toBe(false);

    const [sn00123] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, '00123'));
    expect(sn00123 !== undefined).toBe(true);
    expect(sn00123?.sales_price === 1500.5).toBe(true);
    const sn01Rows = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, "'SN01"));
    expect(sn01Rows.length).toBe(0);

    // Item 12: compare full audit_log array for import BEFORE reading BIOS, then verify BIOS_PASSWORD_VIEWED separately
    const importAuditRows = await getAuditAfter(f.testApp, auditBeforeSens);
    expect(JSON.stringify(importAuditRows).includes(secretBios)).toBe(false);
    const expectedImportAuditRows = [
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'serial_no',
        old_value: null,
        new_value: '00123',
      },
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'equipment_type',
        old_value: null,
        new_value: 'I60XL',
      },
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'customer_id',
        old_value: null,
        new_value: String(f.custAId),
      },
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'station_id',
        old_value: null,
        new_value: String(f.hnId),
      },
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'bios_password_enc',
        old_value: null,
        new_value: '***',
      },
      {
        entity: 'equipment',
        entity_id: String(sn00123!.id),
        field: 'sales_price',
        old_value: null,
        new_value: '1500.5',
      },
    ];
    expect(
      importAuditRows.length === expectedImportAuditRows.length &&
        importAuditRows.every((row, idx) => {
          const exp = expectedImportAuditRows[idx]!;
          return (
            row.entity === exp.entity &&
            row.entity_id === exp.entity_id &&
            row.field === exp.field &&
            row.old_value === exp.old_value &&
            row.new_value === exp.new_value
          );
        }),
    ).toBe(true);

    const auditBeforeBiosGet = await getMaxAuditId(f.testApp);
    const biosGetRes = await awaitSensitiveRequest(
      'GET equipment bios-password after import',
      request(server)
        .get(`/api/v1/equipment/${sn00123!.id}/bios-password`)
        .set('Cookie', f.admin.cookie),
    );
    expect(biosGetRes.status).toBe(200);
    expect((biosGetRes.body as { bios_password?: unknown }).bios_password === secretBios).toBe(
      true,
    );
    const biosGetAudits = await getAuditAfter(f.testApp, auditBeforeBiosGet);
    expect(
      biosGetAudits.length === 1 &&
        biosGetAudits[0]?.entity === 'equipment' &&
        biosGetAudits[0]?.entity_id === String(sn00123!.id) &&
        biosGetAudits[0]?.field === 'BIOS_PASSWORD_VIEWED' &&
        biosGetAudits[0]?.old_value === null &&
        biosGetAudits[0]?.new_value === null,
    ).toBe(true);

    // 3. Item 15: when BOTH '123' and '00123' exist in DB, numeric 123 fails CELL_MUST_BE_TEXT (touches neither); text '00123' updates ONLY '00123'
    const [sn123] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: '123',
        equipment_type: 'I60XL',
        model: 'Orig-123',
        customer_id: f.custAId,
        station_id: f.hnId,
      })
      .returning();
    const beforeNumSn = await countRows(f.testApp);
    const numSnBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'model'],
      [
        [
          { value: 123, type: Number },
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('ShouldNotWrite'),
        ],
      ],
    );
    const numSnRes = await postEquipmentImport(f.testApp, f.admin, numSnBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(numSnRes.status).toBe(200);
    expectSafeEqual(
      (numSnRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 2, column: 'serial_no', code: 'CELL_MUST_BE_TEXT' })],
      'numSnRes body must equal the expected value (body withheld)',
    );
    expect(isDeepStrictEqual(await countRows(f.testApp), beforeNumSn)).toBe(true);

    const auditBeforeText00123 = await getMaxAuditId(f.testApp);
    const text00123Buf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'model'],
      [[textCell('00123'), strCell('KH A'), strCell('HN'), strCell('Updated-00123')]],
    );
    const text00123Res = await postEquipmentImport(f.testApp, f.admin, text00123Buf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(text00123Res.status).toBe(200);
    expectSafeMatch(
      text00123Res.body,
      { updated: 1, created: 0, errors: [] },
      'text00123Res body must match the expected value (body withheld)',
    );
    const [sn123After] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, sn123!.id));
    const [sn00123After] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, sn00123!.id));
    expectSafe(
      Object.is(sn123After?.model, 'Orig-123'),
      'sn123After.model must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(sn00123After?.model, 'Updated-00123'),
      'sn00123After.model must match the expected value (value withheld)',
    );
    const text00123Audits = await getAuditAfter(f.testApp, auditBeforeText00123);
    const text00123Audit = text00123Audits[0];
    expect(
      text00123Audits.length === 1 &&
        text00123Audit !== undefined &&
        Object.keys(text00123Audit).sort().join(',') ===
          'entity,entity_id,field,new_value,old_value' &&
        text00123Audit.entity === 'equipment' &&
        text00123Audit.entity_id === String(sn00123!.id) &&
        text00123Audit.field === 'model' &&
        text00123Audit.old_value === null &&
        text00123Audit.new_value === 'Updated-00123',
    ).toBe(true);
  });

  it('validates missing equipment_type on create, >200 char branch_name, duplicate S/N in file, missing customer, scope, SLA, and Task 7 cross-entity rules', async () => {
    const f = await setupBase();
    activeApp = f.testApp;
    const server = f.testApp.app.getHttpServer();

    // 1. Create M1 missing equipment_type + M2 with 201-char branch_name
    const before1 = await countRows(f.testApp);
    const badCreateBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [
        [textCell('M1'), strCell('KH A'), strCell('HN'), null, null],
        [
          textCell('M2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('B'.repeat(201)),
        ],
      ],
    );
    const res1 = await postEquipmentImport(f.testApp, f.admin, badCreateBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(res1.status).toBe(200);
    expectSafeMatch(
      res1.body,
      {
        total_rows: 2,
        valid_rows: 0,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
      },
      'res1 body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      (res1.body as ImportResult).errors,
      [
        expect.objectContaining({ row: 2, column: 'equipment_type', code: 'VALIDATION_FAILED' }),
        expect.objectContaining({ row: 3, column: 'branch_name', code: 'VALIDATION_FAILED' }),
      ],
      'res1 body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Dữ liệu tạo không hợp lệ', await countRows(f.testApp), before1);

    // 2. Duplicate S/N in file (rows 2 & 3) + unknown customer (row 4)
    const dupBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type'],
      [
        [textCell('M1'), strCell('KH A'), strCell('HN'), strCell('I60XL')],
        [textCell(" 'M1 "), strCell('KH A'), strCell('HN'), strCell('I60XL')],
        [textCell('M3'), strCell('KH X'), strCell('HN'), strCell('I60XL')],
      ],
    );
    const res2 = await postEquipmentImport(f.testApp, f.admin, dupBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(res2.status).toBe(200);
    expectSafeEqual(
      (res2.body as ImportResult).errors,
      [
        expect.objectContaining({ row: 2, column: 'serial_no', code: 'DUPLICATE_IN_FILE' }),
        expect.objectContaining({ row: 3, column: 'serial_no', code: 'DUPLICATE_IN_FILE' }),
        expect.objectContaining({ row: 4, column: 'customer_name', code: 'REF_NOT_FOUND' }),
      ],
      'res2 body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Trùng số sê-ri', await countRows(f.testApp), before1);

    // 3. Scope (HN manager importing HCM machine / moving HN machine to HCM) + inactive SLA S1 + EQUIPMENT_HAS_CONTACTS + BRANCH_NOT_OF_CUSTOMER
    const [inactiveSla] = await f.testApp.db
      .insert(slaLevels)
      .values({ name: 'S1', active: false })
      .returning();

    const [brA] = await f.testApp.db
      .insert(branches)
      .values({ customer_id: f.custAId, name: 'BrA', type: 'ONSITE' })
      .returning();

    const [eqHcm] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: 'EQ-HCM',
        equipment_type: 'I60XL',
        customer_id: f.custAId,
        station_id: f.hcmId,
        branch_id: brA!.id,
        sla_level_id: inactiveSla!.id,
      })
      .returning();
    const [eqHn] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: 'EQ-HN',
        equipment_type: 'I60XL',
        customer_id: f.custAId,
        station_id: f.hnId,
        branch_id: brA!.id,
        sla_level_id: inactiveSla!.id,
      })
      .returning();
    const [eqWithContact] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: 'EQ-CONTACT',
        equipment_type: 'I60XL',
        customer_id: f.custAId,
        station_id: f.hnId,
      })
      .returning();
    const [contactA] = await awaitSensitiveDb(
      'insert linked contact',
      f.testApp.db
        .insert(contacts)
        .values({
          customer_id: f.custAId,
          name: 'Contact A',
          gender: 'MALE',
          mobile_phone: '0900000111',
        })
        .returning(),
    );
    await f.testApp.db.insert(equipmentContacts).values([
      { equipment_id: eqWithContact!.id, contact_id: contactA!.id },
      // Item 2: link contacts to out-of-scope test machines too so we verify ZERO info leak after OUT_OF_SCOPE
      { equipment_id: eqHcm!.id, contact_id: contactA!.id },
      { equipment_id: eqHn!.id, contact_id: contactA!.id },
    ]);

    // Create HN-scoped manager with equipment.manage
    await request(server)
      .post('/api/v1/roles')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .send({
        code: 'HN_EQ_MGR',
        name_vi: 'QL Thiết bị HN',
        name_en: 'HN Equipment Manager',
        permissions: ['equipment.manage'],
      });
    const hnMgr = await createAndLoginUser(f.testApp.db, server, {
      username: 'imp.hn.mgr',
      full_name: 'HN Manager',
      roleCodes: ['HN_EQ_MGR'],
      stationIds: [f.hnId],
    });

    const [eqWithBrA] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: 'EQ-BR-A',
        equipment_type: 'I60XL',
        customer_id: f.custAId,
        station_id: f.hnId,
        branch_id: brA!.id,
      })
      .returning();
    const beforeScope = await countRows(f.testApp);

    const scopeBufFinal = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'sla_level_name'],
      [
        // Item 2: changing customer on out-of-scope HCM machine (with contact, branch, inactive SLA) -> ONLY OUT_OF_SCOPE at serial_no!
        [textCell(eqHcm!.serial_no), strCell('KH B'), strCell('HN'), strCell('I60XL'), null],
        // Item 2: moving HN machine (with contact, branch, inactive SLA) to out-of-scope HCM + changing customer -> ONLY OUT_OF_SCOPE at station_name!
        [textCell(eqHn!.serial_no), strCell('KH B'), strCell('HCM'), strCell('I60XL'), null],
        [textCell('EQ-NEW-S1'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('S1')],
        [textCell(eqWithContact!.serial_no), strCell('KH B'), strCell('HN'), null, null],
        [textCell(eqWithBrA!.serial_no), strCell('KH B'), strCell('HN'), null, null],
      ],
    );

    for (const dryRun of ['true', 'false']) {
      const res = await postEquipmentImport(f.testApp, hnMgr, scopeBufFinal, {
        mode: 'VALID_ONLY',
        dry_run: dryRun,
      });
      expect(res.status).toBe(200);
      expect((res.body as ImportResult).valid_rows).toBe(0);
      expect((res.body as ImportResult).imported_rows).toBe(0);
      expectSafeEqual(
        (res.body as ImportResult).errors,
        [
          expect.objectContaining({ row: 2, column: 'serial_no', code: 'OUT_OF_SCOPE' }),
          expect.objectContaining({ row: 3, column: 'station_name', code: 'OUT_OF_SCOPE' }),
          expect.objectContaining({ row: 4, column: 'sla_level_name', code: 'SLA_LEVEL_INVALID' }),
          expect.objectContaining({
            row: 5,
            column: 'customer_name',
            code: 'EQUIPMENT_HAS_CONTACTS',
          }),
          expect.objectContaining({
            row: 6,
            column: 'branch_name',
            code: 'BRANCH_NOT_OF_CUSTOMER',
          }),
        ],
        'res body must equal the expected value (body withheld)',
      );
    }
    expectSameSnapshot('Lỗi phạm vi và liên kết', await countRows(f.testApp), beforeScope);
  });

  async function setupInactiveSla() {
    const f = await setupBase();
    activeApp = f.testApp;
    const [current] = await f.testApp.db
      .insert(slaLevels)
      .values({ name: 'Mức cũ', active: false })
      .returning();
    const [other] = await f.testApp.db
      .insert(slaLevels)
      .values({ name: 'Mức khác', active: false })
      .returning();
    const [eqRow] = await f.testApp.db
      .insert(equipment)
      .values({
        serial_no: 'EQ-OLD-SLA',
        equipment_type: 'I60XL',
        model: 'Model cũ',
        customer_id: f.custAId,
        station_id: f.hnId,
        sla_level_id: current!.id,
      })
      .returning();
    return { ...f, current: current!, other: other!, eqRow: eqRow! };
  }

  const SLA_HEADERS = [
    'serial_no',
    'customer_name',
    'station_name',
    'equipment_type',
    'model',
    'sla_level_name',
  ];

  it.each([
    { id: '13N-1', label: 'ô mức SLA để trống', slaCell: null },
    { id: '13N-3', label: 'ô ghi đúng tên mức đang gắn', slaCell: ' mức CŨ ' },
  ])(
    '$id: máy đang gắn mức SLA đã ngừng, $label thì nhập được và giữ nguyên mức',
    async ({ slaCell }) => {
      const f = await setupInactiveSla();
      const buf = await buildXlsx(SLA_HEADERS, [
        [
          textCell('EQ-OLD-SLA'),
          strCell('KH A'),
          strCell('HN'),
          null,
          strCell('Model mới'),
          strCell(slaCell),
        ],
      ]);
      const before = await countRows(f.testApp);
      const maxAudit = await getMaxAuditId(f.testApp);
      const versionBefore = await versionOf(f.testApp.db, 'equipment', f.eqRow.id);

      const dry = await postEquipmentImport(f.testApp, f.admin, buf, {
        mode: 'ALL_OR_NOTHING',
        dry_run: 'true',
      });
      expect(dry.status).toBe(200);
      expectSafeEqual(
        (dry.body as ImportResult).errors,
        [],
        'dry body must equal the expected value (body withheld)',
      );
      expectSameSnapshot('Chạy thử không được ghi', await countRows(f.testApp), before);

      const real = await postEquipmentImport(f.testApp, f.admin, buf, {
        mode: 'ALL_OR_NOTHING',
        dry_run: 'false',
      });
      expect(real.status).toBe(200);
      expectSafeMatch(
        real.body,
        { errors: [], imported_rows: 1, created: 0, updated: 1 },
        'real body must match the expected value (body withheld)',
      );

      const [after] = await f.testApp.db
        .select()
        .from(equipment)
        .where(eq(equipment.id, f.eqRow.id));
      expectSafeEqual(
        { model: after?.model, sla: after?.sla_level_id },
        {
          model: 'Model mới',
          sla: f.current.id,
        },
        'model after.model sla after.sla_level_id must match the expected value (value withheld)',
      );
      expectSafe(
        Object.is(await versionOf(f.testApp.db, 'equipment', f.eqRow.id), versionBefore + 1),
        'await versionOf f.testApp.db f.eqRow.id must match the expected value (value withheld)',
      );
      const onlyModelLogged = isDeepStrictEqual(await getAuditAfter(f.testApp, maxAudit), [
        {
          entity: 'equipment',
          entity_id: String(f.eqRow.id),
          field: 'model',
          old_value: 'Model cũ',
          new_value: 'Model mới',
        },
      ]);
      expect(onlyModelLogged, 'Nhật ký chỉ được có dòng đổi model').toBe(true);
    },
  );

  it('13N-2: [Hồi quy] ghi tên mức SLA đã ngừng cho máy mới hoặc máy đang gắn mức khác thì từ chối', async () => {
    const f = await setupInactiveSla();
    const buf = await buildXlsx(SLA_HEADERS, [
      [
        textCell('EQ-NEW'),
        strCell('KH A'),
        strCell('HN'),
        strCell('I60XL'),
        null,
        strCell('Mức cũ'),
      ],
      [
        textCell('EQ-OLD-SLA'),
        strCell('KH A'),
        strCell('HN'),
        null,
        strCell('Model mới'),
        strCell('Mức khác'),
      ],
    ]);
    const before = await countRows(f.testApp);
    const res = await postEquipmentImport(f.testApp, f.admin, buf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
    });
    expect(res.status).toBe(200);
    expectSafeEqual(
      (res.body as ImportResult).errors,
      [
        expect.objectContaining({ row: 2, column: 'sla_level_name', code: 'SLA_LEVEL_INVALID' }),
        expect.objectContaining({ row: 3, column: 'sla_level_name', code: 'SLA_LEVEL_INVALID' }),
      ],
      'res body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Gán mức SLA đã ngừng', await countRows(f.testApp), before);
  });

  it('D52: matches existing customer-scoped branch without warning, detects REF_AMBIGUOUS, creates missing branches per (customer, name), and validates branch_type catalog codes', async () => {
    const f = await setupBase();
    activeApp = f.testApp;

    const [brHoiSoA] = await f.testApp.db
      .insert(branches)
      .values({ customer_id: f.custAId, name: 'Hội sở', address: 'Addr A', type: 'ONSITE' })
      .returning();
    await f.testApp.db
      .insert(branches)
      .values({ customer_id: f.custBId, name: 'Hội sở', address: 'Addr B', type: 'OFFSITE' });

    // 1. Existing branch match ignores branch_address & branch_type without warning (dry_run + real)
    const matchExistingBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_address',
        'branch_type',
      ],
      [
        [
          textCell('M-HS-1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('hội sở'),
          strCell('B'),
          strCell('XYZ'),
        ],
      ],
    );
    const beforeRes1Dry = await countRows(f.testApp);
    const res1Dry = await postEquipmentImport(f.testApp, f.admin, matchExistingBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(res1Dry.status).toBe(200);
    expectSafeEqual(
      res1Dry.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res1Dry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử khớp chi nhánh', await countRows(f.testApp), beforeRes1Dry);

    const auditBeforeHs1 = await getMaxAuditId(f.testApp);
    const res1 = await postEquipmentImport(f.testApp, f.admin, matchExistingBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(res1.status).toBe(200);
    expectSafeEqual(
      res1.body,
      {
        total_rows: 1,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res1 body must equal the expected value (body withheld)',
    );
    const [mHs1] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-HS-1'));
    expect(mHs1?.branch_id).toBe(brHoiSoA!.id);
    const [brHoiSoAAfter] = await f.testApp.db
      .select()
      .from(branches)
      .where(eq(branches.id, brHoiSoA!.id));
    expectSafe(
      Object.is(brHoiSoAAfter?.address, 'Addr A'),
      'brHoiSoAAfter.address must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(brHoiSoAAfter?.type, 'ONSITE'),
      'brHoiSoAAfter.type must match the expected value (value withheld)',
    );
    // Item 3: full 5-field audit_log assertion for M-HS-1 (no branch created/updated)
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeHs1),
      [
        {
          entity: 'equipment',
          entity_id: String(mHs1!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-HS-1',
        },
        {
          entity: 'equipment',
          entity_id: String(mHs1!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mHs1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mHs1!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(brHoiSoA!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mHs1!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'M-HS-1 import must audit only equipment rows without branch changes',
    );

    // Add duplicate "HỘI SỞ" to KH A -> REF_AMBIGUOUS even with create_missing_branches=true (dry_run + real)
    await f.testApp.db
      .insert(branches)
      .values({ customer_id: f.custAId, name: 'HỘI SỞ', type: null });
    const beforeAmbig = await countRows(f.testApp);
    for (const dryRun of ['true', 'false']) {
      const resAmbig = await postEquipmentImport(f.testApp, f.admin, matchExistingBuf, {
        mode: 'VALID_ONLY',
        dry_run: dryRun,
        create_missing_branches: 'true',
      });
      expect(resAmbig.status).toBe(200);
      expectSafeEqual(
        (resAmbig.body as ImportResult).errors,
        [expect.objectContaining({ row: 2, column: 'branch_name', code: 'REF_AMBIGUOUS' })],
        'resAmbig body must equal the expected value (body withheld)',
      );
      expectSameSnapshot('Chi nhánh trùng tên', await countRows(f.testApp), beforeAmbig);
    }

    // 2. Two machines using new CN A: off -> REF_NOT_FOUND (dry_run + real); on -> 1 branch created with null addr & type (dry_run + real)
    const twoMachinesBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_address',
      ],
      [
        [
          textCell('M-CNA-1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          strCell(" '' "),
        ],
        [
          textCell('M-CNA-2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          null,
        ],
      ],
    );
    const beforeOff = await countRows(f.testApp);
    for (const dryRun of ['true', 'false']) {
      const resOff = await postEquipmentImport(f.testApp, f.admin, twoMachinesBuf, {
        mode: 'VALID_ONLY',
        dry_run: dryRun,
        create_missing_branches: 'false',
      });
      expect(resOff.status).toBe(200);
      expectSafeEqual(
        (resOff.body as ImportResult).errors,
        [
          expect.objectContaining({ row: 2, column: 'branch_name', code: 'REF_NOT_FOUND' }),
          expect.objectContaining({ row: 3, column: 'branch_name', code: 'REF_NOT_FOUND' }),
        ],
        'resOff body must equal the expected value (body withheld)',
      );
      expectSameSnapshot('Tắt tạo chi nhánh', await countRows(f.testApp), beforeOff);
    }

    const beforeOnDry = await countRows(f.testApp);
    const resOnDry = await postEquipmentImport(f.testApp, f.admin, twoMachinesBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(resOnDry.status).toBe(200);
    expectSafeEqual(
      resOnDry.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [],
      },
      'resOnDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử tạo chi nhánh mới', await countRows(f.testApp), beforeOnDry);

    const auditBeforeOn = await getMaxAuditId(f.testApp);
    const resOn = await postEquipmentImport(f.testApp, f.admin, twoMachinesBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(resOn.status).toBe(200);
    expectSafeEqual(
      resOn.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 2,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [],
      },
      'resOn body must equal the expected value (body withheld)',
    );

    const [mCna1] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CNA-1'));
    const [mCna2] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CNA-2'));
    expectSafe(
      !Object.is(mCna1?.branch_id, null),
      'mCna1.branch_id must match the expected value (value withheld)',
    );
    expect(mCna1?.branch_id).toBe(mCna2?.branch_id);

    const [createdCnA] = await f.testApp.db
      .select()
      .from(branches)
      .where(eq(branches.id, mCna1!.branch_id!));
    expectSafe(
      Object.is(createdCnA?.address, null),
      'createdCnA.address must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(createdCnA?.type, null),
      'createdCnA.type must match the expected value (value withheld)',
    );

    // Item 12: exact FULL audit_log array (no filtering) — 1 branch created + 2 equipment creations
    const auditAfterOn = await getAuditAfter(f.testApp, auditBeforeOn);
    expectSafeEqual(
      auditAfterOn,
      [
        {
          entity: 'branch',
          entity_id: String(createdCnA!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(createdCnA!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN A',
        },
        {
          entity: 'equipment',
          entity_id: String(mCna1!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-CNA-1',
        },
        {
          entity: 'equipment',
          entity_id: String(mCna1!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mCna1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mCna1!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(createdCnA!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mCna1!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
        {
          entity: 'equipment',
          entity_id: String(mCna2!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-CNA-2',
        },
        {
          entity: 'equipment',
          entity_id: String(mCna2!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mCna2!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mCna2!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(createdCnA!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mCna2!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'two-machine new-branch import must audit 1 branch and 2 equipments',
    );

    // 3. Same new branch name "CN Chung" under KH A and KH B -> 2 branches_created (dry_run + real) + explicit customer_id/branch_id assertions
    const twoCustomersBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [
        [
          textCell('M-CHUNG-A'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN Chung'),
        ],
        [
          textCell('M-CHUNG-B'),
          strCell('KH B'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN Chung'),
        ],
      ],
    );
    const beforeTwoCustDry = await countRows(f.testApp);
    const resTwoCustDry = await postEquipmentImport(f.testApp, f.admin, twoCustomersBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(resTwoCustDry.status).toBe(200);
    expectSafeEqual(
      resTwoCustDry.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [
          { customer_name: 'KH A', branch_name: 'CN Chung' },
          { customer_name: 'KH B', branch_name: 'CN Chung' },
        ],
        errors: [],
        warnings: [],
      },
      'resTwoCustDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử hai khách hàng', await countRows(f.testApp), beforeTwoCustDry);

    const auditBeforeTwoCust = await getMaxAuditId(f.testApp);
    const resTwoCust = await postEquipmentImport(f.testApp, f.admin, twoCustomersBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(resTwoCust.status).toBe(200);
    expectSafeEqual(
      (resTwoCust.body as ImportResult).branches_created,
      [
        { customer_name: 'KH A', branch_name: 'CN Chung' },
        { customer_name: 'KH B', branch_name: 'CN Chung' },
      ],
      'resTwoCust body must equal the expected value (body withheld)',
    );
    const [mChungA] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CHUNG-A'));
    const [mChungB] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CHUNG-B'));
    const chungBranches = await f.testApp.db
      .select()
      .from(branches)
      .where(eq(branches.name, 'CN Chung'))
      .orderBy(asc(branches.id));
    expect(chungBranches.length).toBe(2);
    const branchA = chungBranches.find((b) => b.customer_id === f.custAId);
    const branchB = chungBranches.find((b) => b.customer_id === f.custBId);
    expect(branchA?.customer_id).toBe(f.custAId);
    expect(branchB?.customer_id).toBe(f.custBId);
    expect(mChungA?.branch_id).toBe(branchA!.id);
    expect(mChungB?.branch_id).toBe(branchB!.id);
    expect(branchA!.id).not.toBe(branchB!.id);
    // Item 12: exact FULL audit_log array for 2 branches + 2 equipments
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeTwoCust),
      [
        {
          entity: 'branch',
          entity_id: String(branchA!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(branchA!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN Chung',
        },
        {
          entity: 'branch',
          entity_id: String(branchB!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custBId),
        },
        {
          entity: 'branch',
          entity_id: String(branchB!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN Chung',
        },
        {
          entity: 'equipment',
          entity_id: String(mChungA!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-CHUNG-A',
        },
        {
          entity: 'equipment',
          entity_id: String(mChungA!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mChungA!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mChungA!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(branchA!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mChungA!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
        {
          entity: 'equipment',
          entity_id: String(mChungB!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-CHUNG-B',
        },
        {
          entity: 'equipment',
          entity_id: String(mChungB!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mChungB!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custBId),
        },
        {
          entity: 'equipment',
          entity_id: String(mChungB!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(branchB!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mChungB!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'two-customer same-branch-name import must audit 2 branches and 2 equipments',
    );

    // 4. Branch type validation: deactivate TEST, test XYZ (UNKNOWN), TEST (INACTIVE), 2 (OFFSITE, addr NULL) (dry_run + real)
    await f.testApp.db.update(catalogs).set({ active: false }).where(eq(catalogs.code, 'TEST'));

    const brTypeErrBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_address',
        'branch_type',
      ],
      [
        [
          textCell('M-BT-1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN TypeErr'),
          strCell('Phố X'),
          strCell('XYZ'),
        ],
        [
          textCell('M-BT-2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN TypeErr'),
          strCell('Phố Y'),
          strCell('TEST'),
        ],
        [
          textCell('M-BT-3'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN TypeErr'),
          null,
          strCell('2'),
        ],
      ],
    );
    const beforeBtDry = await countRows(f.testApp);
    const resBtDry = await postEquipmentImport(f.testApp, f.admin, brTypeErrBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(resBtDry.status).toBe(200);
    expectSafeEqual(
      resBtDry.body,
      {
        total_rows: 3,
        valid_rows: 1,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN TypeErr' }],
        errors: [
          expect.objectContaining({ row: 2, column: 'branch_type', code: 'CATALOG_CODE_UNKNOWN' }),
          expect.objectContaining({ row: 3, column: 'branch_type', code: 'CATALOG_CODE_INACTIVE' }),
        ],
        warnings: [],
      },
      'resBtDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử sai loại chi nhánh', await countRows(f.testApp), beforeBtDry);

    const auditBeforeBt = await getMaxAuditId(f.testApp);
    const resBt = await postEquipmentImport(f.testApp, f.admin, brTypeErrBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(resBt.status).toBe(200);
    expectSafeMatch(
      resBt.body,
      {
        total_rows: 3,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN TypeErr' }],
        warnings: [],
      },
      'resBt body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      (resBt.body as ImportResult).errors,
      [
        expect.objectContaining({ row: 2, column: 'branch_type', code: 'CATALOG_CODE_UNKNOWN' }),
        expect.objectContaining({ row: 3, column: 'branch_type', code: 'CATALOG_CODE_INACTIVE' }),
      ],
      'resBt body must equal the expected value (body withheld)',
    );
    const [createdBt] = await f.testApp.db
      .select()
      .from(branches)
      .where(eq(branches.name, 'CN TypeErr'));
    expectSafe(
      Object.is(createdBt?.type, 'OFFSITE'),
      'createdBt.type must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(createdBt?.address, null),
      'createdBt.address must match the expected value (value withheld)',
    );
    const [mBt3] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-BT-3'));
    // Item 3: full 5-field audit_log assertion for CN TypeErr + M-BT-3
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeBt),
      [
        {
          entity: 'branch',
          entity_id: String(createdBt!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(createdBt!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN TypeErr',
        },
        {
          entity: 'branch',
          entity_id: String(createdBt!.id),
          field: 'type',
          old_value: null,
          new_value: 'OFFSITE',
        },
        {
          entity: 'equipment',
          entity_id: String(mBt3!.id),
          field: 'serial_no',
          old_value: null,
          new_value: 'M-BT-3',
        },
        {
          entity: 'equipment',
          entity_id: String(mBt3!.id),
          field: 'equipment_type',
          old_value: null,
          new_value: 'I60XL',
        },
        {
          entity: 'equipment',
          entity_id: String(mBt3!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'equipment',
          entity_id: String(mBt3!.id),
          field: 'branch_id',
          old_value: null,
          new_value: String(createdBt!.id),
        },
        {
          entity: 'equipment',
          entity_id: String(mBt3!.id),
          field: 'station_id',
          old_value: null,
          new_value: String(f.hnId),
        },
      ],
      'branch-type-error import must audit CN TypeErr and M-BT-3 only',
    );

    // Reactivate TEST and verify legacy '1', label_en 'Offsite', legacy '3' -> ONSITE, OFFSITE, TEST (dry_run + real)
    await f.testApp.db.update(catalogs).set({ active: true }).where(eq(catalogs.code, 'TEST'));
    const brTypeOkBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_type',
      ],
      [
        [
          textCell('M-BT-OK1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN T1'),
          strCell('1'),
        ],
        [
          textCell('M-BT-OK2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN T2'),
          strCell('Offsite'),
        ],
        [
          textCell('M-BT-OK3'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN T3'),
          strCell('3'),
        ],
      ],
    );
    const beforeBtOkDry = await countRows(f.testApp);
    const resBtOkDry = await postEquipmentImport(f.testApp, f.admin, brTypeOkBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(resBtOkDry.status).toBe(200);
    expectSafeEqual(
      resBtOkDry.body,
      {
        total_rows: 3,
        valid_rows: 3,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [
          { customer_name: 'KH A', branch_name: 'CN T1' },
          { customer_name: 'KH A', branch_name: 'CN T2' },
          { customer_name: 'KH A', branch_name: 'CN T3' },
        ],
        errors: [],
        warnings: [],
      },
      'resBtOkDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử đúng loại chi nhánh', await countRows(f.testApp), beforeBtOkDry);

    const auditBeforeBtOk = await getMaxAuditId(f.testApp);
    const resBtOk = await postEquipmentImport(f.testApp, f.admin, brTypeOkBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(resBtOk.status).toBe(200);
    expectSafeEqual(
      (resBtOk.body as ImportResult).errors,
      [],
      'resBtOk body must equal the expected value (body withheld)',
    );
    const [b1] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN T1'));
    const [b2] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN T2'));
    const [b3] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN T3'));
    expectSafe(
      Object.is(b1?.type, 'ONSITE'),
      'b1.type must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(b2?.type, 'OFFSITE'),
      'b2.type must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(b3?.type, 'TEST'),
      'b3.type must match the expected value (value withheld)',
    );
    const [mBtOk1] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-BT-OK1'));
    const [mBtOk2] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-BT-OK2'));
    const [mBtOk3] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-BT-OK3'));
    // Item 3: full 5-field audit_log assertion for CN T1..T3 + M-BT-OK1..OK3
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeBtOk),
      [
        ...[
          { br: b1!, name: 'CN T1', type: 'ONSITE' },
          { br: b2!, name: 'CN T2', type: 'OFFSITE' },
          { br: b3!, name: 'CN T3', type: 'TEST' },
        ].flatMap(({ br, name, type }) => [
          {
            entity: 'branch',
            entity_id: String(br.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f.custAId),
          },
          {
            entity: 'branch',
            entity_id: String(br.id),
            field: 'name',
            old_value: null,
            new_value: name,
          },
          {
            entity: 'branch',
            entity_id: String(br.id),
            field: 'type',
            old_value: null,
            new_value: type,
          },
        ]),
        ...[
          { eqRow: mBtOk1!, sn: 'M-BT-OK1', brId: b1!.id },
          { eqRow: mBtOk2!, sn: 'M-BT-OK2', brId: b2!.id },
          { eqRow: mBtOk3!, sn: 'M-BT-OK3', brId: b3!.id },
        ].flatMap(({ eqRow, sn, brId }) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: sn,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: 'I60XL',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(brId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f.hnId),
          },
        ]),
      ],
      'branch-type-ok import must audit CN T1..T3 and M-BT-OK1..OK3',
    );
  });

  it('Ca gộp D52: merges branch_address & branch_type independently by ascending Excel row order and emits BRANCH_VALUE_MISMATCH warnings', async () => {
    // Run 1: original order (rows 2, 3, 4, 5)
    const f1 = await setupBase();
    activeApp = f1.testApp;

    const origBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_address',
        'branch_type',
      ],
      [
        [
          textCell('G1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell("'CN A"),
          null,
          strCell('onsite'),
        ],
        [
          textCell('G2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('cn a'),
          strCell('Phố A'),
          null,
        ],
        [
          textCell('G3'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          strCell("'phố a "),
          strCell('Onsite'),
        ],
        [
          textCell('G4'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          strCell('Phố B'),
          strCell('Offsite'),
        ],
      ],
    );

    const beforeDry = await countRows(f1.testApp);
    const dryRes = await postEquipmentImport(f1.testApp, f1.admin, origBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(dryRes.status).toBe(200);
    expectSafeEqual(
      dryRes.body,
      {
        total_rows: 4,
        valid_rows: 4,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [
          expect.objectContaining({
            row: 5,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({ row: 5, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
        ],
      },
      'dryRes body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử gộp dòng', await countRows(f1.testApp), beforeDry);

    const auditBeforeReal1 = await getMaxAuditId(f1.testApp);
    const realRes = await postEquipmentImport(f1.testApp, f1.admin, origBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(realRes.status).toBe(200);
    expectSafeEqual(
      realRes.body,
      {
        total_rows: 4,
        valid_rows: 4,
        imported_rows: 4,
        created: 4,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [
          expect.objectContaining({
            row: 5,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({ row: 5, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
        ],
      },
      'realRes body must equal the expected value (body withheld)',
    );
    const [br1] = await f1.testApp.db.select().from(branches).where(eq(branches.name, 'CN A'));
    expectSafe(
      Object.is(br1?.address, 'Phố A'),
      'br1.address must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(br1?.type, 'ONSITE'),
      'br1.type must match the expected value (value withheld)',
    );
    const gEqs1 = await f1.testApp.db.select().from(equipment).orderBy(asc(equipment.id));
    expectSafeEqual(
      gEqs1.map((e) => e.serial_no),
      ['G1', 'G2', 'G3', 'G4'],
      'gEqs1.map e must match the expected value (value withheld)',
    );
    // Item 12: exact FULL audit_log array for Ca gộp D52 (1 branch + 4 equipments)
    expectSafeEqual(
      await getAuditAfter(f1.testApp, auditBeforeReal1),
      [
        {
          entity: 'branch',
          entity_id: String(br1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f1.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(br1!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN A',
        },
        {
          entity: 'branch',
          entity_id: String(br1!.id),
          field: 'address',
          old_value: null,
          new_value: 'Phố A',
        },
        {
          entity: 'branch',
          entity_id: String(br1!.id),
          field: 'type',
          old_value: null,
          new_value: 'ONSITE',
        },
        ...gEqs1.flatMap((eqRow) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: eqRow.serial_no,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: 'I60XL',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f1.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(br1!.id),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f1.hnId),
          },
        ]),
      ],
      'D52 merge import must audit 1 branch and 4 equipments',
    );
  });

  it('Ca gộp D52 (swapped rows): chooses first non-empty values after swapping row 2 & row 5', async () => {
    // Run 2: swap row 2 and row 5 on fresh DB -> chooses Phố B, OFFSITE; warns address on rows 3,4 and type on rows 4,5
    const f2 = await setupBase();
    activeApp = f2.testApp;
    const swappedBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'branch_name',
        'branch_address',
        'branch_type',
      ],
      [
        [
          textCell('G4'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          strCell('Phố B'),
          strCell('Offsite'),
        ],
        [
          textCell('G2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('cn a'),
          strCell('Phố A'),
          null,
        ],
        [
          textCell('G3'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('CN A'),
          strCell("'phố a "),
          strCell('Onsite'),
        ],
        [
          textCell('G1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell("'CN A"),
          null,
          strCell('onsite'),
        ],
      ],
    );

    const beforeSwappedDry = await countRows(f2.testApp);
    const swappedDryRes = await postEquipmentImport(f2.testApp, f2.admin, swappedBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(swappedDryRes.status).toBe(200);
    expectSafeEqual(
      swappedDryRes.body,
      {
        total_rows: 4,
        valid_rows: 4,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [
          expect.objectContaining({
            row: 3,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({
            row: 4,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({ row: 4, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
          expect.objectContaining({ row: 5, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
        ],
      },
      'swappedDryRes body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử đảo dòng', await countRows(f2.testApp), beforeSwappedDry);

    const auditBeforeSwapped = await getMaxAuditId(f2.testApp);
    const swappedRes = await postEquipmentImport(f2.testApp, f2.admin, swappedBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(swappedRes.status).toBe(200);
    expectSafeEqual(
      swappedRes.body,
      {
        total_rows: 4,
        valid_rows: 4,
        imported_rows: 4,
        created: 4,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [],
        warnings: [
          expect.objectContaining({
            row: 3,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({
            row: 4,
            column: 'branch_address',
            code: 'BRANCH_VALUE_MISMATCH',
          }),
          expect.objectContaining({ row: 4, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
          expect.objectContaining({ row: 5, column: 'branch_type', code: 'BRANCH_VALUE_MISMATCH' }),
        ],
      },
      'swappedRes body must equal the expected value (body withheld)',
    );
    const [br2] = await f2.testApp.db.select().from(branches).where(eq(branches.name, 'CN A'));
    expectSafe(
      Object.is(br2?.address, 'Phố B'),
      'br2.address must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(br2?.type, 'OFFSITE'),
      'br2.type must match the expected value (value withheld)',
    );
    const gEqs2 = await f2.testApp.db.select().from(equipment).orderBy(asc(equipment.id));
    // #284: new equipment rows are inserted in ascending serial_no order to avoid deadlocks.
    expectSafeEqual(
      gEqs2.map((e) => e.serial_no),
      ['G1', 'G2', 'G3', 'G4'],
      'gEqs2.map e must match the expected value (value withheld)',
    );
    // Item 3: full 5-field audit_log assertion for swapped Ca gộp D52
    expectSafeEqual(
      await getAuditAfter(f2.testApp, auditBeforeSwapped),
      [
        {
          entity: 'branch',
          entity_id: String(br2!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f2.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(br2!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN A',
        },
        {
          entity: 'branch',
          entity_id: String(br2!.id),
          field: 'address',
          old_value: null,
          new_value: 'Phố B',
        },
        {
          entity: 'branch',
          entity_id: String(br2!.id),
          field: 'type',
          old_value: null,
          new_value: 'OFFSITE',
        },
        ...gEqs2.flatMap((eqRow) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: eqRow.serial_no,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: 'I60XL',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f2.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(br2!.id),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f2.hnId),
          },
        ]),
      ],
      'D52 swapped import must audit branch with Pho B/OFFSITE and 4 equipments',
    );
  });

  it('Ca đếm D52: verifies VALID_ONLY vs ALL_OR_NOTHING × dry_run vs real import, and rolls back entire transaction on 500 error', async () => {
    const f = await setupBase();
    activeApp = f.testApp;

    const bufWithErr = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [
        [textCell('C1'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN A')],
        [textCell('C2'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN A')],
        [textCell('C3'), strCell('KH A'), strCell('ZZ'), strCell('I60XL'), strCell('CN B')],
      ],
    );

    const baseline = await countRows(f.testApp);

    // 1. ALL_OR_NOTHING + dry_run=true -> 0/0/0, branches_created: []
    const aonDry = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'ALL_OR_NOTHING',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(aonDry.status).toBe(200);
    expectSafeEqual(
      aonDry.body,
      {
        total_rows: 3,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [
          expect.objectContaining({ row: 4, column: 'station_name', code: 'REF_NOT_FOUND' }),
        ],
        warnings: [],
      },
      'aonDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('ALL_OR_NOTHING chạy thử', await countRows(f.testApp), baseline);

    // 2. ALL_OR_NOTHING + dry_run=false -> 0/0/0, branches_created: [], zero DB/audit writes
    const aonReal = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(aonReal.status).toBe(200);
    expectSafeEqual(
      aonReal.body,
      aonDry.body,
      'aonReal body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('ALL_OR_NOTHING có lỗi', await countRows(f.testApp), baseline);

    // 3. VALID_ONLY + dry_run=true -> 0/0/0, lists CN A only, zero DB/audit writes
    const voDry = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(voDry.status).toBe(200);
    expectSafeEqual(
      voDry.body,
      {
        total_rows: 3,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [
          expect.objectContaining({ row: 4, column: 'station_name', code: 'REF_NOT_FOUND' }),
        ],
        warnings: [],
      },
      'voDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('VALID_ONLY chạy thử', await countRows(f.testApp), baseline);

    // 4. Simulate 500 error & unexpected ApiError(422) on M2 after CN A and M1 are written -> full rollback of branches, equipment, audit_log!
    const eqService = f.testApp.app.get(EquipmentService);
    const brService = f.testApp.app.get(BranchesService);
    const origCreateRowInTx = eqService.createRowInTx.bind(eqService);
    const brSpy = vi.spyOn(brService, 'createInTx');
    const eqLegacySpy = vi.spyOn(eqService, 'createInTx');
    const eqSpy = vi.spyOn(eqService, 'createRowInTx');

    // Dry run must NEVER call write functions
    const dryCheck = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(dryCheck.status).toBe(200);
    expect(brSpy).not.toHaveBeenCalled();
    expect(eqSpy).not.toHaveBeenCalled();
    expect(eqLegacySpy).not.toHaveBeenCalled();

    let callNum = 0;
    eqSpy.mockImplementation(async (...args) => {
      callNum += 1;
      if (callNum === 2) {
        throw new Error('Simulated DB crash on M2');
      }
      return origCreateRowInTx(...args);
    });

    const crashRes = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(crashRes.status).toBe(500);
    expectSafe(
      Object.is((crashRes.body as { code: string }).code, 'INTERNAL_ERROR'),
      'crashRes.body.code must match the expected value (value withheld)',
    );
    expectSameSnapshot('Hoàn tác khi lỗi CSDL', await countRows(f.testApp), baseline);

    // Item 1 (Astra 1): Unexpected ApiError(422, ...) during write step must also roll back & return 500 (NOT 422)!
    callNum = 0;
    eqSpy.mockImplementation(async (...args) => {
      callNum += 1;
      if (callNum === 2) {
        throw new ApiError(422, 'EQUIPMENT_HAS_CONTACTS', 'Unexpected write-phase ApiError');
      }
      return origCreateRowInTx(...args);
    });

    const apiErrCrashRes = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(apiErrCrashRes.status).toBe(500);
    expectSafe(
      Object.is((apiErrCrashRes.body as { code: string }).code, 'INTERNAL_ERROR'),
      'apiErrCrashRes.body.code must match the expected value (value withheld)',
    );
    expectSameSnapshot('Hoàn tác khi gặp ApiError', await countRows(f.testApp), baseline);

    eqSpy.mockRestore();
    brSpy.mockRestore();

    // 5. VALID_ONLY + dry_run=false -> 2/2/0, creates CN A only, NOT CN B (and never calls discarded-DTO createInTx)
    const auditBeforeVoReal = await getMaxAuditId(f.testApp);
    const voReal = await postEquipmentImport(f.testApp, f.admin, bufWithErr, {
      mode: 'VALID_ONLY',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(voReal.status).toBe(200);
    expect(eqLegacySpy).not.toHaveBeenCalled();
    eqLegacySpy.mockRestore();
    expectSafeEqual(
      voReal.body,
      {
        total_rows: 3,
        valid_rows: 2,
        imported_rows: 2,
        created: 2,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN A' }],
        errors: [
          expect.objectContaining({ row: 4, column: 'station_name', code: 'REF_NOT_FOUND' }),
        ],
        warnings: [],
      },
      'voReal body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN B')),
      [],
      'rejected import must not create the branch',
    );
    const [cnA] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN A'));
    const [eqC1] = await f.testApp.db.select().from(equipment).where(eq(equipment.serial_no, 'C1'));
    const [eqC2] = await f.testApp.db.select().from(equipment).where(eq(equipment.serial_no, 'C2'));
    // Item 3: full 5-field audit_log assertion for voReal (CN A + C1 + C2)
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeVoReal),
      [
        {
          entity: 'branch',
          entity_id: String(cnA!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(cnA!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN A',
        },
        ...[eqC1!, eqC2!].flatMap((eqRow) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: eqRow.serial_no,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: 'I60XL',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(cnA!.id),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f.hnId),
          },
        ]),
      ],
      'VALID_ONLY import must audit CN A, C1, and C2 only',
    );

    // 6. Drop row 4 and run ALL_OR_NOTHING on fresh machines (dry_run + real) -> succeeds like VALID_ONLY
    const cleanAonBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'branch_name'],
      [
        [textCell('C4'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN C')],
        [textCell('C5'), strCell('KH A'), strCell('HN'), strCell('I60XL'), strCell('CN C')],
      ],
    );
    const beforeAonCleanDry = await countRows(f.testApp);
    const aonOkDry = await postEquipmentImport(f.testApp, f.admin, cleanAonBuf, {
      mode: 'ALL_OR_NOTHING',
      dry_run: 'true',
      create_missing_branches: 'true',
    });
    expect(aonOkDry.status).toBe(200);
    expectSafeEqual(
      aonOkDry.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN C' }],
        errors: [],
        warnings: [],
      },
      'aonOkDry body must equal the expected value (body withheld)',
    );
    expectSameSnapshot('Chạy thử tệp hợp lệ', await countRows(f.testApp), beforeAonCleanDry);

    const auditBeforeAonOk = await getMaxAuditId(f.testApp);
    const aonOk = await postEquipmentImport(f.testApp, f.admin, cleanAonBuf, {
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
      create_missing_branches: 'true',
    });
    expect(aonOk.status).toBe(200);
    expectSafeEqual(
      aonOk.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 2,
        updated: 0,
        branches_created: [{ customer_name: 'KH A', branch_name: 'CN C' }],
        errors: [],
        warnings: [],
      },
      'aonOk body must equal the expected value (body withheld)',
    );
    const [cnC] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN C'));
    const [eqC4] = await f.testApp.db.select().from(equipment).where(eq(equipment.serial_no, 'C4'));
    const [eqC5] = await f.testApp.db.select().from(equipment).where(eq(equipment.serial_no, 'C5'));
    // Item 3: full 5-field audit_log assertion for aonOk (CN C + C4 + C5)
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeAonOk),
      [
        {
          entity: 'branch',
          entity_id: String(cnC!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(cnC!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN C',
        },
        ...[eqC4!, eqC5!].flatMap((eqRow) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: eqRow.serial_no,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: 'I60XL',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(cnC!.id),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f.hnId),
          },
        ]),
      ],
      'ALL_OR_NOTHING valid import must audit CN C, C4, and C5',
    );
  });

  it('avoids per-row catalog DB queries and enforces max 2 concurrent imports (429 RATE_LIMITED)', async () => {
    const f = await setupBase();
    activeApp = f.testApp;

    // 1. Verify zero per-row catalogService.assertCode DB queries during equipment import (Item 3)
    const catalogService = f.testApp.app.get(CatalogService);
    const assertCodeSpy = vi.spyOn(catalogService, 'assertCode');

    const fullCatalogBuf = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'equipment_status',
        'service_status',
        'os',
        'branch_name',
        'branch_type',
      ],
      [
        [
          textCell('M-CAT-1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell('IN_USE'),
          strCell('IN_SERVICE'),
          strCell('WIN_10'),
          strCell('CN Cat'),
          strCell('ONSITE'),
        ],
        [
          textCell('M-CAT-2'),
          strCell('KH A'),
          strCell('HN'),
          strCell('H68VL'),
          strCell('IN_USE'),
          strCell('IN_SERVICE'),
          strCell('WIN_10'),
          strCell('CN Cat'),
          strCell('ONSITE'),
        ],
      ],
    );
    const auditBeforeCat = await getMaxAuditId(f.testApp);
    let catRes!: request.Response;
    const realImportSql = await captureTxSql(f.testApp, async () => {
      catRes = await postEquipmentImport(f.testApp, f.admin, fullCatalogBuf, {
        mode: 'VALID_ONLY',
        dry_run: 'false',
        create_missing_branches: 'true',
      });
    });
    expect(catRes.status).toBe(200);
    expect((catRes.body as ImportResult).created).toBe(2);
    expect(assertCodeSpy).not.toHaveBeenCalled();
    assertCodeSpy.mockRestore();

    // Item 5: real equipment import MUST set lock_timeout & statement_timeout and lock targets FOR UPDATE ORDER BY id ASC!
    expect(realImportSql.some((q) => /SET LOCAL lock_timeout\s*=\s*'5s'/i.test(q))).toBe(true);
    expect(realImportSql.some((q) => /SET LOCAL statement_timeout\s*=\s*'120s'/i.test(q))).toBe(
      true,
    );
    expect(
      realImportSql.some((q) =>
        /select\b[\s\S]*from\s+"equipment"[\s\S]*order by\s+"equipment"\."id"\s+asc[\s\S]*for update/i.test(
          q,
        ),
      ),
    ).toBe(true);

    // Item 3: full 5-field audit_log assertion for M-CAT-1, M-CAT-2, and CN Cat
    const [cnCat] = await f.testApp.db.select().from(branches).where(eq(branches.name, 'CN Cat'));
    const [mCat1] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CAT-1'));
    const [mCat2] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-CAT-2'));
    expectSafeEqual(
      await getAuditAfter(f.testApp, auditBeforeCat),
      [
        {
          entity: 'branch',
          entity_id: String(cnCat!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(f.custAId),
        },
        {
          entity: 'branch',
          entity_id: String(cnCat!.id),
          field: 'name',
          old_value: null,
          new_value: 'CN Cat',
        },
        {
          entity: 'branch',
          entity_id: String(cnCat!.id),
          field: 'type',
          old_value: null,
          new_value: 'ONSITE',
        },
        ...[
          { eqRow: mCat1!, sn: 'M-CAT-1', eqType: 'I60XL' },
          { eqRow: mCat2!, sn: 'M-CAT-2', eqType: 'H68VL' },
        ].flatMap(({ eqRow, sn, eqType }) => [
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'serial_no',
            old_value: null,
            new_value: sn,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_type',
            old_value: null,
            new_value: eqType,
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'customer_id',
            old_value: null,
            new_value: String(f.custAId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'branch_id',
            old_value: null,
            new_value: String(cnCat!.id),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'station_id',
            old_value: null,
            new_value: String(f.hnId),
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'equipment_status',
            old_value: null,
            new_value: 'IN_USE',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'service_status',
            old_value: null,
            new_value: 'IN_SERVICE',
          },
          {
            entity: 'equipment',
            entity_id: String(eqRow.id),
            field: 'os',
            old_value: null,
            new_value: 'WIN_10',
          },
        ]),
      ],
      'full-catalog import must audit CN Cat, M-CAT-1, and M-CAT-2',
    );

    // 2. Concurrency limit: 2 in-flight imports -> 3rd returns 429 RATE_LIMITED; after release -> 200 (Item 3)
    const origTransaction = f.testApp.db.transaction.bind(f.testApp.db);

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

    const txSpy = vi
      .spyOn(f.testApp.db, 'transaction')
      .mockImplementation(async (...args: Parameters<typeof origTransaction>) => {
        if (enteredCount < 2) {
          enteredCount += 1;
          const slot = enteredCount;
          if (enteredCount === 2) {
            resolveBothEntered();
          }
          await (slot === 1 ? gate1 : gate2);
        }
        return origTransaction(...args);
      });

    const dryBuf = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type'],
      [[textCell('M-CONC-1'), strCell('KH A'), strCell('HN'), strCell('I60XL')]],
    );
    const modBuf = await buildXlsx(
      ['equipment_serial_no', 'sparepart_code'],
      [[textCell('M-CAT-1'), textCell('P-CONC')]],
    );

    // Trigger supertest lazy thenables immediately so both requests are in-flight concurrently
    const p1 = postEquipmentImport(f.testApp, f.admin, dryBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
    }).then((r) => r);
    const p2 = postEquipmentImport(f.testApp, f.admin, dryBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
    }).then((r) => r);

    await bothEntered;

    // 3rd concurrent equipment import -> 429 RATE_LIMITED
    const res3Eq = await postEquipmentImport(f.testApp, f.admin, dryBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
    });
    expect(res3Eq.status).toBe(429);
    expectSafe(
      Object.is((res3Eq.body as { code: string }).code, 'RATE_LIMITED'),
      'res3Eq.body.code must match the expected value (value withheld)',
    );

    // Concurrent modules import shares the same import concurrency slot -> 429 RATE_LIMITED
    const res3Mod = await request(f.testApp.app.getHttpServer())
      .post('/api/v1/equipment/import-modules')
      .set('Cookie', f.admin.cookie)
      .set('X-CSRF-Token', f.admin.csrfToken)
      .field('mode', 'VALID_ONLY')
      .field('dry_run', 'true')
      .attach('file', modBuf, 'modules.xlsx');
    expect(res3Mod.status).toBe(429);
    expectSafe(
      Object.is((res3Mod.body as { code: string }).code, 'RATE_LIMITED'),
      'res3Mod.body.code must match the expected value (value withheld)',
    );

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
    txSpy.mockRestore();

    // After slots are freed, subsequent import succeeds with 200
    const resAfter = await postEquipmentImport(f.testApp, f.admin, dryBuf, {
      mode: 'VALID_ONLY',
      dry_run: 'true',
    });
    expect(resAfter.status).toBe(200);
  });

  function sameSnapshotValue(a: unknown, b: unknown): boolean {
    if (a === b) {
      return true;
    }
    if (a instanceof Date && b instanceof Date) {
      return a.getTime() === b.getTime();
    }
    if (Buffer.isBuffer(a) && Buffer.isBuffer(b)) {
      return a.equals(b);
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((item, idx) => sameSnapshotValue(item, b[idx]));
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const recA = a as Record<string, unknown>;
      const recB = b as Record<string, unknown>;
      const keysA = Object.keys(recA);
      const keysB = Object.keys(recB);
      return (
        keysA.length === keysB.length &&
        keysA.every(
          (k) =>
            Object.prototype.hasOwnProperty.call(recB, k) && sameSnapshotValue(recA[k], recB[k]),
        )
      );
    }
    return false;
  }

  it('việc 35 (WEB -> opposite app header): WEB ADMIN sending X-VPM-Client: app can dry-run and real-import sensitive price & BIOS columns with audit source=WEB', async () => {
    const f = await setupBase();
    activeApp = f.testApp;
    const server = f.testApp.app.getHttpServer();

    const generatedBios = `bios-imp-web-${randomBytes(12).toString('base64url')}`;
    const fileWithPriceAndBios = await buildXlsx(
      [
        'serial_no',
        'customer_name',
        'station_name',
        'equipment_type',
        'list_price',
        'sales_price',
        'settlement_price',
        'cost_price',
        'bios_password',
      ],
      [
        [
          textCell('M-V35-WEB-IMP-1'),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          { value: 210000, type: Number },
          { value: 195000.5, type: Number },
          { value: 180000, type: Number },
          { value: 150000, type: Number },
          strCell(generatedBios),
        ],
      ],
    );

    const beforeDry = await countRows(f.testApp);
    const webDryRes = await awaitSensitiveRequest(
      'WEB dry-run import with app header',
      postEquipmentImport(f.testApp, f.admin, fileWithPriceAndBios, {
        mode: 'VALID_ONLY',
        dry_run: 'true',
        clientHeader: 'app',
      }),
    );
    expect(webDryRes.status).toBe(200);
    expect((webDryRes.body as ImportResult).valid_rows).toBe(1);
    expect(sameSnapshotValue(await countRows(f.testApp), beforeDry)).toBe(true);

    const maxBeforeWebImp = await getMaxAuditId(f.testApp);
    const webRealRes = await awaitSensitiveRequest(
      'WEB real import with app header',
      postEquipmentImport(f.testApp, f.admin, fileWithPriceAndBios, {
        mode: 'VALID_ONLY',
        dry_run: 'false',
        clientHeader: 'app',
      }),
    );
    expect(webRealRes.status).toBe(200);
    expect((webRealRes.body as ImportResult).created).toBe(1);

    const webAudits = await f.testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeWebImp));
    expect(webAudits.length).toBeGreaterThan(0);
    expect(webAudits.every((r) => r.source === 'WEB')).toBe(true);

    const [created] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.serial_no, 'M-V35-WEB-IMP-1'))
      .limit(1);
    const createdMatches =
      created !== undefined &&
      created.list_price === 210000 &&
      created.sales_price === 195000.5 &&
      created.settlement_price === 180000 &&
      created.cost_price === 150000 &&
      created.bios_password_enc !== null;
    expect(createdMatches).toBe(true);

    const biosCheckRes = await awaitSensitiveRequest(
      'WEB read imported BIOS',
      request(server)
        .get(`/api/v1/equipment/${created!.id}/bios-password`)
        .set('Cookie', f.admin.cookie),
    );
    expect(biosCheckRes.status).toBe(200);
    expect((biosCheckRes.body as { bios_password?: unknown }).bios_password === generatedBios).toBe(
      true,
    );
  });

  async function verifyAppImportRestrictions(reqHdr: 'web' | undefined, suffix: string) {
    const f = await setupBase();
    activeApp = f.testApp;
    const server = f.testApp.app.getHttpServer();

    const appAdmin = await createAndLoginUser(f.testApp.db, server, {
      username: `imp.app.${suffix}`,
      all_stations: true,
      roleCodes: ['ADMIN'],
      clientType: 'APP',
    });

    // Seed an existing machine via WEB with all 4 prices + generated BIOS
    const generatedBios = `bios-imp-app-${randomBytes(12).toString('base64url')}`;
    const serialNo = `M-V35-APP-${suffix}`;
    const seedPrices = {
      list_price: 310000,
      sales_price: 295000.5,
      settlement_price: 280000,
      cost_price: 250000,
    };
    const seedRes = await awaitSensitiveRequest(
      'WEB seed equipment for APP import test',
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', f.admin.cookie)
        .set('X-CSRF-Token', f.admin.csrfToken)
        .send({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: f.custAId,
          station_id: f.hnId,
          equipment_status: 'IN_USE',
          ...seedPrices,
          bios_password: generatedBios,
        }),
    );
    expect(seedRes.status).toBe(201);
    const seededId = (seedRes.body as { id: number }).id;

    const [seededRow] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, seededId))
      .limit(1);
    expect(seededRow !== undefined && seededRow.bios_password_enc !== null).toBe(true);
    const initialBiosCipherHex = seededRow!.bios_password_enc!.toString('hex');

    // 1. Sensitive columns (both blank/null AND non-null values) -> 403 on dry_run=true and dry_run=false,
    //    with ZERO DB changes (no machines created/modified, 0 audit rows)
    const deniedFiles = [
      await buildXlsx(
        ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'sales_price'],
        [[textCell(`M-DENY-P0-${suffix}`), strCell('KH A'), strCell('HN'), strCell('I60XL'), null]],
      ),
      await buildXlsx(
        ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'sales_price'],
        [
          [
            textCell(serialNo),
            strCell('KH A'),
            strCell('HN'),
            strCell('I60XL'),
            { value: 999999, type: Number },
          ],
        ],
      ),
      await buildXlsx(
        ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'bios_password'],
        [[textCell(`M-DENY-B0-${suffix}`), strCell('KH A'), strCell('HN'), strCell('I60XL'), null]],
      ),
      await buildXlsx(
        ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'bios_password'],
        [
          [
            textCell(serialNo),
            strCell('KH A'),
            strCell('HN'),
            strCell('I60XL'),
            strCell(`deny-bios-${randomBytes(6).toString('base64url')}`),
          ],
        ],
      ),
    ];

    const snapshotBeforeDenies = await countRows(f.testApp);
    for (const buf of deniedFiles) {
      for (const dryRun of ['true', 'false']) {
        const res = await awaitSensitiveRequest(
          'APP import sensitive denied',
          postEquipmentImport(f.testApp, appAdmin, buf, {
            mode: 'VALID_ONLY',
            dry_run: dryRun,
            ...(reqHdr !== undefined ? { clientHeader: reqHdr } : {}),
          }),
        );
        expect(res.status).toBe(403);
        expect((res.body as { code?: unknown }).code === 'FORBIDDEN').toBe(true);
      }
    }
    expect(sameSnapshotValue(await countRows(f.testApp), snapshotBeforeDenies)).toBe(true);

    // 2. Non-sensitive import from APP updates model, records audit source='APP',
    //    and preserves EXACT all 4 prices + exact BIOS ciphertext and decrypted plaintext
    const fileUpdateNonSens = await buildXlsx(
      ['serial_no', 'customer_name', 'station_name', 'equipment_type', 'model'],
      [
        [
          textCell(serialNo),
          strCell('KH A'),
          strCell('HN'),
          strCell('I60XL'),
          strCell(`AppModel-${suffix}`),
        ],
      ],
    );
    const maxBeforeAppImp = await getMaxAuditId(f.testApp);
    const appUpdateRes = await awaitSensitiveRequest(
      'APP non-sensitive real import',
      postEquipmentImport(f.testApp, appAdmin, fileUpdateNonSens, {
        mode: 'VALID_ONLY',
        dry_run: 'false',
        ...(reqHdr !== undefined ? { clientHeader: reqHdr } : {}),
      }),
    );
    expect(appUpdateRes.status).toBe(200);
    expect((appUpdateRes.body as ImportResult).updated).toBe(1);

    const appImpAudits = await f.testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeAppImp));
    expect(appImpAudits.length).toBeGreaterThan(0);
    expect(appImpAudits.every((r) => r.source === 'APP')).toBe(true);

    const [preservedRow] = await f.testApp.db
      .select()
      .from(equipment)
      .where(eq(equipment.id, seededId))
      .limit(1);
    const preservedMatches =
      preservedRow !== undefined &&
      preservedRow.model === `AppModel-${suffix}` &&
      preservedRow.list_price === seedPrices.list_price &&
      preservedRow.sales_price === seedPrices.sales_price &&
      preservedRow.settlement_price === seedPrices.settlement_price &&
      preservedRow.cost_price === seedPrices.cost_price &&
      preservedRow.bios_password_enc?.toString('hex') === initialBiosCipherHex;
    expect(preservedMatches).toBe(true);

    const biosAfterImp = await awaitSensitiveRequest(
      'WEB verify BIOS preserved after APP import',
      request(server)
        .get(`/api/v1/equipment/${seededId}/bios-password`)
        .set('Cookie', f.admin.cookie),
    );
    expect(biosAfterImp.status).toBe(200);
    expect((biosAfterImp.body as { bios_password?: unknown }).bios_password === generatedBios).toBe(
      true,
    );
  }

  it('việc 35 (APP -> opposite web header): APP ADMIN sending X-VPM-Client: web gets 403 on sensitive import columns (zero DB/audit writes) and preserves exact prices & BIOS when omitted (source=APP)', async () => {
    await verifyAppImportRestrictions('web', 'web-hdr');
  });

  it('việc 35 (APP -> omitted header): APP ADMIN omitting X-VPM-Client gets 403 on sensitive import columns (zero DB/audit writes) and preserves exact prices & BIOS when omitted (source=APP)', async () => {
    await verifyAppImportRestrictions(undefined, 'no-hdr');
  });
});
