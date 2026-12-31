import type { ContactDto, EquipmentDetailDto } from '@vpm/shared';
import { and, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { errorOf, errorWithoutDetails } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createCustomRole, getMaxAuditId } from '../helpers/writer-verification.js';

describe('M3 Equipment contacts permission & scope guards (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let eqManagerWithoutContactPerm: LoggedInTestUser;
  let coordHn: LoggedInTestUser;
  let contact1Id: number;
  let contact2Id: number;
  let eqHnId: number;
  let eqHcmId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Guard Station', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Guard Station', type: 'OPT' });

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.ctguard.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const noContactManageRole = await createCustomRole(testApp.db, {
      code: 'EQ_NO_CONTACT_MANAGE',
      permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
    });

    eqManagerWithoutContactPerm = await createAndLoginUser(testApp.db, server, {
      username: 'm3.ctguard.eqmgr',
      all_stations: true,
      roleCodes: [noContactManageRole.code],
    });

    coordHn = await createAndLoginUser(testApp.db, server, {
      username: 'm3.ctguard.coordhn',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });

    const customer = await insertTestCustomer(testApp.db, { name: 'Equipment Guard Bank' });

    const c1 = await request(server)
      .post(`/api/v1/customers/${customer.id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Guard Contact 1', gender: 'MALE', mobile_phone: '0900-700-001' });
    expect(c1.status).toBe(201);
    contact1Id = (c1.body as ContactDto).id;

    const c2 = await request(server)
      .post(`/api/v1/customers/${customer.id}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Guard Contact 2', gender: 'FEMALE', mobile_phone: '0900-700-002' });
    expect(c2.status).toBe(201);
    contact2Id = (c2.body as ContactDto).id;

    const createHn = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CTGUARD-HN',
        equipment_type: 'I60XL',
        customer_id: customer.id,
        station_id: hn.id,
        equipment_status: 'IN_USE',
      });
    expect(createHn.status).toBe(201);
    eqHnId = (createHn.body as EquipmentDetailDto).id;

    const createHcm = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-CTGUARD-HCM',
        equipment_type: 'I60XL',
        customer_id: customer.id,
        station_id: hcm.id,
        equipment_status: 'IN_USE',
      });
    expect(createHcm.status).toBe(201);
    eqHcmId = (createHcm.body as EquipmentDetailDto).id;

    // Seed distinct initial contact sets on the two machines so a missing equipment_id filter is caught.
    const seedHn = await request(server)
      .put(`/api/v1/equipment/${eqHnId}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contact1Id], base_contact_ids: [] });
    expect(seedHn.status).toBe(200);

    const seedHcm = await request(server)
      .put(`/api/v1/equipment/${eqHcmId}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ contact_ids: [contact2Id], base_contact_ids: [] });
    expect(seedHcm.status).toBe(200);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function linkedContactIdsFromApi(equipmentId: number): Promise<number[]> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/equipment/${equipmentId}/contacts`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return (res.body as ContactDto[]).map((c) => c.id);
  }

  async function linkedContactIdsFromDb(equipmentId: number): Promise<number[]> {
    const rows = await testApp.db
      .select({ contact_id: equipmentContacts.contact_id })
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, equipmentId));
    return rows.map((r) => r.contact_id);
  }

  it('T376-11: PUT /equipment/:id/contacts without contact.manage returns 403 and keeps existing links unchanged', async () => {
    const server = testApp.app.getHttpServer();
    const auditBefore = await getMaxAuditId(testApp.db);

    const res = await request(server)
      .put(`/api/v1/equipment/${eqHnId}/contacts`)
      .set('Cookie', eqManagerWithoutContactPerm.cookie)
      .set('X-CSRF-Token', eqManagerWithoutContactPerm.csrfToken)
      .send({ contact_ids: [contact2Id], base_contact_ids: [contact1Id] });
    expect(res.status).toBe(403);
    expectSafeEqual(
      errorOf({ status: res.status, body: res.body as unknown }),
      errorWithoutDetails(403, 'FORBIDDEN'),
      'PUT /equipment/:id/contacts without contact.manage must return 403 FORBIDDEN',
    );

    expectExactIdSet(
      await linkedContactIdsFromApi(eqHnId),
      [contact1Id],
      'GET /equipment/:id/contacts must keep original links after 403',
    );
    expectExactIdSet(
      await linkedContactIdsFromDb(eqHnId),
      [contact1Id],
      'DB equipment_contact must keep original links after 403',
    );

    const newAudits = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'equipment_contact'),
          eq(auditLog.entity_id, String(eqHnId)),
          gt(auditLog.id, auditBefore),
        ),
      );
    expect(newAudits.length).toBe(0);
  });

  it('T376-12: PUT /equipment/:id/contacts for out-of-scope equipment returns 404 and keeps existing links unchanged', async () => {
    const server = testApp.app.getHttpServer();
    const auditBefore = await getMaxAuditId(testApp.db);

    const res = await request(server)
      .put(`/api/v1/equipment/${eqHcmId}/contacts`)
      .set('Cookie', coordHn.cookie)
      .set('X-CSRF-Token', coordHn.csrfToken)
      .send({ contact_ids: [contact1Id], base_contact_ids: [contact2Id] });
    expect(res.status).toBe(404);
    expectSafeEqual(
      errorOf({ status: res.status, body: res.body as unknown }),
      errorWithoutDetails(404, 'NOT_FOUND'),
      'out-of-scope PUT /equipment/:id/contacts must return 404 NOT_FOUND',
    );

    expectExactIdSet(
      await linkedContactIdsFromApi(eqHcmId),
      [contact2Id],
      'GET /equipment/:id/contacts must keep original links after 404',
    );
    expectExactIdSet(
      await linkedContactIdsFromDb(eqHcmId),
      [contact2Id],
      'DB equipment_contact must keep original links after 404',
    );

    const newAudits = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'equipment_contact'),
          eq(auditLog.entity_id, String(eqHcmId)),
          gt(auditLog.id, auditBefore),
        ),
      );
    expect(newAudits.length).toBe(0);
  });
});
