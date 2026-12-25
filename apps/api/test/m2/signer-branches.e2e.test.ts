import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userBranches } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M2 CUSTOMER_SIGNER user_branch integration (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let hnId: number;
  let customerAId: number;
  let customerBId: number;
  let branchA1Id: number;
  let branchA2Id: number;
  let branchB1Id: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    hnId = hn.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.signer.admin',
      full_name: 'Admin Signer',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const custA = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Bank A', register_address: 'Addr A' });
    customerAId = (custA.body as { id: number }).id;

    const custB = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Bank B', register_address: 'Addr B' });
    customerBId = (custB.body as { id: number }).id;

    const bA1 = await request(server)
      .post(`/api/v1/customers/${customerAId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Branch A1', type: 'ONSITE' });
    branchA1Id = (bA1.body as { id: number }).id;

    const bA2 = await request(server)
      .post(`/api/v1/customers/${customerAId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Branch A2', type: 'OFFSITE' });
    branchA2Id = (bA2.body as { id: number }).id;

    const bB1 = await request(server)
      .post(`/api/v1/customers/${customerBId}/branches`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Branch B1', type: 'ONSITE' });
    branchB1Id = (bB1.body as { id: number }).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('creates CUSTOMER_SIGNER with valid branch_ids and populates user_branch immediately', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'signer.a.branches',
        full_name: 'Signer Bank A',
        role_codes: ['CUSTOMER_SIGNER'],
        customer_id: customerAId,
        branch_ids: [branchA2Id, branchA1Id],
      });
    expect(createRes.status).toBe(201);
    const created = (createRes.body as { user: { id: number; branch_ids: number[] } }).user;
    expect(created.branch_ids).toEqual([branchA1Id, branchA2Id]);

    const rows = await testApp.db
      .select({ branch_id: userBranches.branch_id })
      .from(userBranches)
      .where(eq(userBranches.user_id, created.id));
    expect(rows.map((r) => r.branch_id).sort((a, b) => a - b)).toEqual([branchA1Id, branchA2Id]);

    // Changing customer_id without branch_ids deletes old user_branch rows
    const switchCustRes = await request(server)
      .put(`/api/v1/users/${created.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        full_name: 'Signer Bank B',
        locale: 'vi',
        role_codes: ['CUSTOMER_SIGNER'],
        station_ids: [],
        all_stations: false,
        customer_id: customerBId,
        locked: false,
        base_version: await versionOf(testApp.db, 'user', created.id),
      });
    expect(switchCustRes.status).toBe(200);
    expect((switchCustRes.body as { branch_ids: number[] }).branch_ids).toEqual([]);

    const rowsAfter = await testApp.db
      .select({ branch_id: userBranches.branch_id })
      .from(userBranches)
      .where(eq(userBranches.user_id, created.id));
    expect(rowsAfter).toEqual([]);
  });

  it('enforces CUSTOMER_NOT_FOUND, BRANCH_NOT_OF_CUSTOMER, and CUSTOMER_ONLY_FOR_SIGNER on branch_ids', async () => {
    const server = testApp.app.getHttpServer();

    // Nonexistent customer_id -> 422 CUSTOMER_NOT_FOUND
    const missingCust = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'signer.missing.cust',
        full_name: 'Signer Missing Cust',
        role_codes: ['CUSTOMER_SIGNER'],
        customer_id: 999_999,
      });
    expect(missingCust.status).toBe(422);
    expect((missingCust.body as { code: string }).code).toBe('CUSTOMER_NOT_FOUND');

    // Branch belonging to another customer -> 422 BRANCH_NOT_OF_CUSTOMER
    const wrongBranch = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'signer.wrong.branch',
        full_name: 'Signer Wrong Branch',
        role_codes: ['CUSTOMER_SIGNER'],
        customer_id: customerAId,
        branch_ids: [branchB1Id],
      });
    expect(wrongBranch.status).toBe(422);
    expect((wrongBranch.body as { code: string }).code).toBe('BRANCH_NOT_OF_CUSTOMER');

    // Non-signer sending branch_ids -> 422 CUSTOMER_ONLY_FOR_SIGNER
    const nonSignerBranch = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'coord.with.branch',
        full_name: 'Coord With Branch',
        role_codes: ['COORD'],
        station_ids: [hnId],
        all_stations: false,
        branch_ids: [branchA1Id],
      });
    expect(nonSignerBranch.status).toBe(422);
    expect((nonSignerBranch.body as { code: string }).code).toBe('CUSTOMER_ONLY_FOR_SIGNER');

    // Non-signer sending empty branch_ids: [] on POST -> 422 CUSTOMER_ONLY_FOR_SIGNER
    const nonSignerEmptyBranchPost = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'coord.with.empty.branch',
        full_name: 'Coord With Empty Branch',
        role_codes: ['COORD'],
        station_ids: [hnId],
        all_stations: false,
        branch_ids: [],
      });
    expect(nonSignerEmptyBranchPost.status).toBe(422);
    expect((nonSignerEmptyBranchPost.body as { code: string }).code).toBe(
      'CUSTOMER_ONLY_FOR_SIGNER',
    );

    // Create valid COORD, then PUT with branch_ids: [] -> 422 CUSTOMER_ONLY_FOR_SIGNER
    const validCoordRes = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'coord.valid.put.check',
        full_name: 'Coord Valid',
        role_codes: ['COORD'],
        station_ids: [hnId],
        all_stations: false,
      });
    expect(validCoordRes.status).toBe(201);
    const validCoordId = (validCoordRes.body as { user: { id: number } }).user.id;

    const nonSignerEmptyBranchPut = await request(server)
      .put(`/api/v1/users/${validCoordId}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        full_name: 'Coord Valid',
        locale: 'vi',
        role_codes: ['COORD'],
        station_ids: [hnId],
        all_stations: false,
        locked: false,
        branch_ids: [],
        base_version: await versionOf(testApp.db, 'user', validCoordId),
      });
    expect(nonSignerEmptyBranchPut.status).toBe(422);
    expect((nonSignerEmptyBranchPut.body as { code: string }).code).toBe(
      'CUSTOMER_ONLY_FOR_SIGNER',
    );

    // Signer sending branch_ids: [] is still valid (means all branches of customer)
    const signerEmptyBranches = await request(server)
      .post('/api/v1/users')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        username: 'signer.all.branches',
        full_name: 'Signer All Branches',
        role_codes: ['CUSTOMER_SIGNER'],
        customer_id: customerAId,
        branch_ids: [],
      });
    expect(signerEmptyBranches.status).toBe(201);
    expect(
      (signerEmptyBranches.body as { user: { branch_ids: number[] } }).user.branch_ids,
    ).toEqual([]);
  });
});
