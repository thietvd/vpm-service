import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M2 Customer Config (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cfg.admin',
      full_name: 'Admin Config',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cfg.coord',
      full_name: 'Coord Config',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });

    const createCust = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Config Bank', register_address: '1 Config Street' });
    customerId = (createCust.body as { id: number }).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('returns default config without signature_stage, enforces ADMIN-only access, validates strict schema, and masks audit for COORD', async () => {
    const server = testApp.app.getHttpServer();

    // GET on new customer -> is_default: true, 2 default D10 rules, no signature_stage
    const defaultRes = await request(server)
      .get(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie);
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body).not.toHaveProperty('signature_stage');
    expect(defaultRes.body).toEqual({
      bank_notify_config: {
        to: [],
        cc: [],
        events: {
          NEW: false,
          ASSIGN: false,
          PAUSE: false,
          ARRIVED: false,
          SOLVING: false,
          SOLVED: false,
          APPROVAL: false,
        },
      },
      d10_review_rules: [
        { match: 'prefix', pattern: 'Laser Printer' },
        { match: 'contains', pattern: 'Open slow transaction' },
      ],
      is_default: true,
    });

    // COORD GET -> 403
    const coordGet = await request(server)
      .get(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', coordUser.cookie);
    expect(coordGet.status).toBe(403);

    const validPayload = {
      bank_notify_config: {
        to: ['ops@example.com'],
        cc: ['mgr@example.com'],
        events: {
          NEW: true,
          ASSIGN: true,
          PAUSE: false,
          ARRIVED: true,
          SOLVING: false,
          SOLVED: true,
          APPROVAL: true,
        },
      },
      d10_review_rules: [{ match: 'prefix', pattern: 'Receipt Printer' }],
    };

    // PUT sending signature_stage -> 400 (Chủ dự án chốt 15/12/2026)
    const sigStageRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...validPayload,
        signature_stage: 'BOTH',
      });
    expect(sigStageRes.status).toBe(400);
    expect((sigStageRes.body as { code: string }).code).toBe('VALIDATION_FAILED');

    // PUT with unknown event CLOSE -> 400
    const badEventRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...validPayload,
        bank_notify_config: {
          ...validPayload.bank_notify_config,
          events: {
            ...validPayload.bank_notify_config.events,
            CLOSE: true,
          },
        },
      });
    expect(badEventRes.status).toBe(400);

    // PUT with match: 'regex' -> 400
    const badMatchRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...validPayload,
        d10_review_rules: [{ match: 'regex', pattern: 'foo.*' }],
      });
    expect(badMatchRes.status).toBe(400);

    // Valid PUT -> 200 and GET returns saved values with is_default: false
    const saveRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(validPayload);
    expect(saveRes.status).toBe(200);
    expect(saveRes.body).not.toHaveProperty('signature_stage');
    expect(saveRes.body).toEqual({
      ...validPayload,
      is_default: false,
    });

    const afterGet = await request(server)
      .get(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie);
    expect(afterGet.status).toBe(200);
    expect(afterGet.body).toEqual({
      ...validPayload,
      is_default: false,
    });

    // Audit masking: COORD sees '***', ADMIN sees actual values
    const coordAudit = await request(server)
      .get('/api/v1/audit?entity=customer_config')
      .set('Cookie', coordUser.cookie);
    expect(coordAudit.status).toBe(200);
    const coordItems = (coordAudit.body as { items: Array<{ new_value: string | null }> }).items;
    expect(coordItems.length).toBeGreaterThan(0);
    for (const item of coordItems) {
      if (item.new_value !== null) {
        expect(item.new_value).toBe('***');
      }
    }

    const adminAudit = await request(server)
      .get('/api/v1/audit?entity=customer_config')
      .set('Cookie', adminUser.cookie);
    expect(adminAudit.status).toBe(200);
    const adminItems = (
      adminAudit.body as { items: Array<{ field: string; new_value: string | null }> }
    ).items;
    expect(
      adminItems.some(
        (item) =>
          item.field === 'bank_notify_config' &&
          item.new_value !== null &&
          item.new_value.includes('ops@example.com'),
      ),
    ).toBe(true);
  });
});
