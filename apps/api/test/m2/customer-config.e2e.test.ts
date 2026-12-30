import { isDeepStrictEqual } from 'node:util';
import type { CustomerConfigDto } from '@vpm/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { configVersionOf, errorOf, staleVersion } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';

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
    expectSafe(
      !Object.hasOwn(defaultRes.body as object, 'signature_stage'),
      'GET default config must not return signature_stage',
    );
    expectSafe(
      Object.is((defaultRes.body as CustomerConfigDto).version, null),
      'defaultRes.body.version must match the expected value (value withheld)',
    );
    expectSafe(
      isDeepStrictEqual(defaultRes.body, {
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
        version: null,
      }),
      'GET config must return exactly the default config',
    );

    // COORD GET -> 403, COORD PUT with valid CSRF -> 403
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

    const coordPut = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ ...validPayload, base_version: await configVersionOf(testApp.db, customerId) });
    expect(coordPut.status).toBe(403);

    // PUT sending signature_stage -> 400 (Chủ dự án chốt 15/12/2026)
    const sigStageRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...validPayload,
        signature_stage: 'BOTH',
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(sigStageRes.status).toBe(400);
    expectSafe(
      Object.is((sigStageRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'sigStageRes.body.code must match the expected value (value withheld)',
    );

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
        base_version: await configVersionOf(testApp.db, customerId),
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
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(badMatchRes.status).toBe(400);

    // PUT with whitespace-only pattern -> 400
    const blankPatternRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        ...validPayload,
        d10_review_rules: [{ match: 'prefix', pattern: '   ' }],
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(blankPatternRes.status).toBe(400);

    // PUT with leading single quotes and spaces -> normalized via normalizeText
    const normalizedSaveRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: [" 'ops@example.com "],
          cc: ["''mgr@example.com "],
          events: validPayload.bank_notify_config.events,
        },
        d10_review_rules: [{ match: 'prefix', pattern: " 'Laser Printer " }],
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(normalizedSaveRes.status).toBe(200);
    expectSafe(
      !Object.hasOwn(normalizedSaveRes.body as object, 'signature_stage'),
      'PUT config must not return signature_stage',
    );
    expect((normalizedSaveRes.body as CustomerConfigDto).version).toBe(1);
    expectSafe(
      isDeepStrictEqual(normalizedSaveRes.body, {
        bank_notify_config: {
          to: ['ops@example.com'],
          cc: ['mgr@example.com'],
          events: validPayload.bank_notify_config.events,
        },
        d10_review_rules: [{ match: 'prefix', pattern: 'Laser Printer' }],
        is_default: false,
        version: 1,
      }),
      'PUT config must return exactly the normalized config',
    );

    // Repeated PUT with identical structure (different key order) -> no new audit rows
    const auditBeforeRepeat = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=${customerId}`)
      .set('Cookie', adminUser.cookie);
    const countBeforeRepeat = (auditBeforeRepeat.body as { total: number }).total;

    const repeatRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        d10_review_rules: [{ pattern: 'Laser Printer', match: 'prefix' }],
        bank_notify_config: {
          events: {
            APPROVAL: true,
            SOLVED: true,
            SOLVING: false,
            ARRIVED: true,
            PAUSE: false,
            ASSIGN: true,
            NEW: true,
          },
          cc: ['mgr@example.com'],
          to: ['ops@example.com'],
        },
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(repeatRes.status).toBe(200);

    const auditAfterRepeat = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=${customerId}`)
      .set('Cookie', adminUser.cookie);
    expect((auditAfterRepeat.body as { total: number }).total).toBe(countBeforeRepeat);

    // Second PUT with different values -> creates update audit rows with both old_value and new_value
    const secondPayload = {
      bank_notify_config: {
        to: ['ops2@example.com'],
        cc: ['mgr2@example.com'],
        events: {
          NEW: true,
          ASSIGN: false,
          PAUSE: false,
          ARRIVED: true,
          SOLVING: false,
          SOLVED: true,
          APPROVAL: true,
        },
      },
      d10_review_rules: [{ match: 'contains', pattern: 'Card Reader' }],
    };
    const secondSaveRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ ...secondPayload, base_version: await configVersionOf(testApp.db, customerId) });
    expect(secondSaveRes.status).toBe(200);

    const afterGet = await request(server)
      .get(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie);
    expect(afterGet.status).toBe(200);
    expect((afterGet.body as CustomerConfigDto).version).toBe(2);
    expectSafe(
      isDeepStrictEqual(afterGet.body, { ...secondPayload, is_default: false, version: 2 }),
      'GET config must return exactly the second saved config',
    );

    // Audit masking: COORD sees '***' on BOTH old_value and new_value; ADMIN sees real values
    const coordAudit = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=${customerId}`)
      .set('Cookie', coordUser.cookie);
    expect(coordAudit.status).toBe(200);
    const coordUpdateRow = (
      coordAudit.body as {
        items: Array<{
          entity_id: string;
          field: string;
          old_value: string | null;
          new_value: string | null;
        }>;
      }
    ).items.find(
      (item) =>
        item.entity_id === String(customerId) &&
        item.field === 'bank_notify_config' &&
        item.old_value !== null,
    );
    expect(coordUpdateRow).toBeDefined();
    expectSafe(
      coordUpdateRow?.old_value === '***',
      'COORD must see masked bank_notify_config old_value',
    );
    expectSafe(
      coordUpdateRow?.new_value === '***',
      'COORD must see masked bank_notify_config new_value',
    );

    const adminAudit = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=${customerId}`)
      .set('Cookie', adminUser.cookie);
    expect(adminAudit.status).toBe(200);
    const adminUpdateRow = (
      adminAudit.body as {
        items: Array<{
          entity_id: string;
          field: string;
          old_value: string | null;
          new_value: string | null;
        }>;
      }
    ).items.find(
      (item) =>
        item.entity_id === String(customerId) &&
        item.field === 'bank_notify_config' &&
        item.old_value !== null,
    );
    expect(adminUpdateRow).toBeDefined();
    expectSafe(
      typeof adminUpdateRow?.old_value === 'string' &&
        adminUpdateRow.old_value.includes('ops@example.com'),
      'ADMIN must see real bank_notify_config old_value',
    );
    expectSafe(
      typeof adminUpdateRow?.new_value === 'string' &&
        adminUpdateRow.new_value.includes('ops2@example.com'),
      'ADMIN must see real bank_notify_config new_value',
    );
  });

  it('accepts exactly one of two concurrent first-time PUT /config requests and returns 409 for the other', async () => {
    const server = testApp.app.getHttpServer();

    const freshCust = await request(server)
      .post('/api/v1/customers')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Concurrent Config Bank', register_address: '99 Race St' });
    expect(freshCust.status).toBe(201);
    const freshId = (freshCust.body as { id: number }).id;

    const payloadA = {
      bank_notify_config: {
        to: ['a@example.com'],
        cc: [],
        events: {
          NEW: true,
          ASSIGN: false,
          PAUSE: false,
          ARRIVED: false,
          SOLVING: false,
          SOLVED: false,
          APPROVAL: false,
        },
      },
      d10_review_rules: [{ match: 'prefix', pattern: 'Rule A' }],
    };

    const payloadB = {
      bank_notify_config: {
        to: ['b@example.com'],
        cc: [],
        events: {
          NEW: false,
          ASSIGN: true,
          PAUSE: false,
          ARRIVED: false,
          SOLVING: false,
          SOLVED: false,
          APPROVAL: false,
        },
      },
      d10_review_rules: [{ match: 'contains', pattern: 'Rule B' }],
    };

    const freshConfigVersion = await configVersionOf(testApp.db, freshId);
    const [resA, resB] = await Promise.all([
      request(server)
        .put(`/api/v1/customers/${freshId}/config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ ...payloadA, base_version: freshConfigVersion }),
      request(server)
        .put(`/api/v1/customers/${freshId}/config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ ...payloadB, base_version: freshConfigVersion }),
    ]);

    // Approved behaviour change (#153): the second first save is stale instead of overwriting.
    expect([resA.status, resB.status].sort()).toEqual([200, 409]);
    const [winner, loser] = resA.status === 200 ? [payloadA, resB] : [payloadB, resA];
    expectSafeEqual(
      errorOf({ status: loser.status, body: loser.body as unknown }),
      staleVersion(1),
      'loser body must equal the expected value (body withheld)',
    );

    const finalGet = await request(server)
      .get(`/api/v1/customers/${freshId}/config`)
      .set('Cookie', adminUser.cookie);
    expect(finalGet.status).toBe(200);
    const finalTo = (finalGet.body as { bank_notify_config: { to: string[] } }).bank_notify_config
      .to;
    expectSafe(
      isDeepStrictEqual(finalTo, winner.bank_notify_config.to),
      'The stored recipients must be the ones sent by the winner',
    );
  });
});
