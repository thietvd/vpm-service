import type { ImportResult } from '@vpm/shared';
import { asc, eq, gt, type Logger, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { parseAuditJson } from '../helpers/audit-json.js';
import { ApiError } from '../../src/common/errors.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts, customers } from '../../src/modules/m2-customers/schema.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';

const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

function textCell(
  v: string | null,
): { value: string; type: StringConstructor; format: '@' } | null {
  return v === null ? null : { value: v, type: String, format: '@' };
}

function strCell(v: string | null): { value: string; type: StringConstructor } | null {
  return v === null ? null : { value: v, type: String };
}

async function buildRawXlsx(rows: Row[]): Promise<Buffer> {
  return writeXlsxFile(rows).toBuffer();
}

async function getMaxAuditId(testApp: TestApp): Promise<number> {
  const [row] = await testApp.db
    .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
    .from(auditLog);
  return row?.maxId ?? 0;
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

function modulePayload(
  sparepart_code: string,
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    parent_id: null,
    sparepart_code,
    description: null,
    brand: null,
    model_type: null,
    serial_no: null,
    factory_serial_no: null,
    hardware_version: null,
    software_version: null,
    made_date: null,
    warranty_start: null,
    warranty_end: null,
    ticket_id: null,
    ...overrides,
  };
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

async function postModulesImport(
  testApp: TestApp,
  user: LoggedInTestUser,
  fileBuf: Buffer,
  mode: string,
  dryRun: string,
) {
  return request(testApp.app.getHttpServer())
    .post('/api/v1/equipment/import-modules')
    .set('Cookie', user.cookie)
    .set('X-CSRF-Token', user.csrfToken)
    .field('mode', mode)
    .field('dry_run', dryRun)
    .attach('file', fileBuf, 'modules.xlsx');
}

describe('M3 Equipment Modules Import (e2e)', { timeout: 30_000 }, () => {
  let activeApp: TestApp | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('enforces station scope & exact case-sensitive S/N match (indistinguishable REF_NOT_FOUND)', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'mod.scope.admin',
      full_name: 'Admin Mod Scope',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    await request(server)
      .post('/api/v1/roles')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        code: 'MOD_HN_MGR',
        name_vi: 'QL Module HN',
        name_en: 'Mod HN Manager',
        permissions: ['equipment.manage'],
      });
    const hnUser = await createAndLoginUser(testApp.db, server, {
      username: 'mod.scope.hn',
      full_name: 'HN Mod User',
      roleCodes: ['MOD_HN_MGR'],
      stationIds: [hn.id],
    });

    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH A', register_address: '10 Duong A' })
      .returning();

    const [eqM1] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M1',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
    const [eqX1] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'X1',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hcm.id,
      })
      .returning();
    await testApp.db
      .insert(equipmentModules)
      .values({ equipment_id: eqX1!.id, sparepart_code: 'OLD_X1' });
    void eqM1;

    const snapBeforeScope = await snapshotAllTables(testApp);
    const buf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('X1'), strCell('P1')],
      [textCell('X2'), strCell('P2')],
      [textCell('m1'), strCell('P3')],
    ]);

    let res!: request.Response;
    const executedSql = await captureTxSql(testApp, async () => {
      res = await postModulesImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
    });
    expect(res.status).toBe(200);
    // Item 1 & Item 5: real import sets timeouts and filters station_id INSIDE the FOR UPDATE ORDER BY id ASC query!
    expect(executedSql.some((q) => /SET LOCAL lock_timeout\s*=\s*'5s'/i.test(q))).toBe(true);
    expect(executedSql.some((q) => /SET LOCAL statement_timeout\s*=\s*'120s'/i.test(q))).toBe(true);
    expect(
      executedSql.some((q) =>
        /select\b[\s\S]*from\s+"equipment"[\s\S]*"equipment"\."station_id"\s+in\s*\([\s\S]*order by\s+"equipment"\."id"\s+asc[\s\S]*for update/i.test(
          q,
        ),
      ),
    ).toBe(true);
    const body = res.body as ImportResult;
    expect(body.total_rows).toBe(3);
    expect(body.valid_rows).toBe(0);
    expect(body.imported_rows).toBe(0);
    expect(body.created).toBe(0);
    expect(body.updated).toBe(0);
    expectSafeEqual(
      body.branches_created,
      [],
      'body.branches_created must match the expected value (value withheld)',
    );
    expectSafeEqual(
      body.warnings,
      [],
      'body.warnings must match the expected value (value withheld)',
    );
    expect(body.errors.length).toBe(3);
    // All three have identical code, column, and message (no scope leak)
    expectSafeMatch(
      body.errors[0],
      {
        row: 2,
        column: 'equipment_serial_no',
        code: 'REF_NOT_FOUND',
      },
      'body.errors[0] must match the expected value (value withheld)',
    );
    expectSafeMatch(
      body.errors[1],
      {
        row: 3,
        column: 'equipment_serial_no',
        code: 'REF_NOT_FOUND',
      },
      'body.errors[1] must match the expected value (value withheld)',
    );
    expectSafeMatch(
      body.errors[2],
      {
        row: 4,
        column: 'equipment_serial_no',
        code: 'REF_NOT_FOUND',
      },
      'body.errors[2] must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(body.errors[0]?.message, body.errors[1]?.message),
      'body.errors[0].message must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(body.errors[1]?.message, body.errors[2]?.message),
      'body.errors[1].message must match the expected value (value withheld)',
    );

    // X1 modules and all tables + audit_log untouched
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeScope,
      'out of scope module import must leave all tables unchanged',
    );
  });

  it('imports iService Export Modules Inquiry format (row 1 Model, 10 headers, row 3 data, serial_no & parent_id NULL)', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'mod.iservice.admin',
      full_name: 'Admin Mod iService',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH A', register_address: '10 Duong A' })
      .returning();
    const [eq00123] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: '00123',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
    const [eq123] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: '123',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();

    // Numeric 123 must trigger CELL_MUST_BE_TEXT and NOT match machine '123'
    const numBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [{ value: 123, type: Number }, textCell('P-NUM')],
    ]);
    const numRes = await postModulesImport(testApp, admin, numBuf, 'VALID_ONLY', 'false');
    expect(numRes.status).toBe(200);
    expectSafeEqual(
      (numRes.body as ImportResult).errors,
      [
        expect.objectContaining({
          row: 2,
          column: 'equipment_serial_no',
          code: 'CELL_MUST_BE_TEXT',
        }),
      ],
      'numRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await testApp.db
        .select()
        .from(equipmentModules)
        .where(eq(equipmentModules.equipment_id, eq123!.id)),
      [],
      'numeric cell module import must write no module',
    );

    const header10 = [
      'No.',
      'Equipment S/N',
      'Part No.',
      'Part Description',
      'Hardware Version',
      'Software Version',
      'Module Type',
      'EQUIPMENT_BRAND',
      'Installation Date',
      'Service Station',
    ].map((h) => strCell(h));

    const okBuf = await buildRawXlsx([
      [strCell('Model')],
      header10,
      [
        strCell('1'),
        textCell(" '00123 "),
        textCell(' 0012345'),
        strCell('D'),
        strCell('H1'),
        strCell('S2'),
        strCell('T3'),
        strCell('B'),
        strCell('2026-01-01'),
        strCell('HN'),
      ],
    ]);

    const auditBeforeOk = await getMaxAuditId(testApp);
    const res = await postModulesImport(testApp, admin, okBuf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    expectSafeEqual(
      res.body,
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
      'res body must equal the expected value (body withheld)',
    );

    const mods = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq00123!.id));
    expect(mods.length).toBe(1);
    expectSafeMatch(
      mods[0],
      {
        equipment_id: eq00123!.id,
        parent_id: null,
        sparepart_code: '0012345',
        description: 'D',
        brand: 'B',
        model_type: 'T3',
        serial_no: null,
        hardware_version: 'H1',
        software_version: 'S2',
        ticket_id: null,
      },
      'mods[0] must match the expected value (value withheld)',
    );
    // Item 3: full 5-field audit_log assertion for iService module import
    const expectedOkPayload = modulePayload('0012345', {
      description: 'D',
      brand: 'B',
      model_type: 'T3',
      hardware_version: 'H1',
      software_version: 'S2',
    });
    expectSafeEqual(
      (await getAuditAfter(testApp, auditBeforeOk)).map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq00123!.id),
          field: 'module',
          old_value: null,
          new_value: expectedOkPayload,
        },
      ],
      'iService module import must emit expected equipment_module audit row',
    );

    // Change S/N to X2 -> REF_NOT_FOUND at row: 3, column: 'equipment_serial_no'
    const badBuf = await buildRawXlsx([
      [strCell('Model')],
      header10,
      [
        strCell('1'),
        textCell('X2'),
        textCell('0012345'),
        strCell('D'),
        strCell('H1'),
        strCell('S2'),
        strCell('T3'),
        strCell('B'),
        strCell('2026-01-01'),
        strCell('HN'),
      ],
    ]);
    const badRes = await postModulesImport(testApp, admin, badBuf, 'VALID_ONLY', 'false');
    expect(badRes.status).toBe(200);
    expectSafeEqual(
      (badRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 3, column: 'equipment_serial_no', code: 'REF_NOT_FOUND' })],
      'badRes body must equal the expected value (body withheld)',
    );

    // Item 9 (Astra 7): uniform 1,000-char limit for all module text fields (800 OK, 1,001 -> VALIDATION_FAILED)
    const long800 = 'M'.repeat(800);
    const long1001 = 'Z'.repeat(1001);
    const longModBuf = await buildRawXlsx([
      [
        strCell('equipment_serial_no'),
        strCell('sparepart_code'),
        strCell('description'),
        strCell('brand'),
        strCell('hardware_version'),
      ],
      [textCell('00123'), textCell(long800), strCell(long800), strCell(long800), strCell(long800)],
    ]);
    const auditBeforeLong = await getMaxAuditId(testApp);
    const longModRes = await postModulesImport(testApp, admin, longModBuf, 'VALID_ONLY', 'false');
    expect(longModRes.status).toBe(200);
    expectSafeMatch(
      longModRes.body,
      { imported_rows: 1, created: 1, errors: [] },
      'longModRes body must match the expected value (body withheld)',
    );
    // Item 3: full 5-field audit_log assertion (remove 0012345 + add long800)
    expectSafeEqual(
      (await getAuditAfter(testApp, auditBeforeLong)).map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq00123!.id),
          field: 'module',
          old_value: expectedOkPayload,
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq00123!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload(long800, {
            description: long800,
            brand: long800,
            hardware_version: long800,
          }),
        },
      ],
      '800-char module replacement must audit old removal and new addition',
    );

    const tooLongModBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code'), strCell('description')],
      [textCell('00123'), textCell('P-OK'), strCell(long1001)],
    ]);
    const tooLongModRes = await postModulesImport(
      testApp,
      admin,
      tooLongModBuf,
      'VALID_ONLY',
      'false',
    );
    expect(tooLongModRes.status).toBe(200);
    expectSafeEqual(
      (tooLongModRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 2, column: 'description', code: 'VALIDATION_FAILED' })],
      'tooLongModRes body must equal the expected value (body withheld)',
    );

    // Item 10 (Astra 4): "' 'SN01" still starts with "'" after normalizeText -> VALIDATION_FAILED (no lookup)
    const leadingQuoteModBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell("' 'SN01"), textCell('P-Q')],
    ]);
    const quoteModRes = await postModulesImport(
      testApp,
      admin,
      leadingQuoteModBuf,
      'VALID_ONLY',
      'false',
    );
    expect(quoteModRes.status).toBe(200);
    expectSafeEqual(
      (quoteModRes.body as ImportResult).errors,
      [
        expect.objectContaining({
          row: 2,
          column: 'equipment_serial_no',
          code: 'VALIDATION_FAILED',
        }),
      ],
      'quoteModRes body must equal the expected value (body withheld)',
    );
  });

  it('replaces all modules per equipment, writes exact remove/add audit_log rows, supports >50 modules, and skips whole equipment on VALID_ONLY errors', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'mod.replace.admin',
      full_name: 'Admin Mod Replace',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH A', register_address: '10 Duong A' })
      .returning();

    const [eq1] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M1',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
    const [eq2] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M2',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();

    await testApp.db.insert(equipmentModules).values([
      { equipment_id: eq1!.id, sparepart_code: 'P0' },
      { equipment_id: eq2!.id, sparepart_code: 'P0' },
    ]);

    // 1. Replace P0 on M1 with P1, P2, P3 (null module serial) -> 3/3/0
    const auditBefore1 = await getMaxAuditId(testApp);
    const buf1 = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code'), strCell('serial_no')],
      [textCell('M1'), textCell('P1'), null],
      [textCell('M1'), textCell('P2'), null],
      [textCell('M1'), textCell('P3'), null],
    ]);
    const res1 = await postModulesImport(testApp, admin, buf1, 'VALID_ONLY', 'false');
    expect(res1.status).toBe(200);
    expectSafeEqual(
      res1.body,
      {
        total_rows: 3,
        valid_rows: 3,
        imported_rows: 3,
        created: 3,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'res1 body must equal the expected value (body withheld)',
    );

    const m1Mods1 = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id))
      .orderBy(asc(equipmentModules.id));
    expectSafeEqual(
      m1Mods1.map((m) => ({ code: m.sparepart_code, sn: m.serial_no, parent: m.parent_id })),
      [
        { code: 'P1', sn: null, parent: null },
        { code: 'P2', sn: null, parent: null },
        { code: 'P3', sn: null, parent: null },
      ],
      'm1Mods1.map m must match the expected value (value withheld)',
    );
    // Item 12: exact full audit_log array (1 remove P0 + 3 adds P1, P2, P3, full 13-key JSON payload)
    const audit1 = await getAuditAfter(testApp, auditBefore1);
    expectSafeEqual(
      audit1.map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: modulePayload('P0'),
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload('P1'),
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload('P2'),
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload('P3'),
        },
      ],
      'replacing P0 with P1..P3 must audit 1 removal and 3 additions',
    );

    // 2. Replace P1, P2, P3 with P4 -> exact 3 remove rows + 1 add row in audit_log AND direct DB check
    const auditBefore2 = await getMaxAuditId(testApp);
    const buf2 = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M1'), textCell('P4')],
    ]);
    const res2 = await postModulesImport(testApp, admin, buf2, 'VALID_ONLY', 'false');
    expect(res2.status).toBe(200);
    expectSafeEqual(
      res2.body,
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
      'res2 body must equal the expected value (body withheld)',
    );

    // Item 14: directly query equipment_module after P4 import
    const m1ModsAfterP4 = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id))
      .orderBy(asc(equipmentModules.id));
    expectSafeEqual(
      m1ModsAfterP4.map((m) => m.sparepart_code),
      ['P4'],
      'm1ModsAfterP4.map m must match the expected value (value withheld)',
    );

    // Item 12: exact full audit_log array with full 13-key JSON payload
    const audit2 = await getAuditAfter(testApp, auditBefore2);
    expectSafeEqual(
      audit2.map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: modulePayload('P1'),
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: modulePayload('P2'),
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: modulePayload('P3'),
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload('P4'),
        },
      ],
      'replacing P1..P3 with P4 must audit 3 removals and 1 addition',
    );

    // 3. 51 modules (P01..P51): dry_run writes nothing across all tables, real import writes exact P01..P51
    const expected51Codes = Array.from(
      { length: 51 },
      (_, i) => `P${String(i + 1).padStart(2, '0')}`,
    );
    const rows51: Row[] = expected51Codes.map((code) => [textCell('M1'), textCell(code)]);
    const buf51 = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      ...rows51,
    ]);
    const snapBefore51Dry = await snapshotAllTables(testApp);

    const dry51 = await postModulesImport(testApp, admin, buf51, 'VALID_ONLY', 'true');
    expect(dry51.status).toBe(200);
    expectSafeEqual(
      dry51.body,
      {
        total_rows: 51,
        valid_rows: 51,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'dry51 body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBefore51Dry,
      'module import dry run must leave all tables unchanged',
    );
    expectSafeEqual(
      (
        await testApp.db
          .select()
          .from(equipmentModules)
          .where(eq(equipmentModules.equipment_id, eq1!.id))
      ).map((m) => m.sparepart_code),
      ['P4'],
      'await testApp.db .select .from equipmentModules .where eq eq must match the expected value (value withheld)',
    );

    const auditBefore51Real = await getMaxAuditId(testApp);
    const real51 = await postModulesImport(testApp, admin, buf51, 'VALID_ONLY', 'false');
    expect(real51.status).toBe(200);
    expectSafeEqual(
      real51.body,
      {
        total_rows: 51,
        valid_rows: 51,
        imported_rows: 51,
        created: 51,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'real51 body must equal the expected value (body withheld)',
    );
    const m1Mods51 = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id))
      .orderBy(asc(equipmentModules.id));
    expectSafeEqual(
      m1Mods51.map((m) => m.sparepart_code),
      expected51Codes,
      'm1Mods51.map m must match the expected value (value withheld)',
    );
    // Item 3: full 5-field audit_log assertion generated from input (remove P4 + add P01..P51 in exact order)
    expectSafeEqual(
      (await getAuditAfter(testApp, auditBefore51Real)).map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: modulePayload('P4'),
          new_value: null,
        },
        ...expected51Codes.map((code) => ({
          entity: 'equipment_module',
          entity_id: String(eq1!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload(code),
        })),
      ],
      '51-module import must audit P4 removal and P01..P51 additions in order',
    );

    // Reset M1 and M2 to P0 for error grouping tests
    await testApp.db.delete(equipmentModules).where(eq(equipmentModules.equipment_id, eq1!.id));
    await testApp.db
      .insert(equipmentModules)
      .values({ equipment_id: eq1!.id, sparepart_code: 'P0' });

    // 4. All rows of M1 have errors (empty sparepart_code & numeric 123) -> NO EQUIPMENT_HAS_ERRORS added!
    const allBadBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M1'), null],
      [textCell('M1'), { value: 123, type: Number }],
    ]);
    const auditBeforeAllBad = await getMaxAuditId(testApp);
    const resAllBad = await postModulesImport(testApp, admin, allBadBuf, 'VALID_ONLY', 'false');
    expect(resAllBad.status).toBe(200);
    expectSafeEqual(
      resAllBad.body,
      {
        total_rows: 2,
        valid_rows: 0,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [
          expect.objectContaining({ row: 2, column: 'sparepart_code', code: 'VALIDATION_FAILED' }),
          expect.objectContaining({ row: 3, column: 'sparepart_code', code: 'CELL_MUST_BE_TEXT' }),
        ],
        warnings: [],
      },
      'resAllBad body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await getAuditAfter(testApp, auditBeforeAllBad),
      [],
      'all-invalid module import must not add an audit row',
    );

    // 5. Mixed: M1 row 2 valid (P1), row 3 empty sparepart_code; M2 row 4 valid (P2)
    const mixedBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M1'), textCell('P1')],
      [textCell('M1'), null],
      [textCell('M2'), textCell('P2')],
    ]);

    // ALL_OR_NOTHING -> only row 3 errors, valid_rows = 2, imported_rows = 0, both keep P0, 0 writes across all tables
    const snapBeforeAon = await snapshotAllTables(testApp);
    const resAon = await postModulesImport(testApp, admin, mixedBuf, 'ALL_OR_NOTHING', 'false');
    expect(resAon.status).toBe(200);
    expectSafeEqual(
      resAon.body,
      {
        total_rows: 3,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [
          expect.objectContaining({ row: 3, column: 'sparepart_code', code: 'VALIDATION_FAILED' }),
        ],
        warnings: [],
      },
      'resAon body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeAon,
      'all-or-nothing module import must leave all tables unchanged',
    );

    // VALID_ONLY -> row 2 gets EQUIPMENT_HAS_ERRORS (column: null), row 3 VALIDATION_FAILED, M1 keeps P0, M2 gets P2
    const auditBeforeVo = await getMaxAuditId(testApp);
    const resVo = await postModulesImport(testApp, admin, mixedBuf, 'VALID_ONLY', 'false');
    expect(resVo.status).toBe(200);
    expectSafeEqual(
      resVo.body,
      {
        total_rows: 3,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [],
        errors: [
          expect.objectContaining({ row: 2, column: null, code: 'EQUIPMENT_HAS_ERRORS' }),
          expect.objectContaining({ row: 3, column: 'sparepart_code', code: 'VALIDATION_FAILED' }),
        ],
        warnings: [],
      },
      'resVo body must equal the expected value (body withheld)',
    );

    const m1Final = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id));
    const m2Final = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq2!.id));
    expectSafeEqual(
      m1Final.map((m) => m.sparepart_code),
      ['P0'],
      'm1Final.map m must match the expected value (value withheld)',
    );
    expectSafeEqual(
      m2Final.map((m) => m.sparepart_code),
      ['P2'],
      'm2Final.map m must match the expected value (value withheld)',
    );
    // Item 12: exact full audit_log array with 13-key JSON payload (only M2 P0 removal + P2 addition, M1 untouched)
    expectSafeEqual(
      (await getAuditAfter(testApp, auditBeforeVo)).map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        old_value: a.old_value !== null ? parseAuditJson(a.old_value) : null,
        new_value: a.new_value !== null ? parseAuditJson(a.new_value) : null,
      })),
      [
        {
          entity: 'equipment_module',
          entity_id: String(eq2!.id),
          field: 'module',
          old_value: modulePayload('P0'),
          new_value: null,
        },
        {
          entity: 'equipment_module',
          entity_id: String(eq2!.id),
          field: 'module',
          old_value: null,
          new_value: modulePayload('P2'),
        },
      ],
      'VALID_ONLY mixed import must audit only M2 P0 removal and P2 addition',
    );
  });

  it('rolls back entire transaction across all tables on 500 error or unexpected write-phase ApiError (Item 14)', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'mod.rollback.admin',
      full_name: 'Admin Mod Rollback',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH ModRb', register_address: '10 Duong M' })
      .returning();
    const [eq1] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M-RB1',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
    const [eq2] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M-RB2',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
    await testApp.db.insert(equipmentModules).values([
      { equipment_id: eq1!.id, sparepart_code: 'OLD-1' },
      { equipment_id: eq2!.id, sparepart_code: 'OLD-2' },
    ]);

    const buf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M-RB1'), textCell('NEW-1')],
      [textCell('M-RB2'), textCell('NEW-2')],
    ]);

    const auditService = testApp.app.get(AuditService);
    const origAuditWrite = auditService.write.bind(auditService);
    const baseline = await snapshotAllTables(testApp);

    // 1. Plain Error on 2nd equipment audit write after 1st equipment replaced + audited -> full rollback!
    let callCount = 0;
    const spy = vi.spyOn(auditService, 'write').mockImplementation(async (...args) => {
      callCount += 1;
      if (callCount === 2) {
        throw new Error('Simulated crash during 2nd equipment module audit');
      }
      return origAuditWrite(...args);
    });
    const resErr = await postModulesImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(resErr.status).toBe(500);
    expectSafe(
      Object.is((resErr.body as { code: string }).code, 'INTERNAL_ERROR'),
      'resErr.body.code must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      baseline,
      'module import failing on insert must roll back all tables',
    );
    expectSafeEqual(
      (
        await testApp.db
          .select()
          .from(equipmentModules)
          .where(eq(equipmentModules.equipment_id, eq1!.id))
      ).map((m) => m.sparepart_code),
      ['OLD-1'],
      'await testApp.db .select .from equipmentModules .where eq eq must match the expected value (value withheld)',
    );
    expectSafeEqual(
      (
        await testApp.db
          .select()
          .from(equipmentModules)
          .where(eq(equipmentModules.equipment_id, eq2!.id))
      ).map((m) => m.sparepart_code),
      ['OLD-2'],
      'await testApp.db .select .from equipmentModules .where eq eq must match the expected value (value withheld)',
    );

    // 2. Unexpected write-phase ApiError(422) -> 500 INTERNAL_ERROR + full rollback!
    callCount = 0;
    spy.mockImplementation(async (...args) => {
      callCount += 1;
      if (callCount === 2) {
        throw new ApiError(422, 'VALIDATION_FAILED', 'Unexpected module write ApiError');
      }
      return origAuditWrite(...args);
    });
    const resApiErr = await postModulesImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(resApiErr.status).toBe(500);
    expectSafe(
      Object.is((resApiErr.body as { code: string }).code, 'INTERNAL_ERROR'),
      'resApiErr.body.code must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      baseline,
      'module import failing on audit must roll back all tables',
    );
    expectSafeEqual(
      (
        await testApp.db
          .select()
          .from(equipmentModules)
          .where(eq(equipmentModules.equipment_id, eq1!.id))
      ).map((m) => m.sparepart_code),
      ['OLD-1'],
      'await testApp.db .select .from equipmentModules .where eq eq must match the expected value (value withheld)',
    );

    spy.mockRestore();
  });

  it(
    'batches module inserts and audit_log writes for 4,000 modules on 1 equipment (exceeding PG 65,535 bind param limit if unbatched)',
    { timeout: 60_000 },
    async () => {
      const testApp = await createTestApp();
      activeApp = testApp;
      const server = testApp.app.getHttpServer();

      const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
      const admin = await createAndLoginUser(testApp.db, server, {
        username: 'mod.batch4k.admin',
        full_name: 'Admin Mod 4k',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
      const [cust] = await testApp.db
        .insert(customers)
        .values({ name: 'KH Batch', register_address: '10 Duong B' })
        .returning();
      const [eqBig] = await testApp.db
        .insert(equipment)
        .values({
          serial_no: 'M-4K',
          equipment_type: 'I60XL',
          customer_id: cust!.id,
          station_id: hn.id,
        })
        .returning();

      const expected4kCodes = Array.from(
        { length: 4_000 },
        (_, i) => `SP-${String(i + 1).padStart(4, '0')}`,
      );
      const rows4k: Row[] = expected4kCodes.map((code) => [textCell('M-4K'), textCell(code)]);
      const buf4k = await buildRawXlsx([
        [strCell('equipment_serial_no'), strCell('sparepart_code')],
        ...rows4k,
      ]);

      const auditBefore = await getMaxAuditId(testApp);
      const res = await postModulesImport(testApp, admin, buf4k, 'VALID_ONLY', 'false');
      expect(res.status).toBe(200);
      expectSafeEqual(
        res.body,
        {
          total_rows: 4_000,
          valid_rows: 4_000,
          imported_rows: 4_000,
          created: 4_000,
          updated: 0,
          branches_created: [],
          errors: [],
          warnings: [],
        },
        'res body must equal the expected value (body withheld)',
      );

      const inserted4k = await testApp.db
        .select({ sparepart_code: equipmentModules.sparepart_code })
        .from(equipmentModules)
        .where(eq(equipmentModules.equipment_id, eqBig!.id))
        .orderBy(asc(equipmentModules.id));
      expectSafeEqual(
        inserted4k.map((m) => m.sparepart_code),
        expected4kCodes,
        'inserted4k.map m must match the expected value (value withheld)',
      );

      // Item 3: compare full 4,000-row 5-field audit_log array in exact order across all batches!
      const audit4k = await getAuditAfter(testApp, auditBefore);
      expectSafeEqual(
        audit4k,
        expected4kCodes.map((code) => ({
          entity: 'equipment_module',
          entity_id: String(eqBig!.id),
          field: 'module',
          old_value: null,
          new_value: JSON.stringify(modulePayload(code)),
        })),
        '4,000-module import must audit all 4,000 rows in order',
      );
    },
  );

  describe.skipIf(!HAS_POSTGRES)(
    'Postgres lock isolation for out-of-scope equipment (Item 1)',
    { timeout: 15_000 },
    () => {
      it('returns REF_NOT_FOUND immediately without waiting when out-of-scope HCM equipment is locked FOR UPDATE', async () => {
        const testApp = await createTestApp();
        activeApp = testApp;
        const server = testApp.app.getHttpServer();

        const hn = await insertTestStation(testApp.db, { name: 'HN LockMod', type: 'OPT' });
        const hcm = await insertTestStation(testApp.db, { name: 'HCM LockMod', type: 'OPT' });
        const admin = await createAndLoginUser(testApp.db, server, {
          username: 'mod.lock.admin',
          full_name: 'Admin Mod Lock',
          all_stations: true,
          roleCodes: ['ADMIN'],
        });
        await request(server)
          .post('/api/v1/roles')
          .set('Cookie', admin.cookie)
          .set('X-CSRF-Token', admin.csrfToken)
          .send({
            code: 'MOD_LOCK_HN',
            name_vi: 'QL Module HN Lock',
            name_en: 'Mod HN Lock Manager',
            permissions: ['equipment.manage'],
          });
        const hnUser = await createAndLoginUser(testApp.db, server, {
          username: 'mod.lock.hn',
          full_name: 'HN Mod Lock User',
          roleCodes: ['MOD_LOCK_HN'],
          stationIds: [hn.id],
        });

        const [cust] = await testApp.db
          .insert(customers)
          .values({ name: 'KH LockMod', register_address: '10 Duong L' })
          .returning();
        const [eqHcm] = await testApp.db
          .insert(equipment)
          .values({
            serial_no: 'LOCK-HCM-MOD',
            equipment_type: 'I60XL',
            customer_id: cust!.id,
            station_id: hcm.id,
          })
          .returning();

        const lockAcquired = Promise.withResolvers<void>();
        const releaseBlocker = Promise.withResolvers<void>();
        const blocker = testApp.db.transaction(async (tx) => {
          await tx.select().from(equipment).where(eq(equipment.id, eqHcm!.id)).for('update');
          lockAcquired.resolve();
          await releaseBlocker.promise;
        });

        await lockAcquired.promise;
        try {
          const buf = await buildRawXlsx([
            [strCell('equipment_serial_no'), strCell('sparepart_code')],
            [textCell('LOCK-HCM-MOD'), textCell('P-LOCK')],
          ]);
          const startedAt = Date.now();
          const res = await postModulesImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
          const elapsedMs = Date.now() - startedAt;

          // Must return 200 REF_NOT_FOUND immediately (NOT 429 LOCK_TIMEOUT, NOT waiting on blocker!)
          expect(res.status).toBe(200);
          expect(elapsedMs).toBeLessThan(3_000);
          expectSafeEqual(
            (res.body as ImportResult).errors,
            [
              expect.objectContaining({
                row: 2,
                column: 'equipment_serial_no',
                code: 'REF_NOT_FOUND',
              }),
            ],
            'res body must equal the expected value (body withheld)',
          );
        } finally {
          releaseBlocker.resolve();
          await blocker;
        }
      });
    },
  );
});
