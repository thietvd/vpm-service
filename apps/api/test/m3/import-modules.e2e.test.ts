import type { ImportResult } from '@vpm/shared';
import { asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { equipment, equipmentModules } from '../../src/modules/m3-equipment/schema.js';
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

async function buildRawXlsx(rows: Row[]): Promise<Buffer> {
  return writeXlsxFile(rows).toBuffer();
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

    const auditBefore = await getMaxAuditId(testApp);
    const buf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('X1'), strCell('P1')],
      [textCell('X2'), strCell('P2')],
      [textCell('m1'), strCell('P3')],
    ]);

    const res = await postModulesImport(testApp, hnUser, buf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    const body = res.body as ImportResult;
    expect(body.total_rows).toBe(3);
    expect(body.valid_rows).toBe(0);
    expect(body.imported_rows).toBe(0);
    expect(body.created).toBe(0);
    expect(body.updated).toBe(0);
    expect(body.branches_created).toEqual([]);
    expect(body.warnings).toEqual([]);
    expect(body.errors).toHaveLength(3);
    // All three have identical code, column, and message (no scope leak)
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

    // X1 modules and audit_log untouched
    const x1Mods = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eqX1!.id));
    expect(x1Mods.map((m) => m.sparepart_code)).toEqual(['OLD_X1']);
    expect(await getAuditAfter(testApp, auditBefore)).toEqual([]);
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
    expect((numRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'equipment_serial_no', code: 'CELL_MUST_BE_TEXT' }),
    ]);
    expect(
      await testApp.db
        .select()
        .from(equipmentModules)
        .where(eq(equipmentModules.equipment_id, eq123!.id)),
    ).toEqual([]);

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

    const res = await postModulesImport(testApp, admin, okBuf, 'VALID_ONLY', 'false');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      total_rows: 1,
      valid_rows: 1,
      imported_rows: 1,
      created: 1,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });

    const mods = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq00123!.id));
    expect(mods).toHaveLength(1);
    expect(mods[0]).toMatchObject({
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
    });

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
    expect((badRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 3, column: 'equipment_serial_no', code: 'REF_NOT_FOUND' }),
    ]);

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
    const longModRes = await postModulesImport(testApp, admin, longModBuf, 'VALID_ONLY', 'false');
    expect(longModRes.status).toBe(200);
    expect(longModRes.body).toMatchObject({ imported_rows: 1, created: 1, errors: [] });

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
    expect((tooLongModRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'description', code: 'VALIDATION_FAILED' }),
    ]);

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
    expect((quoteModRes.body as ImportResult).errors).toEqual([
      expect.objectContaining({ row: 2, column: 'equipment_serial_no', code: 'VALIDATION_FAILED' }),
    ]);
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
    expect(res1.body).toEqual({
      total_rows: 3,
      valid_rows: 3,
      imported_rows: 3,
      created: 3,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });

    const m1Mods1 = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id))
      .orderBy(asc(equipmentModules.id));
    expect(
      m1Mods1.map((m) => ({ code: m.sparepart_code, sn: m.serial_no, parent: m.parent_id })),
    ).toEqual([
      { code: 'P1', sn: null, parent: null },
      { code: 'P2', sn: null, parent: null },
      { code: 'P3', sn: null, parent: null },
    ]);
    const audit1 = await getAuditAfter(testApp, auditBefore1);
    expect(audit1).toHaveLength(4); // 1 remove P0 + 3 adds P1, P2, P3

    // 2. Replace P1, P2, P3 with P4 -> exact 3 remove rows + 1 add row in audit_log
    const auditBefore2 = await getMaxAuditId(testApp);
    const buf2 = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M1'), textCell('P4')],
    ]);
    const res2 = await postModulesImport(testApp, admin, buf2, 'VALID_ONLY', 'false');
    expect(res2.status).toBe(200);
    expect(res2.body).toEqual({
      total_rows: 1,
      valid_rows: 1,
      imported_rows: 1,
      created: 1,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });

    const audit2 = await getAuditAfter(testApp, auditBefore2);
    expect(audit2).toHaveLength(4);
    expect(
      audit2.map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
        oldCode: a.old_value
          ? (JSON.parse(a.old_value) as { sparepart_code: string }).sparepart_code
          : null,
        newCode: a.new_value
          ? (JSON.parse(a.new_value) as { sparepart_code: string }).sparepart_code
          : null,
      })),
    ).toEqual([
      {
        entity: 'equipment_module',
        entity_id: String(eq1!.id),
        field: 'module',
        oldCode: 'P1',
        newCode: null,
      },
      {
        entity: 'equipment_module',
        entity_id: String(eq1!.id),
        field: 'module',
        oldCode: 'P2',
        newCode: null,
      },
      {
        entity: 'equipment_module',
        entity_id: String(eq1!.id),
        field: 'module',
        oldCode: 'P3',
        newCode: null,
      },
      {
        entity: 'equipment_module',
        entity_id: String(eq1!.id),
        field: 'module',
        oldCode: null,
        newCode: 'P4',
      },
    ]);

    // 3. 51 modules (P01..P51): dry_run writes nothing, real import writes all 51
    const rows51: Row[] = Array.from({ length: 51 }, (_, i) => [
      textCell('M1'),
      textCell(`P${String(i + 1).padStart(2, '0')}`),
    ]);
    const buf51 = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      ...rows51,
    ]);
    const auditBefore51 = await getMaxAuditId(testApp);

    const dry51 = await postModulesImport(testApp, admin, buf51, 'VALID_ONLY', 'true');
    expect(dry51.status).toBe(200);
    expect(dry51.body).toEqual({
      total_rows: 51,
      valid_rows: 51,
      imported_rows: 0,
      created: 0,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });
    expect(await getAuditAfter(testApp, auditBefore51)).toEqual([]);

    const real51 = await postModulesImport(testApp, admin, buf51, 'VALID_ONLY', 'false');
    expect(real51.status).toBe(200);
    expect(real51.body).toEqual({
      total_rows: 51,
      valid_rows: 51,
      imported_rows: 51,
      created: 51,
      updated: 0,
      branches_created: [],
      errors: [],
      warnings: [],
    });
    const m1Mods51 = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id));
    expect(m1Mods51).toHaveLength(51);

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
    expect(resAllBad.body).toEqual({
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
    });
    expect(await getAuditAfter(testApp, auditBeforeAllBad)).toEqual([]);

    // 5. Mixed: M1 row 2 valid (P1), row 3 empty sparepart_code; M2 row 4 valid (P2)
    const mixedBuf = await buildRawXlsx([
      [strCell('equipment_serial_no'), strCell('sparepart_code')],
      [textCell('M1'), textCell('P1')],
      [textCell('M1'), null],
      [textCell('M2'), textCell('P2')],
    ]);

    // ALL_OR_NOTHING -> only row 3 errors, valid_rows = 2, imported_rows = 0, both keep P0, 0 audit rows
    const auditBeforeAon = await getMaxAuditId(testApp);
    const resAon = await postModulesImport(testApp, admin, mixedBuf, 'ALL_OR_NOTHING', 'false');
    expect(resAon.status).toBe(200);
    expect(resAon.body).toEqual({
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
    });
    expect(await getAuditAfter(testApp, auditBeforeAon)).toEqual([]);

    // VALID_ONLY -> row 2 gets EQUIPMENT_HAS_ERRORS (column: null), row 3 VALIDATION_FAILED, M1 keeps P0, M2 gets P2
    const auditBeforeVo = await getMaxAuditId(testApp);
    const resVo = await postModulesImport(testApp, admin, mixedBuf, 'VALID_ONLY', 'false');
    expect(resVo.status).toBe(200);
    expect(resVo.body).toEqual({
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
    });

    const m1Final = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq1!.id));
    const m2Final = await testApp.db
      .select()
      .from(equipmentModules)
      .where(eq(equipmentModules.equipment_id, eq2!.id));
    expect(m1Final.map((m) => m.sparepart_code)).toEqual(['P0']);
    expect(m2Final.map((m) => m.sparepart_code)).toEqual(['P2']);
    // Only M2's P0 removal + P2 addition in audit_log (M1 untouched)
    expect(
      (await getAuditAfter(testApp, auditBeforeVo)).map((a) => ({
        entity: a.entity,
        entity_id: a.entity_id,
        field: a.field,
      })),
    ).toEqual([
      { entity: 'equipment_module', entity_id: String(eq2!.id), field: 'module' },
      { entity: 'equipment_module', entity_id: String(eq2!.id), field: 'module' },
    ]);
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

      const rows4k: Row[] = Array.from({ length: 4_000 }, (_, i) => [
        textCell('M-4K'),
        textCell(`SP-${String(i + 1).padStart(4, '0')}`),
      ]);
      const buf4k = await buildRawXlsx([
        [strCell('equipment_serial_no'), strCell('sparepart_code')],
        ...rows4k,
      ]);

      const auditBefore = await getMaxAuditId(testApp);
      const res = await postModulesImport(testApp, admin, buf4k, 'VALID_ONLY', 'false');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        total_rows: 4_000,
        valid_rows: 4_000,
        imported_rows: 4_000,
        created: 4_000,
        updated: 0,
        branches_created: [],
        errors: [],
        warnings: [],
      });

      const [modCountRow] = await testApp.db
        .select({ count: sql<number>`count(*)::int` })
        .from(equipmentModules)
        .where(eq(equipmentModules.equipment_id, eqBig!.id));
      expect(modCountRow?.count).toBe(4_000);

      const [auditCountRow] = await testApp.db
        .select({ count: sql<number>`count(*)::int` })
        .from(auditLog)
        .where(gt(auditLog.id, auditBefore));
      expect(auditCountRow?.count).toBe(4_000);
    },
  );
});
