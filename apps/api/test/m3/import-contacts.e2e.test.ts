import type { ImportResult } from '@vpm/shared';
import { asc, eq, gt, type Logger, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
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
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

function textCell(
  v: string | null,
): { value: string; type: StringConstructor; format: '@' } | null {
  return v === null ? null : { value: v, type: String, format: '@' };
}

function strCell(v: string | null): { value: string; type: StringConstructor } | null {
  return v === null ? null : { value: v, type: String };
}

async function buildXlsx(headers: string[], dataRows: Row[]): Promise<Buffer> {
  return writeXlsxFile([headers.map((h) => strCell(h)), ...dataRows]).toBuffer();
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

async function postContactsImport(
  testApp: TestApp,
  user: LoggedInTestUser,
  fileBuf: Buffer,
  mode: string,
  dryRun: string,
) {
  return request(testApp.app.getHttpServer())
    .post('/api/v1/equipment/import-contacts')
    .set('Cookie', user.cookie)
    .set('X-CSRF-Token', user.csrfToken)
    .field('mode', mode)
    .field('dry_run', dryRun)
    .attach('file', fileBuf, 'contacts.xlsx');
}

describe('M3 Equipment Contacts Import (e2e)', { timeout: 30_000 }, () => {
  let activeApp: TestApp | null = null;

  afterEach(async () => {
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  it('enforces station scope & exact case-sensitive S/N match without leaking scope or creating contacts', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'ct.scope.admin',
      full_name: 'Admin Ct Scope',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    await request(server)
      .post('/api/v1/roles')
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        code: 'CT_HN_MGR',
        name_vi: 'QL Liên hệ HN',
        name_en: 'Contact HN Manager',
        permissions: ['equipment.manage'],
      });
    const hnUser = await createAndLoginUser(testApp.db, server, {
      username: 'ct.scope.hn',
      full_name: 'HN Contact User',
      roleCodes: ['CT_HN_MGR'],
      stationIds: [hn.id],
    });

    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH A', register_address: '10 Duong A' })
      .returning();
    await testApp.db.insert(equipment).values([
      { serial_no: 'M1', equipment_type: 'I60XL', customer_id: cust!.id, station_id: hn.id },
      { serial_no: 'X1', equipment_type: 'I60XL', customer_id: cust!.id, station_id: hcm.id },
    ]);

    const snapBeforeScope = await snapshotAllTables(testApp);
    const buf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('X1'), strCell('New X1'), strCell('MALE'), strCell('0900000101')],
        [textCell('X2'), strCell('New X2'), strCell('MALE'), strCell('0900000102')],
        [textCell('m1'), strCell('New m1'), strCell('MALE'), strCell('0900000103')],
      ],
    );

    let res!: request.Response;
    const executedSql = await captureTxSql(testApp, async () => {
      res = await postContactsImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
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
    expect(body.valid_rows).toBe(0);
    expect(body.imported_rows).toBe(0);
    expect(body.created).toBe(0);
    expect(body.updated).toBe(0);
    expect(body.errors.length).toBe(3);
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

    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeScope,
      'out of scope contact import must leave all tables unchanged',
    );
  });

  it('nhận cột giới tính bằng mã, nhãn tiếng Việt và nhãn tiếng Anh, giá trị lạ vẫn báo lỗi dòng', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();
    const station = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'ct.gender.admin',
      full_name: 'Admin Ct Gender',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH G', register_address: '10 Duong G' })
      .returning();
    await testApp.db.insert(equipment).values({
      serial_no: 'G1',
      equipment_type: 'I60XL',
      customer_id: cust!.id,
      station_id: station.id,
    });

    const accepted = [
      ['Nam', 'MALE'],
      ['Nữ', 'FEMALE'],
      [' nam ', 'MALE'],
      ['NỮ', 'FEMALE'],
      // Tệp lưu từ máy Mac tách dấu khỏi chữ.
      ['Nữ'.normalize('NFD'), 'FEMALE'],
      ['Male', 'MALE'],
      ['FEMALE', 'FEMALE'],
    ] as const;
    const rejected = ['Nu', 'Khác'];
    const buf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [...accepted.map(([raw]) => raw), ...rejected].map((raw, index) => [
        textCell('G1'),
        strCell(`Người ${index}`),
        strCell(raw),
        strCell(`090000020${index}`),
      ]),
    );

    const res = await postContactsImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    const body = res.body as ImportResult;
    expectSafeEqual(
      body.errors.map(({ row, column }) => [row, column]),
      [
        [accepted.length + 2, 'gender'],
        [accepted.length + 3, 'gender'],
      ],
      'body.errors.map row column [row column] must match the expected value (value withheld)',
    );
    const saved = await testApp.db
      .select({ gender: contacts.gender })
      .from(contacts)
      .orderBy(asc(contacts.name));
    expectSafeEqual(
      saved.map(({ gender }) => gender),
      accepted.map(([, code]) => code),
      'saved.map gender gender must match the expected value (value withheld)',
    );
  });

  it('reuses matching contact by normalized name + digitsOnly phone, creates missing, preserves old links, rejects missing mobile_phone and REF_AMBIGUOUS', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'ct.imp.admin',
      full_name: 'Admin Ct Imp',
      all_stations: true,
      roleCodes: ['ADMIN'],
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

    const [c0] = await awaitSensitiveDb(
      'insert existing contact C0',
      testApp.db
        .insert(contacts)
        .values({ customer_id: cust!.id, name: 'C0', gender: 'MALE', mobile_phone: '0900000100' })
        .returning(),
    );
    const [c1] = await awaitSensitiveDb(
      'insert existing contact C1',
      testApp.db
        .insert(contacts)
        .values({ customer_id: cust!.id, name: 'C1', gender: 'MALE', mobile_phone: '0900 000 123' })
        .returning(),
    );
    await testApp.db
      .insert(equipmentContacts)
      .values({ equipment_id: eqM1!.id, contact_id: c0!.id });

    // 1. Dry-run and real import of C1 (existing) + C2 (new)
    const buf1 = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('M1'), strCell('C1'), strCell('MALE'), strCell('0900000123')],
        [textCell('M1'), strCell('C2'), strCell('MALE'), strCell('0900000124')],
      ],
    );
    const snapBeforeDry = await snapshotAllTables(testApp);
    const dryRes = await postContactsImport(testApp, admin, buf1, 'VALID_ONLY', 'true');
    expect(dryRes.status).toBe(200);
    expectSafeEqual(
      dryRes.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 0,
        created: 0,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'dryRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeDry,
      'contact import dry run must leave all tables unchanged',
    );

    const auditBeforeReal = await getMaxAuditId(testApp);
    const realRes = await postContactsImport(testApp, admin, buf1, 'VALID_ONLY', 'false');
    expect(realRes.status).toBe(200);
    expectSafeEqual(
      realRes.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 1,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'realRes body must equal the expected value (body withheld)',
    );

    const allContacts = await testApp.db.select().from(contacts).orderBy(asc(contacts.id));
    expectSafeEqual(
      allContacts.map((c) => c.name),
      ['C0', 'C1', 'C2'],
      'allContacts.map c must match the expected value (value withheld)',
    );
    const c2 = allContacts[2]!;

    const linked = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, eqM1!.id))
      .orderBy(asc(equipmentContacts.contact_id));
    expectSafeEqual(
      linked.map((l) => l.contact_id),
      [c0!.id, c1!.id, c2.id],
      'linked.map l must match the expected value (value withheld)',
    );

    // Trap 1: exact audit_log check (new contact C2 fields + batched equipment_contact links for C1 & C2)
    const auditReal = await getAuditAfter(testApp, auditBeforeReal);
    expectSafeEqual(
      auditReal,
      [
        {
          entity: 'contact',
          entity_id: String(c2.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(cust!.id),
        },
        {
          entity: 'contact',
          entity_id: String(c2.id),
          field: 'name',
          old_value: null,
          new_value: 'C2',
        },
        {
          entity: 'contact',
          entity_id: String(c2.id),
          field: 'gender',
          old_value: null,
          new_value: 'MALE',
        },
        {
          entity: 'contact',
          entity_id: String(c2.id),
          field: 'mobile_phone',
          old_value: null,
          new_value: '0900000124',
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqM1!.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(c1!.id),
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqM1!.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(c2.id),
        },
      ],
      'contact import must audit new contact C2 and equipment_contact links',
    );

    // 2. Missing mobile_phone -> VALIDATION_FAILED at mobile_phone, nothing created/linked
    const auditBeforeBad = await getMaxAuditId(testApp);
    const badPhoneBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell('M1'), strCell('C3'), strCell('MALE'), null]],
    );
    const badRes = await postContactsImport(testApp, admin, badPhoneBuf, 'VALID_ONLY', 'false');
    expect(badRes.status).toBe(200);
    expectSafeEqual(
      (badRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 2, column: 'mobile_phone', code: 'VALIDATION_FAILED' })],
      'badRes body must equal the expected value (body withheld)',
    );
    expectSafe(
      (await testApp.db.select().from(contacts)).length === 3,
      'invalid contact import must not add a contact',
    );
    expectSafeEqual(
      await getAuditAfter(testApp, auditBeforeBad),
      [],
      'invalid contact import must not add an audit row',
    );

    // 3a. Item 7 (plan exact data): 2 contacts BOTH named 'C1' with phone '0900000123' under same customer -> REF_AMBIGUOUS at name
    await awaitSensitiveDb(
      'insert exact ambiguous contact',
      testApp.db.insert(contacts).values({
        customer_id: cust!.id,
        name: 'C1',
        gender: 'FEMALE',
        mobile_phone: '0900000123',
      }),
    );
    const snapBeforeExactAmbig = await snapshotAllTables(testApp);
    const exactAmbigBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell('M1'), strCell('C1'), strCell('MALE'), strCell('0900000123')]],
    );
    const exactAmbigRes = await postContactsImport(
      testApp,
      admin,
      exactAmbigBuf,
      'VALID_ONLY',
      'false',
    );
    expect(exactAmbigRes.status).toBe(200);
    expectSafeEqual(
      (exactAmbigRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 2, column: 'name', code: 'REF_AMBIGUOUS' })],
      'exactAmbigRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeExactAmbig,
      'ambiguous contact import must leave all tables unchanged',
    );

    // 3b. Case-insensitive + formatted-phone ambiguous contacts ('C-Case' vs 'c-case' with same digits) -> REF_AMBIGUOUS at name
    await awaitSensitiveDb(
      'insert case ambiguous contacts',
      testApp.db.insert(contacts).values([
        { customer_id: cust!.id, name: 'C-Case', gender: 'MALE', mobile_phone: '0900 000 125' },
        { customer_id: cust!.id, name: 'c-case', gender: 'FEMALE', mobile_phone: '0900-000-125' },
      ]),
    );
    const snapBeforeCaseAmbig = await snapshotAllTables(testApp);
    const caseAmbigBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell('M1'), strCell('C-Case'), strCell('MALE'), strCell('0900000125')]],
    );
    const caseAmbigRes = await postContactsImport(
      testApp,
      admin,
      caseAmbigBuf,
      'VALID_ONLY',
      'false',
    );
    expect(caseAmbigRes.status).toBe(200);
    expectSafeEqual(
      (caseAmbigRes.body as ImportResult).errors,
      [expect.objectContaining({ row: 2, column: 'name', code: 'REF_AMBIGUOUS' })],
      'caseAmbigRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeCaseAmbig,
      'case-ambiguous contact import must leave all tables unchanged',
    );

    // 4. Item 6: BOTH '123' and '00123' exist -> numeric 123 fails CELL_MUST_BE_TEXT (links to neither);
    //    text "00123" and "  ''00123 " link ONLY to '00123' (leaving '123' untouched)
    const [eq123] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: '123',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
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
    const snapBeforeNum = await snapshotAllTables(testApp);
    const numContactBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[{ value: 123, type: Number }, strCell('C-Num'), strCell('MALE'), strCell('0900000199')]],
    );
    const numContactRes = await postContactsImport(
      testApp,
      admin,
      numContactBuf,
      'VALID_ONLY',
      'false',
    );
    expect(numContactRes.status).toBe(200);
    expectSafeEqual(
      (numContactRes.body as ImportResult).errors,
      [
        expect.objectContaining({
          row: 2,
          column: 'equipment_serial_no',
          code: 'CELL_MUST_BE_TEXT',
        }),
      ],
      'numContactRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await snapshotAllTables(testApp),
      snapBeforeNum,
      'numeric cell contact import must leave all tables unchanged',
    );

    const auditBeforeZeros = await getMaxAuditId(testApp);
    const leadingZeroContactBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('00123'), strCell('C-Z1'), strCell('MALE'), strCell('0900000191')],
        [textCell("  ''00123 "), strCell('C-Z2'), strCell('FEMALE'), strCell('0900000192')],
      ],
    );
    const zerosRes = await postContactsImport(
      testApp,
      admin,
      leadingZeroContactBuf,
      'VALID_ONLY',
      'false',
    );
    expect(zerosRes.status).toBe(200);
    expectSafeEqual(
      zerosRes.body,
      {
        total_rows: 2,
        valid_rows: 2,
        imported_rows: 2,
        created: 2,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      },
      'zerosRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await testApp.db
        .select()
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, eq123!.id)),
      [],
      'rejected contact import must leave no equipment_contact link',
    );
    const [cZ1] = await testApp.db.select().from(contacts).where(eq(contacts.name, 'C-Z1'));
    const [cZ2] = await testApp.db.select().from(contacts).where(eq(contacts.name, 'C-Z2'));
    const eq00123Links = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, eq00123!.id))
      .orderBy(asc(equipmentContacts.contact_id));
    expectSafeEqual(
      eq00123Links.map((l) => l.contact_id),
      [cZ1!.id, cZ2!.id],
      'eq00123Links.map l must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await getAuditAfter(testApp, auditBeforeZeros),
      [
        {
          entity: 'contact',
          entity_id: String(cZ1!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(cust!.id),
        },
        {
          entity: 'contact',
          entity_id: String(cZ1!.id),
          field: 'name',
          old_value: null,
          new_value: 'C-Z1',
        },
        {
          entity: 'contact',
          entity_id: String(cZ1!.id),
          field: 'gender',
          old_value: null,
          new_value: 'MALE',
        },
        {
          entity: 'contact',
          entity_id: String(cZ1!.id),
          field: 'mobile_phone',
          old_value: null,
          new_value: '0900000191',
        },
        {
          entity: 'contact',
          entity_id: String(cZ2!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(cust!.id),
        },
        {
          entity: 'contact',
          entity_id: String(cZ2!.id),
          field: 'name',
          old_value: null,
          new_value: 'C-Z2',
        },
        {
          entity: 'contact',
          entity_id: String(cZ2!.id),
          field: 'gender',
          old_value: null,
          new_value: 'FEMALE',
        },
        {
          entity: 'contact',
          entity_id: String(cZ2!.id),
          field: 'mobile_phone',
          old_value: null,
          new_value: '0900000192',
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eq00123!.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(cZ1!.id),
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eq00123!.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(cZ2!.id),
        },
      ],
      'leading-zero S/N contact import must audit both contacts and links',
    );

    // 5. Item 10 (Astra 4): "' 'SN01" -> VALIDATION_FAILED at equipment_serial_no, nothing created/linked
    const auditBeforeQuote = await getMaxAuditId(testApp);
    const quoteContactBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell("' 'SN01"), strCell('C-Quote'), strCell('MALE'), strCell('0900000198')]],
    );
    const quoteContactRes = await postContactsImport(
      testApp,
      admin,
      quoteContactBuf,
      'VALID_ONLY',
      'false',
    );
    expect(quoteContactRes.status).toBe(200);
    expectSafeEqual(
      (quoteContactRes.body as ImportResult).errors,
      [
        expect.objectContaining({
          row: 2,
          column: 'equipment_serial_no',
          code: 'VALIDATION_FAILED',
        }),
      ],
      'quoteContactRes body must equal the expected value (body withheld)',
    );
    expectSafeEqual(
      await getAuditAfter(testApp, auditBeforeQuote),
      [],
      'quoted value contact import must not add an audit row',
    );
  });

  it('enforces max 200 contacts per equipment limit (Task 7 limit)', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'ct.limit.admin',
      full_name: 'Admin Ct Limit',
      all_stations: true,
      roleCodes: ['ADMIN'],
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

    // Seed 199 existing linked contacts
    const seededContacts = await awaitSensitiveDb(
      'insert 199 seed contacts',
      testApp.db
        .insert(contacts)
        .values(
          Array.from({ length: 199 }, (_, i) => ({
            customer_id: cust!.id,
            name: `Seed ${i + 1}`,
            gender: 'MALE',
            mobile_phone: `0900000${String(i).padStart(3, '0')}`,
          })),
        )
        .returning(),
    );
    await testApp.db.insert(equipmentContacts).values(
      seededContacts.map((c) => ({
        equipment_id: eqM1!.id,
        contact_id: c.id,
      })),
    );

    const buf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('M1'), strCell('Contact 200'), strCell('MALE'), strCell('0900000200')],
        [textCell('M1'), strCell('Contact 201'), strCell('MALE'), strCell('0900000201')],
      ],
    );
    const auditBeforeLimit = await getMaxAuditId(testApp);
    const res = await postContactsImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    expectSafeEqual(
      res.body,
      {
        total_rows: 2,
        valid_rows: 1,
        imported_rows: 1,
        created: 1,
        updated: 0,
        branches_created: [],
        errors: [expect.objectContaining({ row: 3, column: null, code: 'VALIDATION_FAILED' })],
        warnings: [],
      },
      'res body must equal the expected value (body withheld)',
    );
    const finalLinks = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, eqM1!.id));
    expect(finalLinks.length).toBe(200);
    const [created200] = await testApp.db
      .select()
      .from(contacts)
      .where(eq(contacts.name, 'Contact 200'));
    expect(created200).toBeDefined();
    // Item 12: exact full audit_log array for Contact 200 creation + link (Contact 201 rejected)
    expectSafeEqual(
      await getAuditAfter(testApp, auditBeforeLimit),
      [
        {
          entity: 'contact',
          entity_id: String(created200!.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(cust!.id),
        },
        {
          entity: 'contact',
          entity_id: String(created200!.id),
          field: 'name',
          old_value: null,
          new_value: 'Contact 200',
        },
        {
          entity: 'contact',
          entity_id: String(created200!.id),
          field: 'gender',
          old_value: null,
          new_value: 'MALE',
        },
        {
          entity: 'contact',
          entity_id: String(created200!.id),
          field: 'mobile_phone',
          old_value: null,
          new_value: '0900000200',
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqM1!.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(created200!.id),
        },
      ],
      'max-200 contact import must audit only Contact 200 creation and link',
    );
  });

  it('rolls back entire transaction across all tables AFTER contacts and equipment_contact links are written (Item 4)', async () => {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'ct.rollback.admin',
      full_name: 'Admin Ct Rollback',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH Rb', register_address: '10 Duong R' })
      .returning();
    const [eqRb] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: 'M-RB',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();

    const buf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('M-RB'), strCell('C-RB-1'), strCell('MALE'), strCell('0900000301')],
        [textCell('M-RB'), strCell('C-RB-2'), strCell('FEMALE'), strCell('0900000302')],
      ],
    );

    const auditService = testApp.app.get(AuditService);
    const origAuditWrite = auditService.write.bind(auditService);
    const baseline = await snapshotAllTables(testApp);

    // 1. Plain Error on link audit write (AFTER C-RB-1 & C-RB-2 created AND equipment_contact links inserted!)
    let observedLinksInTx = 0;
    let observedContactsInTx = 0;
    const spy = vi.spyOn(auditService, 'write').mockImplementation(async (tx, actor, rows) => {
      if (rows.some((r) => r.entity === 'equipment_contact')) {
        observedContactsInTx = (await tx.select().from(contacts)).length;
        observedLinksInTx = (
          await tx
            .select()
            .from(equipmentContacts)
            .where(eq(equipmentContacts.equipment_id, eqRb!.id))
        ).length;
        throw new Error('Simulated crash AFTER contacts and equipment_contact links inserted');
      }
      return origAuditWrite(tx, actor, rows);
    });
    const resErr = await postContactsImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(resErr.status).toBe(500);
    expectSafe(
      Object.is((resErr.body as { code: string }).code, 'INTERNAL_ERROR'),
      'resErr.body.code must match the expected value (value withheld)',
    );
    expect(observedContactsInTx).toBe(2);
    expect(observedLinksInTx).toBe(2);
    expectSafeEqual(
      await snapshotAllTables(testApp),
      baseline,
      'contact import failing on the second row must roll back all tables',
    );

    // 2. Unexpected write-phase ApiError(422) AFTER links inserted -> 500 INTERNAL_ERROR + full rollback
    observedLinksInTx = 0;
    observedContactsInTx = 0;
    spy.mockImplementation(async (tx, actor, rows) => {
      if (rows.some((r) => r.entity === 'equipment_contact')) {
        observedContactsInTx = (await tx.select().from(contacts)).length;
        observedLinksInTx = (
          await tx
            .select()
            .from(equipmentContacts)
            .where(eq(equipmentContacts.equipment_id, eqRb!.id))
        ).length;
        throw new ApiError(422, 'VALIDATION_FAILED', 'Unexpected link audit ApiError');
      }
      return origAuditWrite(tx, actor, rows);
    });
    const resApiErr = await postContactsImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(resApiErr.status).toBe(500);
    expectSafe(
      Object.is((resApiErr.body as { code: string }).code, 'INTERNAL_ERROR'),
      'resApiErr.body.code must match the expected value (value withheld)',
    );
    expect(observedContactsInTx).toBe(2);
    expect(observedLinksInTx).toBe(2);
    expectSafeEqual(
      await snapshotAllTables(testApp),
      baseline,
      'contact import failing on audit must roll back all tables',
    );

    spy.mockRestore();
  });

  describe.skipIf(!HAS_POSTGRES)(
    'Postgres lock isolation for out-of-scope equipment (Item 1)',
    { timeout: 15_000 },
    () => {
      it('returns REF_NOT_FOUND immediately without waiting when out-of-scope HCM equipment is locked FOR UPDATE', async () => {
        const testApp = await createTestApp();
        activeApp = testApp;
        const server = testApp.app.getHttpServer();

        const hn = await insertTestStation(testApp.db, { name: 'HN LockCt', type: 'OPT' });
        const hcm = await insertTestStation(testApp.db, { name: 'HCM LockCt', type: 'OPT' });
        const admin = await createAndLoginUser(testApp.db, server, {
          username: 'ct.lock.admin',
          full_name: 'Admin Ct Lock',
          all_stations: true,
          roleCodes: ['ADMIN'],
        });
        await request(server)
          .post('/api/v1/roles')
          .set('Cookie', admin.cookie)
          .set('X-CSRF-Token', admin.csrfToken)
          .send({
            code: 'CT_LOCK_HN',
            name_vi: 'QL Liên hệ HN Lock',
            name_en: 'Contact HN Lock Manager',
            permissions: ['equipment.manage'],
          });
        const hnUser = await createAndLoginUser(testApp.db, server, {
          username: 'ct.lock.hn',
          full_name: 'HN Contact Lock User',
          roleCodes: ['CT_LOCK_HN'],
          stationIds: [hn.id],
        });

        const [cust] = await testApp.db
          .insert(customers)
          .values({ name: 'KH LockCt', register_address: '10 Duong L' })
          .returning();
        const [eqHcm] = await testApp.db
          .insert(equipment)
          .values({
            serial_no: 'LOCK-HCM-CT',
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
          const buf = await buildXlsx(
            ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
            [
              [
                textCell('LOCK-HCM-CT'),
                strCell('Locked Ct'),
                strCell('MALE'),
                strCell('0900000188'),
              ],
            ],
          );
          const startedAt = Date.now();
          const res = await postContactsImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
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
