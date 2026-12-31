import type { BranchDto, ContactDto, Page } from '@vpm/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { errorOf, versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getMaxAuditId } from '../helpers/writer-verification.js';

interface AuditRowProjection {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

describe('M2 Branches field coverage (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.brfields.admin',
      full_name: 'Admin Branch Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    customerId = (await insertTestCustomer(testApp.db, { name: 'Branch Fields Bank' })).id;

    // Decoy branch & contact stored first so a missing id filter hits a different row.
    const decoyBranchRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Decoy Branch',
        address: '999 Decoy Branch St',
        type: 'TEST',
        cit_company: 'Decoy CIT',
        latitude: 1.5,
        longitude: 2.5,
      });
    expect(decoyBranchRes.status).toBe(201);

    const decoyContactRes = await request(server)
      .post(`/api/v1/customers/${customerId}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'Decoy Branch Contact',
        gender: 'FEMALE',
        mobile_phone: '0900000002',
      });
    expect(decoyContactRes.status).toBe(201);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function countBranches(): Promise<number> {
    const [row] = await testApp.db.select({ total: sql<number>`COUNT(*)::int` }).from(branches);
    return row?.total ?? 0;
  }

  async function getBranch(branchId: number): Promise<BranchDto> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    const found = (res.body as BranchDto[]).find((b) => b.id === branchId);
    expectSafe(found !== undefined, 'branch must exist in GET /customers/:id/branches');
    return found!;
  }

  async function getContact(contactId: number): Promise<ContactDto> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${customerId}/contacts?page_size=200`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    const found = (res.body as Page<ContactDto>).items.find((c) => c.id === contactId);
    expectSafe(found !== undefined, 'contact must exist in GET /customers/:id/contacts');
    return found!;
  }

  async function branchAuditRows(branchId: number, afterId = 0): Promise<AuditRowProjection[]> {
    return testApp.db
      .select({
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'branch'),
          eq(auditLog.entity_id, String(branchId)),
          gt(auditLog.id, afterId),
        ),
      )
      .orderBy(asc(auditLog.field), asc(auditLog.id));
  }

  it('T376-15: trims outer spaces and strips leading single quotes while keeping interior apostrophe on branch PUT', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN Before Clean' });
    expect(createRes.status).toBe(201);
    const branchId = (createRes.body as BranchDto).id;

    const auditBefore = await getMaxAuditId(testApp.db);
    const putRes = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: "  ''CN O'Hare  ",
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(putRes.status).toBe(200);
    expectSafe(
      (putRes.body as BranchDto).name === "CN O'Hare",
      'PUT response must return normalized branch name keeping interior apostrophe',
    );

    const fetched = await getBranch(branchId);
    expectSafe(
      fetched.name === "CN O'Hare",
      'GET must read back normalized branch name keeping interior apostrophe',
    );

    expectSafeEqual(
      await branchAuditRows(branchId, auditBefore),
      [
        {
          entity: 'branch',
          entity_id: String(branchId),
          field: 'name',
          old_value: 'CN Before Clean',
          new_value: "CN O'Hare",
        },
      ],
      'branch PUT must audit the normalized name',
    );
  });

  it('T376-17: reads back normalized branch and contact names via GET after POST', async () => {
    const server = testApp.app.getHttpServer();

    const branchPost = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: "  ''CN Da'Nang  " });
    expect(branchPost.status).toBe(201);
    const branchId = (branchPost.body as BranchDto).id;

    const fetchedBranch = await getBranch(branchId);
    expectSafe(
      fetchedBranch.name === "CN Da'Nang",
      'GET branch must read back trimmed and leading-quote-stripped name keeping interior apostrophe',
    );

    const contactPost = await request(server)
      .post(`/api/v1/customers/${customerId}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: "  ''Le O'Neil  ",
        gender: 'MALE',
        mobile_phone: '0900-555-666',
      });
    expect(contactPost.status).toBe(201);
    const contactId = (contactPost.body as ContactDto).id;

    const fetchedContact = await getContact(contactId);
    expectSafe(
      fetchedContact.name === "Le O'Neil",
      'GET contact must read back trimmed and leading-quote-stripped name keeping interior apostrophe',
    );
  });

  it('T376-18: editing branch latitude and longitude separately persists on GET and writes old/new audit rows', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Coords Edit',
        address: '10 Duong Coords',
        type: 'ONSITE',
        cit_company: 'CIT Alpha',
        latitude: 21.028511,
        longitude: 105.804817,
      });
    expect(createRes.status).toBe(201);
    const branchId = (createRes.body as BranchDto).id;

    // 1. Edit only latitude
    const auditBeforeLat = await getMaxAuditId(testApp.db);
    const putLat = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Coords Edit',
        address: '10 Duong Coords',
        type: 'ONSITE',
        cit_company: 'CIT Alpha',
        latitude: 10.776889,
        longitude: 105.804817,
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(putLat.status).toBe(200);

    const afterLat = await getBranch(branchId);
    expectSafe(afterLat.latitude === 10.776889, 'GET must return updated latitude');
    expectSafe(
      afterLat.longitude === 105.804817,
      'longitude must stay unchanged after latitude edit',
    );
    expectSafeEqual(
      await branchAuditRows(branchId, auditBeforeLat),
      [
        {
          entity: 'branch',
          entity_id: String(branchId),
          field: 'latitude',
          old_value: '21.028511',
          new_value: '10.776889',
        },
      ],
      'latitude edit must write exactly one audit row with old and new latitude',
    );

    // 2. Edit only longitude
    const auditBeforeLng = await getMaxAuditId(testApp.db);
    const putLng = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Coords Edit',
        address: '10 Duong Coords',
        type: 'ONSITE',
        cit_company: 'CIT Alpha',
        latitude: 10.776889,
        longitude: 106.700806,
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(putLng.status).toBe(200);

    const afterLng = await getBranch(branchId);
    expectSafe(
      afterLng.latitude === 10.776889,
      'latitude must stay unchanged after longitude edit',
    );
    expectSafe(afterLng.longitude === 106.700806, 'GET must return updated longitude');
    expectSafeEqual(
      await branchAuditRows(branchId, auditBeforeLng),
      [
        {
          entity: 'branch',
          entity_id: String(branchId),
          field: 'longitude',
          old_value: '105.804817',
          new_value: '106.700806',
        },
      ],
      'longitude edit must write exactly one audit row with old and new longitude',
    );
  });

  it('T376-19: editing branch address and cit_company separately persists on GET and writes old/new audit rows', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Addr CIT Edit',
        address: '10 Old Branch St',
        type: 'OFFSITE',
        cit_company: 'Old CIT Corp',
        latitude: 16.054407,
        longitude: 108.202167,
      });
    expect(createRes.status).toBe(201);
    const branchId = (createRes.body as BranchDto).id;

    // 1. Edit only address
    const auditBeforeAddr = await getMaxAuditId(testApp.db);
    const putAddr = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Addr CIT Edit',
        address: '20 New Branch St',
        type: 'OFFSITE',
        cit_company: 'Old CIT Corp',
        latitude: 16.054407,
        longitude: 108.202167,
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(putAddr.status).toBe(200);

    const afterAddr = await getBranch(branchId);
    expectSafe(afterAddr.address === '20 New Branch St', 'GET must return updated branch address');
    expectSafe(
      afterAddr.cit_company === 'Old CIT Corp',
      'cit_company must stay unchanged after address edit',
    );
    expectSafeEqual(
      await branchAuditRows(branchId, auditBeforeAddr),
      [
        {
          entity: 'branch',
          entity_id: String(branchId),
          field: 'address',
          old_value: '10 Old Branch St',
          new_value: '20 New Branch St',
        },
      ],
      'branch address edit must write exactly one audit row with old and new address',
    );

    // 2. Edit only cit_company
    const auditBeforeCit = await getMaxAuditId(testApp.db);
    const putCit = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Addr CIT Edit',
        address: '20 New Branch St',
        type: 'OFFSITE',
        cit_company: 'New CIT Corp',
        latitude: 16.054407,
        longitude: 108.202167,
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(putCit.status).toBe(200);

    const afterCit = await getBranch(branchId);
    expectSafe(
      afterCit.address === '20 New Branch St',
      'address must stay unchanged after cit_company edit',
    );
    expectSafe(
      afterCit.cit_company === 'New CIT Corp',
      'GET must return updated branch cit_company',
    );
    expectSafeEqual(
      await branchAuditRows(branchId, auditBeforeCit),
      [
        {
          entity: 'branch',
          entity_id: String(branchId),
          field: 'cit_company',
          old_value: 'Old CIT Corp',
          new_value: 'New CIT Corp',
        },
      ],
      'branch cit_company edit must write exactly one audit row with old and new cit_company',
    );
  });

  it('T376-20: rejects missing branch name on POST and PUT without writing', async () => {
    const server = testApp.app.getHttpServer();

    const countBeforePost = await countBranches();
    const auditBeforePost = await getMaxAuditId(testApp.db);
    const badPost = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ address: 'No Name Address' });
    expect(badPost.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: badPost.status, body: badPost.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'POST branch without name must return 400 VALIDATION_FAILED',
    );
    expect(await countBranches()).toBe(countBeforePost);
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforePost);

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'CN Required Guard', address: 'Initial Addr' });
    expect(createRes.status).toBe(201);
    const branchId = (createRes.body as BranchDto).id;

    const auditBeforePut = await getMaxAuditId(testApp.db);
    const badPut = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        address: 'Should Not Save Addr',
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(badPut.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: badPut.status, body: badPut.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'PUT branch without name must return 400 VALIDATION_FAILED',
    );

    const afterPut = await getBranch(branchId);
    expectSafe(afterPut.name === 'CN Required Guard', 'rejected PUT must preserve branch name');
    expectSafe(afterPut.address === 'Initial Addr', 'rejected PUT must preserve branch address');
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforePut);
  });

  it('T376-21: accepts exact -90, -180, 180 boundaries and rejects latitude < -90 and longitude outside ±180 without writing', async () => {
    const server = testApp.app.getHttpServer();

    // Exact boundary values accepted on POST and read back via GET
    const minBoundaryRes = await request(server)
      .post(`/api/v1/customers/${customerId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Min Boundary',
        latitude: -90,
        longitude: -180,
      });
    expect(minBoundaryRes.status).toBe(201);
    const branchId = (minBoundaryRes.body as BranchDto).id;
    const minFetched = await getBranch(branchId);
    expectSafe(minFetched.latitude === -90, 'GET must read back exact latitude -90');
    expectSafe(minFetched.longitude === -180, 'GET must read back exact longitude -180');

    // Exact upper longitude boundary 180 accepted on PUT and read back via GET
    const maxBoundaryRes = await request(server)
      .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        name: 'CN Min Boundary',
        latitude: -90,
        longitude: 180,
        base_version: await versionOf(testApp.db, 'branch', branchId),
      });
    expect(maxBoundaryRes.status).toBe(200);
    const maxFetched = await getBranch(branchId);
    expectSafe(maxFetched.latitude === -90, 'GET must keep exact latitude -90');
    expectSafe(maxFetched.longitude === 180, 'GET must read back exact longitude 180');

    const outOfBoundsCases: Array<{ latitude: number; longitude: number }> = [
      { latitude: -90.000001, longitude: 0 },
      { latitude: 0, longitude: -180.000001 },
      { latitude: 0, longitude: 180.000001 },
    ];

    for (const coords of outOfBoundsCases) {
      const beforeCount = await countBranches();
      const beforeAudit = await getMaxAuditId(testApp.db);

      const postRes = await request(server)
        .post(`/api/v1/customers/${customerId}/branches`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: 'CN Out Of Bounds',
          latitude: coords.latitude,
          longitude: coords.longitude,
        });
      expect(postRes.status).toBe(400);
      expectSafeEqual(
        errorOf({ status: postRes.status, body: postRes.body as unknown }),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'out-of-bounds POST coordinates must return 400 VALIDATION_FAILED',
      );
      expect(await countBranches()).toBe(beforeCount);
      expect(await getMaxAuditId(testApp.db)).toBe(beforeAudit);

      const putRes = await request(server)
        .put(`/api/v1/customers/${customerId}/branches/${branchId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          name: 'CN Min Boundary',
          latitude: coords.latitude,
          longitude: coords.longitude,
          base_version: await versionOf(testApp.db, 'branch', branchId),
        });
      expect(putRes.status).toBe(400);
      expectSafeEqual(
        errorOf({ status: putRes.status, body: putRes.body as unknown }),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'out-of-bounds PUT coordinates must return 400 VALIDATION_FAILED',
      );
      const afterPut = await getBranch(branchId);
      expectSafe(afterPut.latitude === -90, 'rejected PUT must keep previous latitude');
      expectSafe(afterPut.longitude === 180, 'rejected PUT must keep previous longitude');
      expect(await getMaxAuditId(testApp.db)).toBe(beforeAudit);
    }
  });
});
