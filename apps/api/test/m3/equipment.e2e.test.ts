import type {
  AuditLogDto,
  ContactDto,
  EquipmentDetailDto,
  EquipmentListItemDto,
  EquipmentModuleNodeDto,
  Page,
} from '@vpm/shared';
import { asc, eq, gt, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { StationsService } from '../../src/modules/m1-platform/stations.service.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import { equipmentContacts, equipmentModules } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

interface SimpleAuditRow {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

function normalizeAuditRows(
  rows: ReadonlyArray<{
    entity: string;
    entity_id: string;
    field: string | null;
    old_value: string | null;
    new_value: string | null;
  }>,
): SimpleAuditRow[] {
  return rows
    .map((r) => ({
      entity: r.entity,
      entity_id: r.entity_id,
      field: r.field,
      old_value: r.old_value,
      new_value: r.new_value,
    }))
    .sort((a, b) =>
      `${a.entity}|${a.entity_id}|${a.field ?? ''}|${a.old_value ?? ''}|${a.new_value ?? ''}`.localeCompare(
        `${b.entity}|${b.entity_id}|${b.field ?? ''}|${b.old_value ?? ''}|${b.new_value ?? ''}`,
      ),
    );
}

async function getMaxAuditId(db: TestApp['db']): Promise<number> {
  const [row] = await db
    .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
    .from(auditLog);
  return row?.maxId ?? 0;
}

async function getAuditRowsAfter(db: TestApp['db'], afterId: number) {
  return db.select().from(auditLog).where(gt(auditLog.id, afterId)).orderBy(asc(auditLog.id));
}

describe('M3 Equipment CRUD, Filters, Modules & Contacts (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let stationsService: StationsService;
  let stationHnId: number;
  let stationDnId: number;
  let customerAId: number;
  let customerBId: number;
  let branchAId: number;
  let branchBId: number;
  let contactA1Id: number;
  let contactA2Id: number;
  let contactB1Id: number;
  let slaActiveId: number;
  let slaInactiveId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    stationsService = testApp.app.get(StationsService);
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN M3', type: 'OPT' });
    const dn = await insertTestStation(testApp.db, { name: 'DN M3', type: 'OPT' });
    stationHnId = hn.id;
    stationDnId = dn.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.eq.admin',
      full_name: 'Admin M3',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const custA = await insertTestCustomer(testApp.db, { name: 'Bank Alpha Test' });
    const custB = await insertTestCustomer(testApp.db, { name: 'Bank Beta Test' });
    customerAId = custA.id;
    customerBId = custB.id;

    const now = new Date();
    const [bA] = await testApp.db
      .insert(branches)
      .values({
        customer_id: customerAId,
        name: 'Alpha Branch 1',
        address: '10 Test Rd',
        type: 'ONSITE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: branches.id });
    const [bB] = await testApp.db
      .insert(branches)
      .values({
        customer_id: customerBId,
        name: 'Beta Branch 1',
        address: '20 Test Rd',
        type: 'OFFSITE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: branches.id });
    branchAId = bA!.id;
    branchBId = bB!.id;

    const [cA1, cA2, cB1] = await awaitSensitiveDb(
      'insert seed contacts',
      testApp.db
        .insert(contacts)
        .values([
          {
            customer_id: customerAId,
            name: 'Contact A1',
            gender: 'MALE',
            mobile_phone: '0900000001',
            created_at: now,
            updated_at: now,
          },
          {
            customer_id: customerAId,
            name: 'Contact A2',
            gender: 'FEMALE',
            mobile_phone: '0900000002',
            created_at: now,
            updated_at: now,
          },
          {
            customer_id: customerBId,
            name: 'Contact B1',
            gender: 'MALE',
            mobile_phone: '0900000003',
            created_at: now,
            updated_at: now,
          },
        ])
        .returning({ id: contacts.id }),
    );
    contactA1Id = cA1!.id;
    contactA2Id = cA2!.id;
    contactB1Id = cB1!.id;

    const [activeSla] = await testApp.db
      .select({ id: slaLevels.id })
      .from(slaLevels)
      .orderBy(asc(slaLevels.id))
      .limit(1);
    slaActiveId = activeSla!.id;

    const [inactiveSla] = await testApp.db
      .insert(slaLevels)
      .values({
        name: 'Inactive SLA Test',
        active: false,
        created_at: now,
        updated_at: now,
      })
      .returning({ id: slaLevels.id });
    slaInactiveId = inactiveSla!.id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('StationsService.findSummariesByIds returns [] for empty input and skips non-existent IDs', async () => {
    expectSafeEqual(
      await stationsService.findSummariesByIds([]),
      [],
      'await stationsService.findSummariesByIds [] must match the expected value (value withheld)',
    );
    const found = await stationsService.findSummariesByIds([stationHnId, 999_999, stationDnId]);
    expectSafeEqual(
      found,
      [
        { id: stationHnId, name: 'HN M3' },
        { id: stationDnId, name: 'DN M3' },
      ],
      'found must match the expected value (value withheld)',
    );
  });

  it('validates required fields, strict schema, references, catalog codes, and text normalization on POST', async () => {
    const server = testApp.app.getHttpServer();

    // Missing serial_no -> 400
    const missingSn = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
      });
    expect(missingSn.status).toBe(400);
    expectSafeMatch(
      missingSn.body,
      { code: 'VALIDATION_FAILED' },
      'missingSn body must match the expected value (body withheld)',
    );

    // Missing station_id -> 400
    const missingStation = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-NO-STATION',
        equipment_type: 'I60XL',
        customer_id: customerAId,
      });
    expect(missingStation.status).toBe(400);
    expectSafeMatch(
      missingStation.body,
      { code: 'VALIDATION_FAILED' },
      'missingStation body must match the expected value (body withheld)',
    );

    // Unknown extra field -> 400 (strictObject)
    const extraField = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-EXTRA',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
        unknown_field: 'boom',
      });
    expect(extraField.status).toBe(400);
    expectSafeMatch(
      extraField.body,
      { code: 'VALIDATION_FAILED' },
      'extraField body must match the expected value (body withheld)',
    );

    // Nonexistent station -> 404 (checked before customer/branch/catalog)
    const badStation = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-BAD-ST',
        equipment_type: 'UNKNOWN_MODEL',
        customer_id: 999_999,
        station_id: 999_999,
      });
    expect(badStation.status).toBe(404);
    expectSafeMatch(
      badStation.body,
      { code: 'NOT_FOUND' },
      'badStation body must match the expected value (body withheld)',
    );

    // Nonexistent customer -> 422 CUSTOMER_NOT_FOUND
    const badCustomer = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-BAD-CUST',
        equipment_type: 'I60XL',
        customer_id: 999_999,
        station_id: stationHnId,
      });
    expect(badCustomer.status).toBe(422);
    expectSafeMatch(
      badCustomer.body,
      { code: 'CUSTOMER_NOT_FOUND' },
      'badCustomer body must match the expected value (body withheld)',
    );

    // Branch of another customer -> 422 BRANCH_NOT_OF_CUSTOMER
    const wrongBranch = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-BAD-BRANCH',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        branch_id: branchBId,
        station_id: stationHnId,
      });
    expect(wrongBranch.status).toBe(422);
    expectSafeMatch(
      wrongBranch.body,
      { code: 'BRANCH_NOT_OF_CUSTOMER' },
      'wrongBranch body must match the expected value (body withheld)',
    );

    // Inactive SLA level -> 422 SLA_LEVEL_INVALID
    const badSla = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-BAD-SLA',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
        sla_level_id: slaInactiveId,
      });
    expect(badSla.status).toBe(422);
    expectSafeMatch(
      badSla.body,
      { code: 'SLA_LEVEL_INVALID' },
      'badSla body must match the expected value (body withheld)',
    );

    // Unknown equipment_status -> 422 CATALOG_CODE_UNKNOWN
    const badStatus = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-BAD-STATUS',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
        equipment_status: 'XYZ',
      });
    expect(badStatus.status).toBe(422);
    expectSafeMatch(
      badStatus.body,
      {
        code: 'CATALOG_CODE_UNKNOWN',
        details: { field: 'equipment_status' },
      },
      'badStatus body must match the expected value (body withheld)',
    );

    // Valid create: nullable branch_id & sla_level_id, blank terminal_no -> null, lowercase i60xl -> I60XL
    const createdRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: "  'SN-0001 ",
        terminal_no: '   ',
        equipment_type: 'i60xl',
        model: " 'VTM Pro ",
        customer_id: customerAId,
        station_id: stationHnId,
        equipment_status: 'in_use',
        service_status: 'in_service',
        os: 'win_10',
      });
    expect(createdRes.status).toBe(201);
    const created = createdRes.body as EquipmentDetailDto;
    expectSafeMatch(
      created,
      {
        serial_no: 'SN-0001',
        terminal_no: null,
        equipment_type: 'I60XL',
        equipment_line: 'VTM',
        model: 'VTM Pro',
        customer_id: customerAId,
        customer: { id: customerAId, name: 'Bank Alpha Test' },
        branch_id: null,
        branch: null,
        station_id: stationHnId,
        station: { id: stationHnId, name: 'HN M3' },
        sla_level_id: null,
        sla_level: null,
        equipment_status: 'IN_USE',
        service_status: 'IN_SERVICE',
        os: 'WIN_10',
        has_bios_password: false,
        module_count: 0,
        contacts: [],
      },
      'created must match the expected value (value withheld)',
    );

    // Duplicate serial_no -> 409 CONFLICT { field: 'serial_no' }
    const dupRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-0001',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
      });
    expect(dupRes.status).toBe(409);
    expectSafeMatch(
      dupRes.body,
      {
        code: 'CONFLICT',
        details: { field: 'serial_no' },
      },
      'dupRes body must match the expected value (body withheld)',
    );
  });

  it('handles concurrent duplicate POST /equipment with same serial_no: one 201 and one 409', async () => {
    const server = testApp.app.getHttpServer();
    const payload = {
      serial_no: 'SN-RACE-001',
      equipment_type: 'H68VL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    };

    const [r1, r2] = await Promise.all([
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(payload),
      request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(payload),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const conflict = r1.status === 409 ? r1 : r2;
    expectSafeMatch(
      conflict.body,
      {
        code: 'CONFLICT',
        details: { field: 'serial_no' },
      },
      'conflict body must match the expected value (body withheld)',
    );
  });

  it('PUT /equipment/{id} does full replacement, writes exact audit_log rows, and skips audit when unchanged', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-PUT-001',
        terminal_no: '00999',
        equipment_type: 'CDMP5500',
        model: 'CDM Old',
        contract_no: 'HD-001',
        customer_id: customerAId,
        branch_id: branchAId,
        station_id: stationHnId,
        sla_level_id: slaActiveId,
        equipment_status: 'IN_USE',
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as EquipmentDetailDto).id;

    // Missing required field on PUT -> 400
    const badPut = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        equipment_type: 'CDMP5500',
        customer_id: customerAId,
        station_id: stationHnId,
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(badPut.status).toBe(400);

    // Unknown extra field on PUT -> 400 (strictObject, Fix 9)
    const extraPut = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-PUT-001',
        equipment_type: 'CDMP5500',
        customer_id: customerAId,
        station_id: stationHnId,
        unknown_field: 'nope',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(extraPut.status).toBe(400);
    expectSafeMatch(
      extraPut.body,
      { code: 'VALIDATION_FAILED' },
      'extraPut body must match the expected value (body withheld)',
    );

    // Full replacement: omit contract_no and branch_id -> both become null; update model
    const maxBeforePut = await getMaxAuditId(testApp.db);

    const putRes = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-PUT-001',
        terminal_no: '00999',
        equipment_type: 'CDMP5500',
        model: 'CDM New',
        customer_id: customerAId,
        station_id: stationHnId,
        sla_level_id: slaActiveId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(putRes.status).toBe(200);
    expectSafeMatch(
      putRes.body,
      {
        id,
        model: 'CDM New',
        contract_no: null,
        branch_id: null,
        branch: null,
        equipment_line: 'CDM',
      },
      'putRes body must match the expected value (body withheld)',
    );

    // Unfiltered audit_log capture (id > maxBeforePut) catches any extra row on any entity/entity_id
    const addedAfterPut = await getAuditRowsAfter(testApp.db, maxBeforePut);
    expectSafeEqual(
      normalizeAuditRows(addedAfterPut),
      normalizeAuditRows([
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'branch_id',
          old_value: String(branchAId),
          new_value: null,
        },
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'contract_no',
          old_value: 'HD-001',
          new_value: null,
        },
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'model',
          old_value: 'CDM Old',
          new_value: 'CDM New',
        },
      ]),
      'PUT /equipment must audit branch_id, contract_no, and model changes',
    );

    // Unchanged PUT -> 0 new audit rows across entire audit_log
    const maxBeforeNoop = await getMaxAuditId(testApp.db);
    const noopPut = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-PUT-001',
        terminal_no: '00999',
        equipment_type: 'cdmp5500',
        model: " 'CDM New ",
        customer_id: customerAId,
        station_id: stationHnId,
        sla_level_id: slaActiveId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(noopPut.status).toBe(200);
    expectSafeEqual(
      await getAuditRowsAfter(testApp.db, maxBeforeNoop),
      [],
      'no-op equipment update must not add an audit row',
    );
  });

  it('filters GET /equipment by equipment_line, has_sla, has_modules, text & validates boolean queries', async () => {
    const server = testApp.app.getHttpServer();

    const makeEq = async (body: Record<string, unknown>) => {
      const res = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(body);
      expect(res.status).toBe(201);
      return res.body as EquipmentDetailDto;
    };

    const eqVtm1 = await makeEq({
      serial_no: 'FLT-01-I60XL',
      terminal_no: 'T-FLT-01',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationDnId,
      sla_level_id: slaActiveId,
      contract_no: 'CTR-ALPHA-2026',
      equipment_status: 'IN_USE',
    });
    const eqVtm2 = await makeEq({
      serial_no: 'FLT-02-H68VL',
      terminal_no: 'T-FLT-02',
      equipment_type: 'H68VL',
      customer_id: customerAId,
      station_id: stationDnId,
      sla_level_id: null,
      equipment_status: 'IN_USE',
    });
    await makeEq({
      serial_no: 'FLT-03-CDM',
      equipment_type: 'CDMP5500',
      customer_id: customerAId,
      station_id: stationDnId,
      sla_level_id: slaActiveId,
      equipment_status: 'IN_USE',
    });
    const eqNoLine = await makeEq({
      serial_no: 'FLT-04-CM200',
      equipment_type: 'CM200',
      customer_id: customerAId,
      station_id: stationDnId,
      sla_level_id: null,
      equipment_status: 'IN_USE',
    });
    expectSafe(
      Object.is(eqNoLine.equipment_line, null),
      'eqNoLine.equipment_line must match the expected value (value withheld)',
    );

    // Insert 2-level module tree on eqVtm1
    const now = new Date();
    const [rootMod] = await testApp.db
      .insert(equipmentModules)
      .values({
        equipment_id: eqVtm1.id,
        parent_id: null,
        sparepart_code: 'SP-ROOT-1',
        description: 'Main Dispenser',
        serial_no: 'MOD-SN-1',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipmentModules.id });
    const [childMod] = await testApp.db
      .insert(equipmentModules)
      .values({
        equipment_id: eqVtm1.id,
        parent_id: rootMod!.id,
        sparepart_code: 'SP-CHILD-1',
        description: 'Cassette 1',
        serial_no: 'MOD-SN-2',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipmentModules.id });

    // equipment_line=VTM at stationDnId -> only I60XL and H68VL
    const lineRes = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&equipment_line=VTM`)
      .set('Cookie', adminUser.cookie);
    expect(lineRes.status).toBe(200);
    const linePage = lineRes.body as Page<EquipmentListItemDto>;
    expect(linePage.total).toBe(2);
    expectSafeEqual(
      linePage.items.map((i) => i.serial_no),
      ['FLT-01-I60XL', 'FLT-02-H68VL'],
      'linePage.items.map i must match the expected value (value withheld)',
    );
    expect(linePage.items.every((i) => i.equipment_line === 'VTM')).toBe(true);

    // has_sla=true / has_sla=false
    const withSla = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&has_sla=true`)
      .set('Cookie', adminUser.cookie);
    expect(withSla.status).toBe(200);
    expectSafeEqual(
      (withSla.body as Page<EquipmentListItemDto>).items.map((i) => i.serial_no),
      ['FLT-01-I60XL', 'FLT-03-CDM'],
      'withSla.body.items.map i must match the expected value (value withheld)',
    );

    const withoutSla = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&has_sla=false`)
      .set('Cookie', adminUser.cookie);
    expect(withoutSla.status).toBe(200);
    expectSafeEqual(
      (withoutSla.body as Page<EquipmentListItemDto>).items.map((i) => i.serial_no),
      ['FLT-02-H68VL', 'FLT-04-CM200'],
      'withoutSla.body.items.map i must match the expected value (value withheld)',
    );

    // has_modules=true / has_modules=false
    const withMods = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&has_modules=true`)
      .set('Cookie', adminUser.cookie);
    expect(withMods.status).toBe(200);
    expectSafeEqual(
      (withMods.body as Page<EquipmentListItemDto>).items.map((i) => i.id),
      [eqVtm1.id],
      'withMods.body.items.map i must match the expected value (value withheld)',
    );

    const withoutMods = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&has_modules=false`)
      .set('Cookie', adminUser.cookie);
    expect(withoutMods.status).toBe(200);
    expectSafe(
      (withoutMods.body as Page<EquipmentListItemDto>).items.map((i) => i.id).includes(eqVtm2.id),
      'withoutMods.body.items.map i must match the expected value (value withheld)',
    );
    expectSafe(
      !(withoutMods.body as Page<EquipmentListItemDto>).items.map((i) => i.id).includes(eqVtm1.id),
      'withoutMods.body.items.map i must match the expected value (value withheld)',
    );

    // Invalid boolean values -> 400
    const badHasSla = await request(server)
      .get('/api/v1/equipment?has_sla=yes')
      .set('Cookie', adminUser.cookie);
    expect(badHasSla.status).toBe(400);

    const badHasModules = await request(server)
      .get('/api/v1/equipment?has_modules=1')
      .set('Cookie', adminUser.cookie);
    expect(badHasModules.status).toBe(400);

    // contract_no filter + wildcard escape on serial_no
    const byContract = await request(server)
      .get('/api/v1/equipment?contract_no=alpha-2026')
      .set('Cookie', adminUser.cookie);
    expect(byContract.status).toBe(200);
    expectSafeEqual(
      (byContract.body as Page<EquipmentListItemDto>).items.map((i) => i.id),
      [eqVtm1.id],
      'byContract.body.items.map i must match the expected value (value withheld)',
    );

    const wildcardRes = await request(server)
      .get('/api/v1/equipment?serial_no=%25')
      .set('Cookie', adminUser.cookie);
    expect(wildcardRes.status).toBe(200);
    expect((wildcardRes.body as Page<EquipmentListItemDto>).total).toBe(0);

    // Pagination on GET /equipment (Fix 9): page=1&page_size=2 and page=2&page_size=2 sorted by serial_no
    const page1Res = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&page=1&page_size=2`)
      .set('Cookie', adminUser.cookie);
    expect(page1Res.status).toBe(200);
    const page1 = page1Res.body as Page<EquipmentListItemDto>;
    expect(page1.total).toBe(4);
    expectSafeEqual(
      page1.items.map((i) => i.serial_no),
      ['FLT-01-I60XL', 'FLT-02-H68VL'],
      'page1.items.map i must match the expected value (value withheld)',
    );

    const page2Res = await request(server)
      .get(`/api/v1/equipment?station_id=${stationDnId}&page=2&page_size=2`)
      .set('Cookie', adminUser.cookie);
    expect(page2Res.status).toBe(200);
    const page2 = page2Res.body as Page<EquipmentListItemDto>;
    expect(page2.total).toBe(4);
    expectSafeEqual(
      page2.items.map((i) => i.serial_no),
      ['FLT-03-CDM', 'FLT-04-CM200'],
      'page2.items.map i must match the expected value (value withheld)',
    );

    const pageTooLarge = await request(server)
      .get('/api/v1/equipment?page_size=201')
      .set('Cookie', adminUser.cookie);
    expect(pageTooLarge.status).toBe(400);

    // GET /equipment/{id}/modules returns nested 2-level tree
    const modsRes = await request(server)
      .get(`/api/v1/equipment/${eqVtm1.id}/modules`)
      .set('Cookie', adminUser.cookie);
    expect(modsRes.status).toBe(200);
    const tree = modsRes.body as EquipmentModuleNodeDto[];
    expect(tree.length).toBe(1);
    expectSafeMatch(
      tree[0],
      {
        id: rootMod!.id,
        parent_id: null,
        sparepart_code: 'SP-ROOT-1',
      },
      'tree[0] must match the expected value (value withheld)',
    );
    expect(tree[0]?.children.length).toBe(1);
    expectSafeMatch(
      tree[0]?.children[0],
      {
        id: childMod!.id,
        parent_id: rootMod!.id,
        sparepart_code: 'SP-CHILD-1',
        children: [],
      },
      'tree[0].children[0] must match the expected value (value withheld)',
    );

    // GET /equipment/{id}/tickets returns { total: 0, items: [] }
    const ticketsRes = await request(server)
      .get(`/api/v1/equipment/${eqVtm1.id}/tickets`)
      .set('Cookie', adminUser.cookie);
    expect(ticketsRes.status).toBe(200);
    expectSafeEqual(
      ticketsRes.body,
      { total: 0, items: [] },
      'ticketsRes body must equal the expected value (body withheld)',
    );

    // GET/PUT /equipment/{id}/contacts + separate attach/detach unfiltered audit assertions + cross-customer rejection
    const maxBeforeBadContact = await getMaxAuditId(testApp.db);
    const badContactRes = await request(server)
      .put(`/api/v1/equipment/${eqVtm1.id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contactA1Id, contactB1Id], base_contact_ids: [] });
    expect(badContactRes.status).toBe(422);
    expectSafeMatch(
      badContactRes.body,
      { code: 'CONTACT_NOT_OF_CUSTOMER' },
      'badContactRes body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      await getAuditRowsAfter(testApp.db, maxBeforeBadContact),
      [],
      'rejected contact attach must not add an audit row',
    );

    // Attach [A1, A2] -> exact 2 audit rows across entire audit_log
    const maxBeforeAttach = await getMaxAuditId(testApp.db);
    const setContacts1 = await request(server)
      .put(`/api/v1/equipment/${eqVtm1.id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contactA1Id, contactA2Id], base_contact_ids: [] });
    expect(setContacts1.status).toBe(200);
    expectSafeEqual(
      (setContacts1.body as ContactDto[]).map((c) => c.id),
      [contactA1Id, contactA2Id],
      'setContacts1.body.map c must match the expected value (value withheld)',
    );
    const attachAuditRows = await getAuditRowsAfter(testApp.db, maxBeforeAttach);
    expectSafeEqual(
      normalizeAuditRows(attachAuditRows),
      normalizeAuditRows([
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(contactA1Id),
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(contactA2Id),
        },
      ]),
      'attaching contacts must audit both equipment_contact rows',
    );

    // Detach A1 ([A1, A2] -> [A2]) -> exact 1 audit row across entire audit_log
    const maxBeforeDetach = await getMaxAuditId(testApp.db);
    const setContacts2 = await request(server)
      .put(`/api/v1/equipment/${eqVtm1.id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contactA2Id], base_contact_ids: [contactA1Id, contactA2Id] });
    expect(setContacts2.status).toBe(200);
    expectSafeEqual(
      (setContacts2.body as ContactDto[]).map((c) => c.id),
      [contactA2Id],
      'setContacts2.body.map c must match the expected value (value withheld)',
    );
    const detachAuditRows = await getAuditRowsAfter(testApp.db, maxBeforeDetach);
    expectSafeEqual(
      normalizeAuditRows(detachAuditRows),
      [
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: String(contactA1Id),
          new_value: null,
        },
      ],
      'detaching contact A1 must audit one removal row',
    );

    const getContacts = await request(server)
      .get(`/api/v1/equipment/${eqVtm1.id}/contacts`)
      .set('Cookie', adminUser.cookie);
    expect(getContacts.status).toBe(200);
    expectSafeEqual(
      (getContacts.body as ContactDto[]).map((c) => c.id),
      [contactA2Id],
      'getContacts.body.map c must match the expected value (value withheld)',
    );

    // Check GET /equipment/{id}/log returns those exact equipment_contact rows
    const eqLogRes = await request(server)
      .get(`/api/v1/equipment/${eqVtm1.id}/log?page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(eqLogRes.status).toBe(200);
    const contactLogs = normalizeAuditRows(
      (eqLogRes.body as Page<AuditLogDto>).items.filter((r) => r.entity === 'equipment_contact'),
    );
    expectSafeEqual(
      contactLogs,
      normalizeAuditRows([
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(contactA1Id),
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: null,
          new_value: String(contactA2Id),
        },
        {
          entity: 'equipment_contact',
          entity_id: String(eqVtm1.id),
          field: 'contact_id',
          old_value: String(contactA1Id),
          new_value: null,
        },
      ]),
      'GET /equipment/:id/log must return exact equipment_contact audit rows',
    );
  });

  it('rejects changing customer_id while contacts are linked (422 EQUIPMENT_HAS_CONTACTS) and allows after unlinking (Fix 1)', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CUST-CHG-001',
        equipment_type: 'I60XL',
        customer_id: customerAId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
      });
    expect(createRes.status).toBe(201);
    const id = (createRes.body as EquipmentDetailDto).id;

    // Link contact A1
    const maxBeforeLink = await getMaxAuditId(testApp.db);
    const linkRes = await request(server)
      .put(`/api/v1/equipment/${id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contactA1Id], base_contact_ids: [] });
    expect(linkRes.status).toBe(200);
    expectSafeEqual(
      normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeLink)),
      [
        {
          entity: 'equipment_contact',
          entity_id: String(id),
          field: 'contact_id',
          old_value: null,
          new_value: String(contactA1Id),
        },
      ],
      'linking contact A1 must audit one equipment_contact row',
    );

    // PUT keeping the SAME customer_id while contacts are linked -> 200, contacts preserved, exact audit row
    const maxBeforeSameCust = await getMaxAuditId(testApp.db);
    const sameCustPut = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CUST-CHG-001',
        equipment_type: 'I60XL',
        model: 'Same Customer Update',
        customer_id: customerAId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(sameCustPut.status).toBe(200);
    expectSafeMatch(
      sameCustPut.body,
      {
        id,
        customer_id: customerAId,
        model: 'Same Customer Update',
      },
      'sameCustPut body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      (sameCustPut.body as EquipmentDetailDto).contacts.map((c) => c.id),
      [contactA1Id],
      'sameCustPut.body.contacts.map c must match the expected value (value withheld)',
    );
    expectSafeEqual(
      normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeSameCust)),
      [
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'model',
          old_value: null,
          new_value: 'Same Customer Update',
        },
      ],
      'same-customer PUT must audit only the model change',
    );

    const maxBeforeBlocked = await getMaxAuditId(testApp.db);

    // Attempt to change customer_id while contact is still linked -> 422 EQUIPMENT_HAS_CONTACTS
    const blockedChange = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CUST-CHG-001',
        equipment_type: 'I60XL',
        model: 'Same Customer Update',
        customer_id: customerBId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(blockedChange.status).toBe(422);
    expectSafeMatch(
      blockedChange.body,
      {
        code: 'EQUIPMENT_HAS_CONTACTS',
        details: { field: 'customer_id' },
      },
      'blockedChange body must match the expected value (body withheld)',
    );

    // Contacts, equipment customer_id, and entire audit_log are completely unchanged
    const remainingLinks = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, id));
    expectSafeEqual(
      remainingLinks.map((l) => l.contact_id),
      [contactA1Id],
      'remainingLinks.map l must match the expected value (value withheld)',
    );

    const detailAfterBlocked = await request(server)
      .get(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie);
    expect(detailAfterBlocked.status).toBe(200);
    expect((detailAfterBlocked.body as EquipmentDetailDto).customer_id).toBe(customerAId);

    expectSafeEqual(
      await getAuditRowsAfter(testApp.db, maxBeforeBlocked),
      [],
      'blocked customer change must not add an audit row',
    );

    // Unlink contacts first, then change customer_id -> 200
    const maxBeforeUnlink = await getMaxAuditId(testApp.db);
    const unlinkRes = await request(server)
      .put(`/api/v1/equipment/${id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [], base_contact_ids: [contactA1Id] });
    expect(unlinkRes.status).toBe(200);
    expectSafeEqual(
      normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeUnlink)),
      [
        {
          entity: 'equipment_contact',
          entity_id: String(id),
          field: 'contact_id',
          old_value: String(contactA1Id),
          new_value: null,
        },
      ],
      'unlinking contact A1 must audit one removal row',
    );

    const maxBeforeAllowed = await getMaxAuditId(testApp.db);
    const allowedChange = await request(server)
      .put(`/api/v1/equipment/${id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CUST-CHG-001',
        equipment_type: 'I60XL',
        model: 'Same Customer Update',
        customer_id: customerBId,
        station_id: stationHnId,
        equipment_status: 'IN_USE',
        base_version: await versionOf(testApp.db, 'equipment', id),
      });
    expect(allowedChange.status).toBe(200);
    expect((allowedChange.body as EquipmentDetailDto).customer_id).toBe(customerBId);
    expectSafeEqual(
      normalizeAuditRows(await getAuditRowsAfter(testApp.db, maxBeforeAllowed)),
      [
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'customer_id',
          old_value: String(customerAId),
          new_value: String(customerBId),
        },
      ],
      'changing customer_id after unlinking must audit customer_id change',
    );
  });

  it('13V-11: a PUT may keep an inactive sla_level_id but never newly assign one (#166)', async () => {
    const server = testApp.app.getHttpServer();
    const now = new Date();
    const [currentSla, otherSla] = await testApp.db
      .insert(slaLevels)
      .values(
        ['SLA To Deactivate 1', 'SLA To Deactivate 2'].map((name) => ({
          name,
          active: true,
          created_at: now,
          updated_at: now,
        })),
      )
      .returning({ id: slaLevels.id });
    const currentSlaId = currentSla!.id;
    const otherSlaId = otherSla!.id;

    const body = (model: string, slaLevelId: number | null) => ({
      serial_no: 'SN-SLA-DEACT-001',
      equipment_type: 'I60XL',
      model,
      customer_id: customerAId,
      station_id: stationHnId,
      sla_level_id: slaLevelId,
      equipment_status: 'IN_USE',
    });
    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(body('Old Model', currentSlaId));
    expect(createRes.status).toBe(201);
    const id = (createRes.body as EquipmentDetailDto).id;
    const putWithSla = async (model: string, slaLevelId: number | null) =>
      request(server)
        .put(`/api/v1/equipment/${id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          ...body(model, slaLevelId),
          base_version: await versionOf(testApp.db, 'equipment', id),
        });

    await testApp.db
      .update(slaLevels)
      .set({ active: false, updated_at: new Date() })
      .where(inArray(slaLevels.id, [currentSlaId, otherSlaId]));

    // Keeping the assigned level while editing another field -> 200
    const kept = await putWithSla('New Model', currentSlaId);
    expect(kept.status).toBe(200);
    expectSafeMatch(
      kept.body,
      {
        model: 'New Model',
        sla_level_id: currentSlaId,
        sla_level: { id: currentSlaId, name: 'SLA To Deactivate 1' },
      },
      'kept body must match the expected value (body withheld)',
    );

    // Switching to another inactive or unknown level -> 422
    for (const invalidId of [otherSlaId, 999_999]) {
      const rejected = await putWithSla('Newer Model', invalidId);
      expect(rejected.status).toBe(422);
      expectSafeMatch(
        rejected.body,
        { code: 'SLA_LEVEL_INVALID' },
        'rejected body must match the expected value (body withheld)',
      );
    }

    // Once removed, the inactive level cannot be assigned again -> 422
    expect((await putWithSla('New Model', null)).status).toBe(200);
    const reassigned = await putWithSla('New Model', currentSlaId);
    expect(reassigned.status).toBe(422);
    expectSafeMatch(
      reassigned.body,
      { code: 'SLA_LEVEL_INVALID' },
      'reassigned body must match the expected value (body withheld)',
    );
  });
});
