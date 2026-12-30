import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { ContactsService } from '../../src/modules/m2-customers/contacts.service.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M2 Customer Contacts (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let customerAId: number;
  let customerBId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.contact.admin',
      full_name: 'Admin Contact',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.contact.coord',
      full_name: 'Coord Contact',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.contact.eng',
      full_name: 'Eng Contact',
      roleCodes: ['ENG'],
      stationIds: [hn.id],
    });

    const resA = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Bank Alpha', register_address: '1 Street A', email: 'alpha@example.com' });
    customerAId = (resA.body as { id: number }).id;

    const resB = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Bank Beta', register_address: '2 Street B' });
    customerBId = (resB.body as { id: number }).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('rejects missing mobile_phone and allows COORD to create/update contacts with audit_log', async () => {
    const server = testApp.app.getHttpServer();

    // Missing mobile_phone -> 400
    const missingPhone = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Nguyen Van A',
        gender: 'MALE',
      });
    expect(missingPhone.status).toBe(400);
    expectSafe(
      Object.is((missingPhone.body as { code: string }).code, 'VALIDATION_FAILED'),
      'missingPhone.body.code must match the expected value (value withheld)',
    );

    // COORD creates contact -> 201 with audit_log
    const createRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: " 'Tran Thi B ",
        gender: 'FEMALE',
        title: 'GDV',
        duty: 'ATM Support',
        mobile_phone: '0900 000 123',
        office_phone: '024-3900-4567',
        home_phone: '024-3800-1111',
        email: 'tranthib@example.com',
      });
    expect(createRes.status).toBe(201);
    const contact = createRes.body as {
      id: number;
      customer_id: number;
      name: string;
      gender: string;
      mobile_phone: string;
    };
    expectSafeEqual(
      {
        customer_id: contact.customer_id,
        name: contact.name,
        gender: contact.gender,
        mobile_phone: contact.mobile_phone,
      },
      {
        customer_id: customerAId,
        name: 'Tran Thi B',
        gender: 'FEMALE',
        mobile_phone: '0900 000 123',
      },
      'created contact response must match expected fields',
    );

    const logs = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'contact'), eq(auditLog.entity_id, String(contact.id))));
    expect(logs.some((l) => l.field === 'name' && l.new_value === 'Tran Thi B')).toBe(true);
    expect(logs.some((l) => l.user_id === coordUser.id)).toBe(true);

    // Search q=000123 matches contact with mobile_phone '0900 000 123'
    const searchPhoneRes = await request(server)
      .get(`/api/v1/customers/${customerAId}/contacts?q=000123`)
      .set('Cookie', coordUser.cookie);
    expect(searchPhoneRes.status).toBe(200);
    const searchPhoneBody = searchPhoneRes.body as {
      total: number;
      items: Array<{ id: number; name: string }>;
    };
    expect(searchPhoneBody.total).toBe(1);
    expect(searchPhoneBody.items[0]?.id).toBe(contact.id);

    // Search q=39004567 matches office_phone
    const searchOfficeRes = await request(server)
      .get(`/api/v1/customers/${customerAId}/contacts?q=39004567`)
      .set('Cookie', coordUser.cookie);
    expect(searchOfficeRes.status).toBe(200);
    expect((searchOfficeRes.body as { total: number }).total).toBe(1);

    // Search q=12 (< 3 digits) should not match by phone digits
    const shortDigitsRes = await request(server)
      .get(`/api/v1/customers/${customerAId}/contacts?q=12`)
      .set('Cookie', coordUser.cookie);
    expect(shortDigitsRes.status).toBe(200);
    expect((shortDigitsRes.body as { total: number }).total).toBe(0);

    // Cross-customer update returns 404
    const crossCustomerRes = await request(server)
      .put(`/api/v1/customers/${customerBId}/contacts/${contact.id}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Tran Thi B',
        gender: 'FEMALE',
        mobile_phone: '0900 000 123',
        base_version: await versionOf(testApp.db, 'contact', contact.id),
      });
    expect(crossCustomerRes.status).toBe(404);

    // ENG gets 403
    const engRes = await request(server)
      .post(`/api/v1/customers/${customerAId}/contacts`)
      .set('Cookie', engUser.cookie)
      .set('X-CSRF-Token', engUser.csrfToken)
      .send({
        name: 'Blocked',
        gender: 'MALE',
        mobile_phone: '0900000999',
      });
    expect(engRes.status).toBe(403);

    // ContactsService.belongTo
    const contactsService = testApp.app.get(ContactsService);
    expect(await contactsService.belongTo([contact.id], customerAId)).toBe(true);
    expect(await contactsService.belongTo([contact.id], customerBId)).toBe(false);
    expect(await contactsService.belongTo([], customerAId)).toBe(true);

    // Update ALL phone fields and email so audit_log has non-null old_value AND new_value
    const updateRes = await request(server)
      .put(`/api/v1/customers/${customerAId}/contacts/${contact.id}`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        name: 'Tran Thi B',
        gender: 'FEMALE',
        title: 'GDV',
        duty: 'ATM Support',
        mobile_phone: '0900 000 999',
        office_phone: '024-3900-9999',
        home_phone: '024-3800-9999',
        email: 'tranthib.updated@example.com',
        base_version: await versionOf(testApp.db, 'contact', contact.id),
      });
    expect(updateRes.status).toBe(200);

    // Audit masking for custom role with audit.view ONLY (no customer.view)
    const roleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'AUDIT_ONLY',
        name_vi: 'Chỉ xem nhật ký',
        name_en: 'Audit Only',
        permissions: ['audit.view'],
      });
    expect(roleRes.status).toBe(201);

    const auditOnlyUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.contact.auditonly',
      full_name: 'Audit Only User',
      roleCodes: ['AUDIT_ONLY'],
      all_stations: true,
    });

    // Custom role with audit.view + customer.view (NO contact.manage) -> sees real values
    const customerViewerRoleRes = await request(server)
      .post('/api/v1/roles')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        code: 'AUDIT_CUST_VIEW',
        name_vi: 'Xem nhật ký và khách hàng',
        name_en: 'Audit + Customer View',
        permissions: ['audit.view', 'customer.view'],
      });
    expect(customerViewerRoleRes.status).toBe(201);

    const auditCustViewUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.contact.auditcustview',
      full_name: 'Audit Cust View User',
      roleCodes: ['AUDIT_CUST_VIEW'],
      all_stations: true,
    });

    const sensitiveContactFields = [
      { field: 'mobile_phone', oldVal: '0900 000 123', newVal: '0900 000 999' },
      { field: 'office_phone', oldVal: '024-3900-4567', newVal: '024-3900-9999' },
      { field: 'home_phone', oldVal: '024-3800-1111', newVal: '024-3800-9999' },
      { field: 'email', oldVal: 'tranthib@example.com', newVal: 'tranthib.updated@example.com' },
    ] as const;

    type AuditItem = { field: string; old_value: string | null; new_value: string | null };

    const auditOnlyContact = await request(server)
      .get(`/api/v1/audit?entity=contact&entity_id=${contact.id}`)
      .set('Cookie', auditOnlyUser.cookie);
    expect(auditOnlyContact.status).toBe(200);
    const auditOnlyContactItems = (auditOnlyContact.body as { items: AuditItem[] }).items;
    for (const { field } of sensitiveContactFields) {
      const updateRow = auditOnlyContactItems.find(
        (i) => i.field === field && i.old_value !== null,
      );
      expect(updateRow, `expected masked update row for ${field}`).toBeDefined();
      expectSafe(
        updateRow?.old_value === '***',
        'audit-only caller must see masked old_value on contact update',
      );
      expectSafe(
        updateRow?.new_value === '***',
        'audit-only caller must see masked new_value on contact update',
      );

      // Dòng tạo liên hệ (old_value null) cũng không được lộ giá trị mới.
      const createRow = auditOnlyContactItems.find(
        (i) => i.field === field && i.old_value === null,
      );
      expect(createRow, `expected masked create row for ${field}`).toBeDefined();
      expectSafe(
        createRow?.new_value === '***',
        'audit-only caller must see masked new_value on contact create',
      );
    }
    expectSafe(
      auditOnlyContactItems.find((i) => i.field === 'name')?.new_value === 'Tran Thi B',
      'audit-only caller must see unmasked contact name',
    );

    const auditOnlyCustomer = await request(server)
      .get(`/api/v1/audit?entity=customer&entity_id=${customerAId}`)
      .set('Cookie', auditOnlyUser.cookie);
    expect(auditOnlyCustomer.status).toBe(200);
    const auditOnlyCustItems = (auditOnlyCustomer.body as { items: AuditItem[] }).items;
    expectSafe(
      auditOnlyCustItems.find((i) => i.field === 'email')?.new_value === '***',
      'audit-only caller must see masked customer email',
    );
    expectSafe(
      auditOnlyCustItems.find((i) => i.field === 'name')?.new_value === 'Bank Alpha',
      'audit-only caller must see unmasked customer name',
    );

    // Role with audit.view + customer.view (no contact.manage), COORD, and ADMIN see real values
    for (const permitted of [auditCustViewUser, coordUser, adminUser]) {
      const contactAuditRes = await request(server)
        .get(`/api/v1/audit?entity=contact&entity_id=${contact.id}`)
        .set('Cookie', permitted.cookie);
      expect(contactAuditRes.status).toBe(200);
      const items = (contactAuditRes.body as { items: AuditItem[] }).items;
      for (const { field, oldVal, newVal } of sensitiveContactFields) {
        const updateRow = items.find((i) => i.field === field && i.old_value !== null);
        expect(updateRow, `expected unmasked update row for ${field}`).toBeDefined();
        expectSafe(
          updateRow?.old_value === oldVal,
          'permitted caller must see real old_value on contact update',
        );
        expectSafe(
          updateRow?.new_value === newVal,
          'permitted caller must see real new_value on contact update',
        );
      }

      const custAuditRes = await request(server)
        .get(`/api/v1/audit?entity=customer&entity_id=${customerAId}`)
        .set('Cookie', permitted.cookie);
      expect(custAuditRes.status).toBe(200);
      const custItems = (custAuditRes.body as { items: AuditItem[] }).items;
      expectSafe(
        custItems.find((i) => i.field === 'email')?.new_value === 'alpha@example.com',
        'permitted caller must see real customer email',
      );
    }
  });
});
