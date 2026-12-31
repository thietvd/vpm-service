import type { AuditLogDto, EquipmentDetailDto, Page } from '@vpm/shared';
import { asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M4 Equipment SLA level assignment & audit (e2e, #376)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let stationId: number;
  let customerId: number;
  let levelA: { id: number; name: string };
  let levelB: { id: number; name: string };
  let levelC: { id: number; name: string };

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const st = await insertTestStation(testApp.db, { name: 'HN M4 Assign', type: 'OPT' });
    stationId = st.id;

    const cust = await insertTestCustomer(testApp.db, { name: 'M4 Assign Bank 376' });
    customerId = cust.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.assign.admin',
      full_name: 'Admin SLA Assign',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const levels = await testApp.db
      .select({ id: slaLevels.id, name: slaLevels.name })
      .from(slaLevels)
      .orderBy(asc(slaLevels.id));
    expect(levels.length).toBeGreaterThanOrEqual(3);
    levelA = levels[0]!;
    levelB = levels[1]!;
    levelC = levels[2]!;
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function maxAuditId(): Promise<number> {
    const [row] = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1);
    return row?.id ?? 0;
  }

  async function auditRowsAfter(afterId: number) {
    const rows = await testApp.db
      .select({
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
        user_id: auditLog.user_id,
        source: auditLog.source,
      })
      .from(auditLog)
      .where(gt(auditLog.id, afterId))
      .orderBy(asc(auditLog.id));
    return rows.sort((a, b) =>
      `${a.entity}:${a.entity_id}:${a.field ?? ''}`.localeCompare(
        `${b.entity}:${b.entity_id}:${b.field ?? ''}`,
      ),
    );
  }

  it('T376-30: PUT /equipment/:id saves and audits sla_level_id across assign, change, and clear turns without affecting other equipment', async () => {
    const server = testApp.app.getHttpServer();

    // Create a decoy equipment already assigned to levelC so missing WHERE filter is caught.
    const decoyRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-M4-DECOY-376',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationId,
        sla_level_id: levelC.id,
      });
    expect(decoyRes.status).toBe(201);
    const decoy = decoyRes.body as EquipmentDetailDto;

    // Create target equipment with sla_level_id: null
    const createRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-M4-TARGET-376',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: stationId,
        sla_level_id: null,
      });
    expect(createRes.status).toBe(201);
    const created = createRes.body as EquipmentDetailDto;
    expectSafe(created.sla_level_id === null, 'initial target sla_level_id must be null');
    expectSafe(created.sla_level === null, 'initial target sla_level must be null');

    const basePayload = {
      serial_no: 'SN-M4-TARGET-376',
      terminal_no: null,
      equipment_type: 'I60XL',
      model: null,
      manufacturer: null,
      distributor: null,
      customer_id: customerId,
      branch_id: null,
      station_id: stationId,
      equipment_status: null,
      service_status: null,
      contract_no: null,
      install_date: null,
      service_date: null,
      relocation_date: null,
      manufacture_date: null,
      ship_date: null,
      warranty_start: null,
      warranty_end: null,
      software_version: null,
      firmware_version: null,
      os: null,
      os_version: null,
      note: null,
    };

    const assertDecoyUnchanged = async () => {
      const decoyGet = await request(server)
        .get(`/api/v1/equipment/${decoy.id}`)
        .set('Cookie', adminUser.cookie);
      expect(decoyGet.status).toBe(200);
      const gotDecoy = decoyGet.body as EquipmentDetailDto;
      expectSafe(
        gotDecoy.sla_level_id === levelC.id && gotDecoy.sla_level?.name === levelC.name,
        'decoy equipment sla_level must remain levelC',
      );
    };

    // Turn 1: Assign from null -> levelA
    const auditBeforeAssign = await maxAuditId();
    const assignRes = await request(server)
      .put(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...basePayload,
        sla_level_id: levelA.id,
        base_version: created.version,
      });
    expect(assignRes.status).toBe(200);
    const assigned = assignRes.body as EquipmentDetailDto;
    expectSafe(assigned.sla_level_id === levelA.id, 'PUT assign must return levelA id');
    expectSafe(assigned.sla_level?.name === levelA.name, 'PUT assign must return levelA name');
    expectSafe(assigned.version === 2, 'PUT assign must bump equipment version to 2');

    const getAfterAssign = await request(server)
      .get(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie);
    expect(getAfterAssign.status).toBe(200);
    expectSafe(
      (getAfterAssign.body as EquipmentDetailDto).sla_level_id === levelA.id &&
        (getAfterAssign.body as EquipmentDetailDto).sla_level?.name === levelA.name,
      'GET after assign must return levelA',
    );

    const [dbAfterAssign] = await testApp.db
      .select({ sla_level_id: equipment.sla_level_id })
      .from(equipment)
      .where(eq(equipment.id, created.id));
    expectSafe(dbAfterAssign?.sla_level_id === levelA.id, 'DB after assign must store levelA id');

    expectSafeEqual(
      await auditRowsAfter(auditBeforeAssign),
      [
        {
          entity: 'equipment',
          entity_id: String(created.id),
          field: 'sla_level_id',
          old_value: null,
          new_value: String(levelA.id),
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'assign turn must write exact sla_level_id audit row (null -> levelA)',
    );
    await assertDecoyUnchanged();

    // Turn 2: Change from levelA -> levelB
    const auditBeforeChange = await maxAuditId();
    const changeRes = await request(server)
      .put(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...basePayload,
        sla_level_id: levelB.id,
        base_version: assigned.version,
      });
    expect(changeRes.status).toBe(200);
    const changed = changeRes.body as EquipmentDetailDto;
    expectSafe(changed.sla_level_id === levelB.id, 'PUT change must return levelB id');
    expectSafe(changed.sla_level?.name === levelB.name, 'PUT change must return levelB name');
    expectSafe(changed.version === 3, 'PUT change must bump equipment version to 3');

    const getAfterChange = await request(server)
      .get(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie);
    expect(getAfterChange.status).toBe(200);
    expectSafe(
      (getAfterChange.body as EquipmentDetailDto).sla_level_id === levelB.id &&
        (getAfterChange.body as EquipmentDetailDto).sla_level?.name === levelB.name,
      'GET after change must return levelB',
    );

    const [dbAfterChange] = await testApp.db
      .select({ sla_level_id: equipment.sla_level_id })
      .from(equipment)
      .where(eq(equipment.id, created.id));
    expectSafe(dbAfterChange?.sla_level_id === levelB.id, 'DB after change must store levelB id');

    expectSafeEqual(
      await auditRowsAfter(auditBeforeChange),
      [
        {
          entity: 'equipment',
          entity_id: String(created.id),
          field: 'sla_level_id',
          old_value: String(levelA.id),
          new_value: String(levelB.id),
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'change turn must write exact sla_level_id audit row (levelA -> levelB)',
    );
    await assertDecoyUnchanged();

    // Turn 3: Clear from levelB -> null
    const auditBeforeClear = await maxAuditId();
    const clearRes = await request(server)
      .put(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...basePayload,
        sla_level_id: null,
        base_version: changed.version,
      });
    expect(clearRes.status).toBe(200);
    const cleared = clearRes.body as EquipmentDetailDto;
    expectSafe(cleared.sla_level_id === null, 'PUT clear must return null sla_level_id');
    expectSafe(cleared.sla_level === null, 'PUT clear must return null sla_level');
    expectSafe(cleared.version === 4, 'PUT clear must bump equipment version to 4');

    const getAfterClear = await request(server)
      .get(`/api/v1/equipment/${created.id}`)
      .set('Cookie', adminUser.cookie);
    expect(getAfterClear.status).toBe(200);
    expectSafe(
      (getAfterClear.body as EquipmentDetailDto).sla_level_id === null &&
        (getAfterClear.body as EquipmentDetailDto).sla_level === null,
      'GET after clear must return null sla_level',
    );

    const [dbAfterClear] = await testApp.db
      .select({ sla_level_id: equipment.sla_level_id })
      .from(equipment)
      .where(eq(equipment.id, created.id));
    expectSafe(dbAfterClear?.sla_level_id === null, 'DB after clear must store null sla_level_id');

    expectSafeEqual(
      await auditRowsAfter(auditBeforeClear),
      [
        {
          entity: 'equipment',
          entity_id: String(created.id),
          field: 'sla_level_id',
          old_value: String(levelB.id),
          new_value: null,
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'clear turn must write exact sla_level_id audit row (levelB -> null)',
    );
    await assertDecoyUnchanged();

    // Verify GET /equipment/:id/log exposes all three sla_level_id transitions
    const logRes = await request(server)
      .get(`/api/v1/equipment/${created.id}/log?page=1&page_size=50`)
      .set('Cookie', adminUser.cookie);
    expect(logRes.status).toBe(200);
    const slaLogs = (logRes.body as Page<AuditLogDto>).items
      .filter((row) => row.field === 'sla_level_id')
      .map((row) => ({ from: row.old_value, to: row.new_value }));
    expectSafeEqual(
      slaLogs,
      [
        { from: String(levelB.id), to: null },
        { from: String(levelA.id), to: String(levelB.id) },
        { from: null, to: String(levelA.id) },
      ],
      'equipment log API must return all three sla_level_id transitions in reverse chronological order',
    );
  });
});
