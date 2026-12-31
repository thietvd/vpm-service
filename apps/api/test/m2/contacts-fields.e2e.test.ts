import type { ContactDto, Page } from '@vpm/shared';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { contacts } from '../../src/modules/m2-customers/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { errorOf, errorWithoutDetails, versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getMaxAuditId } from '../helpers/writer-verification.js';

interface AuditRowProjection {
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
}

describe('M2 Contacts field coverage (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let coordUser: LoggedInTestUser;
  let customerAId: number;
  let customerBId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN Contact Fields', type: 'OPT' });

    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.ctfields.coord',
      full_name: 'Coord Contact Fields',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });

    customerAId = (await insertTestCustomer(testApp.db, { name: 'Contact Fields Bank A' })).id;
    customerBId = (await insertTestCustomer(testApp.db, { name: 'Contact Fields Bank B' })).id;

    // Decoy contact stored first under customerAId so a missing contactId filter hits a different row.
    const decoyRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Decoy Contact',
        gender: 'FEMALE',
        title: 'Decoy Title',
        duty: 'Decoy Duty',
        office_phone: '024-0000-0001',
        mobile_phone: '0900000001',
        home_phone: '024-0000-0002',
        email: 'decoy.contact@example.com',
      });
    expect(decoyRes.status).toBe(201);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function countContacts(): Promise<number> {
    const [row] = await testApp.db.select({ total: sql<number>`COUNT(*)::int` }).from(contacts);
    return row?.total ?? 0;
  }

  async function getContact(customerId: number, contactId: number): Promise<ContactDto> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${customerId}/contacts?page_size=200`)
      .set('Cookie', coordUser.cookie);
    expect(res.status).toBe(200);
    const found = (res.body as Page<ContactDto>).items.find((c) => c.id === contactId);
    expectSafe(found !== undefined, 'contact must exist in GET /customers/:id/contacts');
    return found!;
  }

  async function contactAuditRows(contactId: number, afterId = 0): Promise<AuditRowProjection[]> {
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
          eq(auditLog.entity, 'contact'),
          eq(auditLog.entity_id, String(contactId)),
          gt(auditLog.id, afterId),
        ),
      )
      .orderBy(asc(auditLog.field), asc(auditLog.id));
  }

  it('T376-08: editing each of seven contact fields one by one persists all eight fields on GET and writes one audit row', async () => {
    const server = testApp.app.getHttpServer();

    const state = {
      name: 'Contact Base Name',
      gender: 'MALE' as 'MALE' | 'FEMALE',
      title: 'Old Title',
      duty: 'Old Duty',
      office_phone: '024-3000-0001',
      mobile_phone: '0900-000-001',
      home_phone: '024-3100-0001',
      email: 'contact.base@example.com',
    };

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send(state);
    expect(createRes.status).toBe(201);
    const contactId = (createRes.body as ContactDto).id;

    const edits: Array<{
      field: 'name' | 'gender' | 'title' | 'duty' | 'office_phone' | 'home_phone' | 'email';
      from: string;
      to: string;
    }> = [
      { field: 'name', from: 'Contact Base Name', to: 'Contact Renamed' },
      { field: 'gender', from: 'MALE', to: 'FEMALE' },
      { field: 'title', from: 'Old Title', to: 'New Title' },
      { field: 'duty', from: 'Old Duty', to: 'New Duty' },
      { field: 'office_phone', from: '024-3000-0001', to: '024-3000-0002' },
      { field: 'home_phone', from: '024-3100-0001', to: '024-3100-0002' },
      { field: 'email', from: 'contact.base@example.com', to: 'contact.updated@example.com' },
    ];

    for (const edit of edits) {
      const next = { ...state, [edit.field]: edit.to };
      const auditBefore = await getMaxAuditId(testApp.db);

      const putRes = await request(server)
        .put(`/api/v1/customers/${customerAId}/contacts/${contactId}`)
        .set('Cookie', coordUser.cookie)
        .set('X-CSRF-Token', coordUser.csrfToken)
        .send({
          ...next,
          base_version: await versionOf(testApp.db, 'contact', contactId),
        });
      expect(putRes.status).toBe(200);

      const fetched = await getContact(customerAId, contactId);
      expectSafe(fetched.name === next.name, 'GET contact name must match expected value');
      expectSafe(fetched.gender === next.gender, 'GET contact gender must match expected value');
      expectSafe(fetched.title === next.title, 'GET contact title must match expected value');
      expectSafe(fetched.duty === next.duty, 'GET contact duty must match expected value');
      expectSafe(
        fetched.office_phone === next.office_phone,
        'GET contact office_phone must match expected value',
      );
      expectSafe(
        fetched.mobile_phone === next.mobile_phone,
        'GET contact mobile_phone must match expected value',
      );
      expectSafe(
        fetched.home_phone === next.home_phone,
        'GET contact home_phone must match expected value',
      );
      expectSafe(fetched.email === next.email, 'GET contact email must match expected value');

      expectSafeEqual(
        await contactAuditRows(contactId, auditBefore),
        [
          {
            entity: 'contact',
            entity_id: String(contactId),
            field: edit.field,
            old_value: edit.from,
            new_value: edit.to,
          },
        ],
        'editing one contact field must write exactly one audit row with old and new values',
      );

      Object.assign(state, next);
    }
  });

  it('T376-09: rejects missing name, missing gender, and invalid gender on both POST and PUT without writing', async () => {
    const server = testApp.app.getHttpServer();

    const invalidPostPayloads: Array<Record<string, unknown>> = [
      { gender: 'MALE', mobile_phone: '0900000101' },
      { name: 'Missing Gender Contact', mobile_phone: '0900000102' },
      { name: 'Bad Gender Contact', gender: 'OTHER', mobile_phone: '0900000103' },
    ];

    for (const payload of invalidPostPayloads) {
      const beforeCount = await countContacts();
      const beforeAudit = await getMaxAuditId(testApp.db);

      const res = await request(server)
        .post(`/api/v1/customers/${customerAId}/contacts`)
        .set('Cookie', coordUser.cookie)
        .set('X-CSRF-Token', coordUser.csrfToken)
        .send(payload);
      expect(res.status).toBe(400);
      expectSafeEqual(
        errorOf({ status: res.status, body: res.body as unknown }),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'invalid contact POST must return 400 VALIDATION_FAILED',
      );
      expect(await countContacts()).toBe(beforeCount);
      expect(await getMaxAuditId(testApp.db)).toBe(beforeAudit);
    }

    const validCreate = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Valid Guard Contact',
        gender: 'FEMALE',
        mobile_phone: '0900000199',
      });
    expect(validCreate.status).toBe(201);
    const contactId = (validCreate.body as ContactDto).id;

    const invalidPutPayloads: Array<Record<string, unknown>> = [
      { gender: 'FEMALE', mobile_phone: '0900000199' },
      { name: 'Valid Guard Contact', mobile_phone: '0900000199' },
      { name: 'Valid Guard Contact', gender: 'UNKNOWN', mobile_phone: '0900000199' },
    ];

    for (const payload of invalidPutPayloads) {
      const beforeAudit = await getMaxAuditId(testApp.db);
      const res = await request(server)
        .put(`/api/v1/customers/${customerAId}/contacts/${contactId}`)
        .set('Cookie', coordUser.cookie)
        .set('X-CSRF-Token', coordUser.csrfToken)
        .send({
          ...payload,
          base_version: await versionOf(testApp.db, 'contact', contactId),
        });
      expect(res.status).toBe(400);
      expectSafeEqual(
        errorOf({ status: res.status, body: res.body as unknown }),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'invalid contact PUT must return 400 VALIDATION_FAILED',
      );

      const after = await getContact(customerAId, contactId);
      expectSafe(after.name === 'Valid Guard Contact', 'rejected PUT must preserve contact name');
      expectSafe(after.gender === 'FEMALE', 'rejected PUT must preserve contact gender');
      expectSafe(
        after.mobile_phone === '0900000199',
        'rejected PUT must preserve contact mobile_phone',
      );
      expect(await getMaxAuditId(testApp.db)).toBe(beforeAudit);
    }
  });

  it('T376-10: updating a contact through another customer path returns 404 and leaves the row and audit log unchanged', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Owner A Contact',
        gender: 'MALE',
        title: 'Lead',
        duty: 'ATM Ops',
        office_phone: '024-3222-1111',
        mobile_phone: '0900-222-111',
        home_phone: '024-3222-2222',
        email: 'owner.a@example.com',
      });
    expect(createRes.status).toBe(201);
    const contactId = (createRes.body as ContactDto).id;

    const [rowBefore] = await testApp.db.select().from(contacts).where(eq(contacts.id, contactId));
    const auditsBefore = await contactAuditRows(contactId, 0);

    const crossPut = await request(server)
      .put(`/api/v1/customers/${customerBId}/contacts/${contactId}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Hijacked Name',
        gender: 'FEMALE',
        title: 'Hijacked Title',
        duty: 'Hijacked Duty',
        office_phone: '024-9999-0000',
        mobile_phone: '0900-999-999',
        home_phone: '024-9999-1111',
        email: 'hijacked@example.com',
        base_version: await versionOf(testApp.db, 'contact', contactId),
      });
    expect(crossPut.status).toBe(404);
    expectSafeEqual(
      errorOf({ status: crossPut.status, body: crossPut.body as unknown }),
      errorWithoutDetails(404, 'NOT_FOUND'),
      'cross-customer contact PUT must return 404 NOT_FOUND without details',
    );

    const [rowAfter] = await testApp.db.select().from(contacts).where(eq(contacts.id, contactId));
    expectSafeEqual(
      rowAfter,
      rowBefore,
      'cross-customer contact PUT must leave the entire contact DB row unchanged',
    );

    const auditsAfter = await contactAuditRows(contactId, 0);
    expect(auditsAfter.length).toBe(auditsBefore.length);
    expectSafeEqual(
      auditsAfter,
      auditsBefore,
      'cross-customer contact PUT must write no audit rows',
    );
  });

  it('T376-16: trims outer spaces and strips leading single quotes while keeping interior apostrophe on contact PUT', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Contact Before Clean',
        gender: 'MALE',
        mobile_phone: '0900-333-444',
      });
    expect(createRes.status).toBe(201);
    const contactId = (createRes.body as ContactDto).id;

    const auditBefore = await getMaxAuditId(testApp.db);
    const putRes = await request(server)
      .put(`/api/v1/customers/${customerAId}/contacts/${contactId}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: "  ''O'Brien Contact  ",
        gender: 'MALE',
        mobile_phone: '0900-333-444',
        base_version: await versionOf(testApp.db, 'contact', contactId),
      });
    expect(putRes.status).toBe(200);
    expectSafe(
      (putRes.body as ContactDto).name === "O'Brien Contact",
      'PUT response must return normalized contact name keeping interior apostrophe',
    );

    const fetched = await getContact(customerAId, contactId);
    expectSafe(
      fetched.name === "O'Brien Contact",
      'GET must read back normalized contact name keeping interior apostrophe',
    );

    expectSafeEqual(
      await contactAuditRows(contactId, auditBefore),
      [
        {
          entity: 'contact',
          entity_id: String(contactId),
          field: 'name',
          old_value: 'Contact Before Clean',
          new_value: "O'Brien Contact",
        },
      ],
      'contact PUT must audit the normalized name',
    );
  });
});
