import type { ImportResult } from '@vpm/shared';
import { asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { contacts, customers } from '../../src/modules/m2-customers/schema.js';
import { equipment, equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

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

    const auditBefore = await getMaxAuditId(testApp);
    const buf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [
        [textCell('X1'), strCell('New X1'), strCell('MALE'), strCell('0900000101')],
        [textCell('X2'), strCell('New X2'), strCell('MALE'), strCell('0900000102')],
        [textCell('m1'), strCell('New m1'), strCell('MALE'), strCell('0900000103')],
      ],
    );

    const res = await postContactsImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    const body = res.body as ImportResult;
    expect(body.valid_rows).toBe(0);
    expect(body.imported_rows).toBe(0);
    expect(body.created).toBe(0);
    expect(body.updated).toBe(0);
    expect(body.errors).toHaveLength(3);
    expect(body.errors[0]).toMatchObject({
      row: 2,
      column: 'equipment_serial_no',
      code: 'REF_NOT_FOUND',
    });
    expect(body.errors[1]).toMatchObject({
      row: 3,
      column: 'equipment_serial_no',
      code: 'REF_NOT_FOUND',
    });
    expect(body.errors[2]).toMatchObject({
      row: 4,
      column: 'equipment_serial_no',
      code: 'REF_NOT_FOUND',
    });
    expect(body.errors[0]?.message).toBe(body.errors[1]?.message);
    expect(body.errors[1]?.message).toBe(body.errors[2]?.message);

    expect(await testApp.db.select().from(contacts)).toEqual([]);
    expect(await testApp.db.select().from(equipmentContacts)).toEqual([]);
    expect(await getAuditAfter(testApp, auditBefore)).toEqual([]);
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

    const [c0] = await testApp.db
      .insert(contacts)
      .values({ customer_id: cust!.id, name: 'C0', gender: 'MALE', mobile_phone: '0900000100' })
      .returning();
    const [c1] = await testApp.db
      .insert(contacts)
      .values({ customer_id: cust!.id, name: 'C1', gender: 'MALE', mobile_phone: '0900 000 123' })
      .returning();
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
    const auditBeforeDry = await getMaxAuditId(testApp);
    const dryRes = await postContactsImport(testApp, admin, buf1, 'VALID_ONLY', 'true');
    expect(dryRes.status).toBe(200);
    expect(dryRes.body).toEqual({
      total_rows: 2,
      valid_rows: 2,
      imported_rows: 0,
      created: 0,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });
    expect(await testApp.db.select().from(contacts)).toHaveLength(2);
    expect(await testApp.db.select().from(equipmentContacts)).toHaveLength(1);
    expect(await getAuditAfter(testApp, auditBeforeDry)).toEqual([]);

    const auditBeforeReal = await getMaxAuditId(testApp);
    const realRes = await postContactsImport(testApp, admin, buf1, 'VALID_ONLY', 'false');
    expect(realRes.status).toBe(200);
    expect(realRes.body).toEqual({
      total_rows: 2,
      valid_rows: 2,
      imported_rows: 2,
      created: 1,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });

    const allContacts = await testApp.db.select().from(contacts).orderBy(asc(contacts.id));
    expect(allContacts.map((c) => c.name)).toEqual(['C0', 'C1', 'C2']);
    const c2 = allContacts[2]!;

    const linked = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, eqM1!.id))
      .orderBy(asc(equipmentContacts.contact_id));
    expect(linked.map((l) => l.contact_id)).toEqual([c0!.id, c1!.id, c2.id]);

    // Trap 1: exact audit_log check (new contact C2 fields + batched equipment_contact links for C1 & C2)
    const auditReal = await getAuditAfter(testApp, auditBeforeReal);
    expect(auditReal).toEqual([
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
    ]);

    // 2. Missing mobile_phone -> VALIDATION_FAILED at mobile_phone, nothing created/linked
    const auditBeforeBad = await getMaxAuditId(testApp);
    const badPhoneBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell('M1'), strCell('C3'), strCell('MALE'), null]],
    );
    const badRes = await postContactsImport(testApp, admin, badPhoneBuf, 'VALID_ONLY', 'false');
    expect(badRes.status).toBe(200);
    expect((badRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'mobile_phone', code: 'VALIDATION_FAILED' }),
    ]);
    expect(await testApp.db.select().from(contacts)).toHaveLength(3);
    expect(await getAuditAfter(testApp, auditBeforeBad)).toEqual([]);

    // 3. Ambiguous contact (2 contacts named C1 with 0900000123 under same customer) -> REF_AMBIGUOUS at name
    await testApp.db
      .insert(contacts)
      .values({ customer_id: cust!.id, name: 'c1', gender: 'MALE', mobile_phone: '0900-000-123' });
    const auditBeforeAmbig = await getMaxAuditId(testApp);
    const ambigBuf = await buildXlsx(
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[textCell('M1'), strCell('C1'), strCell('MALE'), strCell('0900000123')]],
    );
    const ambigRes = await postContactsImport(testApp, admin, ambigBuf, 'VALID_ONLY', 'false');
    expect(ambigRes.status).toBe(200);
    expect((ambigRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'name', code: 'REF_AMBIGUOUS' }),
    ]);
    expect(await getAuditAfter(testApp, auditBeforeAmbig)).toEqual([]);

    // 4. Numeric equipment_serial_no 123 must fail with CELL_MUST_BE_TEXT even when machine '123' exists
    const [eq123] = await testApp.db
      .insert(equipment)
      .values({
        serial_no: '123',
        equipment_type: 'I60XL',
        customer_id: cust!.id,
        station_id: hn.id,
      })
      .returning();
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
    expect((numContactRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'equipment_serial_no', code: 'CELL_MUST_BE_TEXT' }),
    ]);
    expect(
      await testApp.db
        .select()
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, eq123!.id)),
    ).toEqual([]);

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
    expect((quoteContactRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'equipment_serial_no', code: 'VALIDATION_FAILED' }),
    ]);
    expect(await getAuditAfter(testApp, auditBeforeQuote)).toEqual([]);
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
    const seededContacts = await testApp.db
      .insert(contacts)
      .values(
        Array.from({ length: 199 }, (_, i) => ({
          customer_id: cust!.id,
          name: `Seed ${i + 1}`,
          gender: 'MALE',
          mobile_phone: `0900000${String(i).padStart(3, '0')}`,
        })),
      )
      .returning();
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
    const res = await postContactsImport(testApp, admin, buf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      total_rows: 2,
      valid_rows: 1,
      imported_rows: 1,
      created: 1,
      updated: 0,
      branches_created: [],
      errors: [expect.objectContaining({ row: 3, column: null, code: 'VALIDATION_FAILED' })],
      warnings: [],
    });
    const finalLinks = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, eqM1!.id));
    expect(finalLinks).toHaveLength(200);
  });
});
