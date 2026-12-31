import type { AuditLogDto, CustomerConfigDto, Page } from '@vpm/shared';
import { and, asc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { customerConfigs } from '../../src/modules/m2-customers/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { configVersionOf, errorOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getMaxAuditId } from '../helpers/writer-verification.js';

const ALL_FALSE_EVENTS = {
  NEW: false,
  ASSIGN: false,
  PAUSE: false,
  ARRIVED: false,
  SOLVING: false,
  SOLVED: false,
  APPROVAL: false,
} as const;

type EventName = keyof typeof ALL_FALSE_EVENTS;

describe('M2 Customer Config field coverage (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.cfgfields.admin',
      full_name: 'Admin Config Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    // Decoy customer config stored first so a missing customer_id filter reads the wrong row.
    const decoyCustomerId = (await insertTestCustomer(testApp.db, { name: 'Decoy Config Bank' }))
      .id;
    const decoyRes = await request(server)
      .put(`/api/v1/customers/${decoyCustomerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['decoy.to@example.com'],
          cc: ['decoy.cc@example.com'],
          events: {
            NEW: true,
            ASSIGN: true,
            PAUSE: true,
            ARRIVED: true,
            SOLVING: true,
            SOLVED: true,
            APPROVAL: true,
          },
        },
        d10_review_rules: [{ match: 'prefix', pattern: 'Decoy Rule' }],
        base_version: null,
      });
    expect(decoyRes.status).toBe(200);
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function createFreshCustomer(name: string): Promise<number> {
    return (await insertTestCustomer(testApp.db, { name })).id;
  }

  async function getConfig(customerId: number): Promise<CustomerConfigDto> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as CustomerConfigDto;
  }

  async function configAuditRows(customerId: number, afterId: number) {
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
          eq(auditLog.entity, 'customer_config'),
          eq(auditLog.entity_id, String(customerId)),
          gt(auditLog.id, afterId),
        ),
      )
      .orderBy(asc(auditLog.field), asc(auditLog.id));
  }

  it('T376-22: rejects malformed email addresses in To or Cc on PUT /customers/:id/config without writing', async () => {
    const server = testApp.app.getHttpServer();
    const customerId = await createFreshCustomer('Invalid Recipients Bank');

    // Invalid To on unsaved customer
    const auditBeforeBadTo = await getMaxAuditId(testApp.db);
    const badToRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['not-a-valid-email'],
          cc: ['valid.cc@example.com'],
          events: { ...ALL_FALSE_EVENTS },
        },
        d10_review_rules: [],
        base_version: null,
      });
    expect(badToRes.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: badToRes.status, body: badToRes.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'invalid To email must return 400 VALIDATION_FAILED',
    );
    expect(
      (
        await testApp.db
          .select()
          .from(customerConfigs)
          .where(eq(customerConfigs.customer_id, customerId))
      ).length,
    ).toBe(0);
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforeBadTo);

    // Invalid Cc on unsaved customer
    const auditBeforeBadCc = await getMaxAuditId(testApp.db);
    const badCcRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['valid.to@example.com'],
          cc: ['bad-cc-address'],
          events: { ...ALL_FALSE_EVENTS },
        },
        d10_review_rules: [],
        base_version: null,
      });
    expect(badCcRes.status).toBe(400);
    expectSafeEqual(
      errorOf({ status: badCcRes.status, body: badCcRes.body as unknown }),
      { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
      'invalid Cc email must return 400 VALIDATION_FAILED',
    );
    expect(
      (
        await testApp.db
          .select()
          .from(customerConfigs)
          .where(eq(customerConfigs.customer_id, customerId))
      ).length,
    ).toBe(0);
    expect(await getMaxAuditId(testApp.db)).toBe(auditBeforeBadCc);

    const stillDefault = await getConfig(customerId);
    expectSafe(stillDefault.is_default === true, 'config must remain default after rejected PUTs');
    expectSafe(
      stillDefault.version === null,
      'config version must remain null after rejected PUTs',
    );

    // Also test invalid To / Cc on the update branch (existing saved config must stay intact)
    const validSave = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['saved.to@example.com'],
          cc: ['saved.cc@example.com'],
          events: { ...ALL_FALSE_EVENTS, NEW: true },
        },
        d10_review_rules: [],
        base_version: null,
      });
    expect(validSave.status).toBe(200);

    for (const [to, cc] of [
      [['bad-update-to'], ['saved.cc@example.com']],
      [['saved.to@example.com'], ['bad-update-cc']],
    ] as const) {
      const auditBefore = await getMaxAuditId(testApp.db);
      const res = await request(server)
        .put(`/api/v1/customers/${customerId}/config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          bank_notify_config: { to: [...to], cc: [...cc], events: { ...ALL_FALSE_EVENTS } },
          d10_review_rules: [],
          base_version: await configVersionOf(testApp.db, customerId),
        });
      expect(res.status).toBe(400);
      expectSafeEqual(
        errorOf({ status: res.status, body: res.body as unknown }),
        { status: 400, code: 'VALIDATION_FAILED', details: 'other', currentVersion: undefined },
        'invalid To/Cc on update must return 400 VALIDATION_FAILED',
      );
      const after = await getConfig(customerId);
      expectSafeEqual(
        after.bank_notify_config.to,
        ['saved.to@example.com'],
        'rejected update must preserve saved To list',
      );
      expectSafeEqual(
        after.bank_notify_config.cc,
        ['saved.cc@example.com'],
        'rejected update must preserve saved Cc list',
      );
      expect(await getMaxAuditId(testApp.db)).toBe(auditBefore);
    }
  });

  it('T376-23: toggles each of the seven notify events on then off individually and reads back every flag via GET', async () => {
    const server = testApp.app.getHttpServer();
    const customerId = await createFreshCustomer('Seven Events Toggle Bank');

    // Seven event keys hard-coded directly in the test (not read from production constants).
    const sevenEvents: readonly EventName[] = [
      'NEW',
      'ASSIGN',
      'PAUSE',
      'ARRIVED',
      'SOLVING',
      'SOLVED',
      'APPROVAL',
    ];

    for (const targetEvent of sevenEvents) {
      // Turn ONLY targetEvent ON
      const onEvents = { ...ALL_FALSE_EVENTS, [targetEvent]: true };
      const putOn = await request(server)
        .put(`/api/v1/customers/${customerId}/config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          bank_notify_config: {
            to: ['events@example.com'],
            cc: [],
            events: onEvents,
          },
          d10_review_rules: [],
          base_version: await configVersionOf(testApp.db, customerId),
        });
      expect(putOn.status).toBe(200);

      const gotOn = await getConfig(customerId);
      for (const flag of sevenEvents) {
        expectSafe(
          gotOn.bank_notify_config.events[flag] === (flag === targetEvent),
          'GET must show only the toggled-on event as true and the other six as false',
        );
      }

      // Turn targetEvent back OFF (all 7 false)
      const putOff = await request(server)
        .put(`/api/v1/customers/${customerId}/config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          bank_notify_config: {
            to: ['events@example.com'],
            cc: [],
            events: { ...ALL_FALSE_EVENTS },
          },
          d10_review_rules: [],
          base_version: await configVersionOf(testApp.db, customerId),
        });
      expect(putOff.status).toBe(200);

      const gotOff = await getConfig(customerId);
      for (const flag of sevenEvents) {
        expectSafe(
          gotOff.bank_notify_config.events[flag] === false,
          'GET must show every event flag turned back to false',
        );
      }
    }
  });

  it('T376-24: saving empty d10_review_rules [] via PUT persists [] and reads back [] via GET', async () => {
    const server = testApp.app.getHttpServer();
    const customerId = await createFreshCustomer('Empty Review Rules Bank');

    const putRes = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: [],
          cc: [],
          events: { ...ALL_FALSE_EVENTS },
        },
        d10_review_rules: [],
        base_version: null,
      });
    expect(putRes.status).toBe(200);
    const putBody = putRes.body as CustomerConfigDto;
    expectSafeEqual(putBody.d10_review_rules, [], 'PUT response must keep empty d10_review_rules');
    expectSafe(putBody.is_default === false, 'PUT response must set is_default to false');
    expect(putBody.version).toBe(1);

    const [dbRow] = await testApp.db
      .select({ d10_review_rules: customerConfigs.d10_review_rules })
      .from(customerConfigs)
      .where(eq(customerConfigs.customer_id, customerId));
    expectSafeEqual(
      dbRow?.d10_review_rules,
      [],
      'stored DB row must persist empty d10_review_rules array',
    );

    const got = await getConfig(customerId);
    expectSafeEqual(
      got.d10_review_rules,
      [],
      'GET /customers/:id/config must return [] instead of falling back to defaults',
    );
    expectSafe(got.is_default === false, 'GET response must keep is_default false');
    expect(got.version).toBe(1);

    // 2. Update branch: save a non-empty list first, then clear to [], then read back via GET
    const putNonEmpty = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: [],
          cc: [],
          events: { ...ALL_FALSE_EVENTS },
        },
        d10_review_rules: [{ match: 'prefix', pattern: 'Card Reader' }],
        base_version: 1,
      });
    expect(putNonEmpty.status).toBe(200);
    expectSafeEqual(
      (await getConfig(customerId)).d10_review_rules,
      [{ match: 'prefix', pattern: 'Card Reader' }],
      'GET must return saved non-empty d10_review_rules before clearing',
    );

    const putCleared = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: [],
          cc: [],
          events: { ...ALL_FALSE_EVENTS },
        },
        d10_review_rules: [],
        base_version: 2,
      });
    expect(putCleared.status).toBe(200);
    expectSafeEqual(
      (putCleared.body as CustomerConfigDto).d10_review_rules,
      [],
      'PUT update response must keep empty d10_review_rules',
    );

    const [dbRowAfterUpdate] = await testApp.db
      .select({ d10_review_rules: customerConfigs.d10_review_rules })
      .from(customerConfigs)
      .where(eq(customerConfigs.customer_id, customerId));
    expectSafeEqual(
      dbRowAfterUpdate?.d10_review_rules,
      [],
      'stored DB row must persist empty d10_review_rules after update',
    );

    const gotAfterUpdate = await getConfig(customerId);
    expectSafeEqual(
      gotAfterUpdate.d10_review_rules,
      [],
      'GET /customers/:id/config must return [] after clearing on update',
    );
    expect(gotAfterUpdate.version).toBe(3);
  });

  it('T376-26: saving config writes exactly two audit rows (bank_notify_config and d10_review_rules) on create and on update', async () => {
    const server = testApp.app.getHttpServer();
    const customerId = await createFreshCustomer('Audit Per Save Bank');

    // 1. Create save
    const auditBeforeCreate = await getMaxAuditId(testApp.db);
    const createSave = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['save1.to@example.com'],
          cc: ['save1.cc@example.com'],
          events: { ...ALL_FALSE_EVENTS, NEW: true },
        },
        d10_review_rules: [{ match: 'prefix', pattern: 'First Rule' }],
        base_version: null,
      });
    expect(createSave.status).toBe(200);

    const createRows = await configAuditRows(customerId, auditBeforeCreate);
    expect(createRows.length).toBe(2);
    expectSafeEqual(
      createRows.map((r) => r.field),
      ['bank_notify_config', 'd10_review_rules'],
      'create save must write exactly one bank_notify_config row and one d10_review_rules row',
    );
    expectSafe(
      createRows.every((r) => r.old_value === null && r.new_value !== null),
      'create save audit rows must have null old_value and non-null new_value',
    );

    // 2. Update save changing both fields
    const auditBeforeUpdate = await getMaxAuditId(testApp.db);
    const updateSave = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['save2.to@example.com'],
          cc: ['save2.cc@example.com'],
          events: { ...ALL_FALSE_EVENTS, PAUSE: true },
        },
        d10_review_rules: [{ match: 'contains', pattern: 'Second Rule' }],
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(updateSave.status).toBe(200);

    const updateRows = await configAuditRows(customerId, auditBeforeUpdate);
    expect(updateRows.length).toBe(2);
    expectSafeEqual(
      updateRows.map((r) => r.field),
      ['bank_notify_config', 'd10_review_rules'],
      'update save must write exactly one bank_notify_config row and one d10_review_rules row',
    );
    expectSafe(
      updateRows.every((r) => r.old_value !== null && r.new_value !== null),
      'update save audit rows must have non-null old_value and new_value',
    );
  });

  it('T376-27: ADMIN audit rows contain complete old and new JSON for bank_notify_config and d10_review_rules on create and update', async () => {
    const server = testApp.app.getHttpServer();
    const customerId = await createFreshCustomer('Audit Full Diff Bank');

    const save1 = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['alpha.to@example.com'],
          cc: ['alpha.cc@example.com'],
          events: {
            NEW: true,
            ASSIGN: false,
            PAUSE: true,
            ARRIVED: false,
            SOLVING: true,
            SOLVED: false,
            APPROVAL: true,
          },
        },
        d10_review_rules: [
          { match: 'prefix', pattern: 'Laser Printer' },
          { match: 'contains', pattern: 'Slow Card' },
        ],
        base_version: null,
      });
    expect(save1.status).toBe(200);

    const save2 = await request(server)
      .put(`/api/v1/customers/${customerId}/config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        bank_notify_config: {
          to: ['beta.to@example.com', 'gamma.to@example.com'],
          cc: ['beta.cc@example.com'],
          events: {
            NEW: false,
            ASSIGN: true,
            PAUSE: false,
            ARRIVED: true,
            SOLVING: false,
            SOLVED: true,
            APPROVAL: false,
          },
        },
        d10_review_rules: [{ match: 'contains', pattern: 'Cash Dispenser' }],
        base_version: await configVersionOf(testApp.db, customerId),
      });
    expect(save2.status).toBe(200);

    const auditRes = await request(server)
      .get(`/api/v1/audit?entity=customer_config&entity_id=${customerId}&page_size=20`)
      .set('Cookie', adminUser.cookie);
    expect(auditRes.status).toBe(200);
    const items = (auditRes.body as Page<AuditLogDto>).items;
    expect(items.length).toBe(4);

    const createNotify = items.find(
      (i) => i.field === 'bank_notify_config' && i.old_value === null,
    );
    const createRules = items.find((i) => i.field === 'd10_review_rules' && i.old_value === null);
    const updateNotify = items.find(
      (i) => i.field === 'bank_notify_config' && i.old_value !== null,
    );
    const updateRules = items.find((i) => i.field === 'd10_review_rules' && i.old_value !== null);

    expectSafe(createNotify !== undefined, 'create bank_notify_config audit row must exist');
    expectSafe(createRules !== undefined, 'create d10_review_rules audit row must exist');
    expectSafe(updateNotify !== undefined, 'update bank_notify_config audit row must exist');
    expectSafe(updateRules !== undefined, 'update d10_review_rules audit row must exist');

    // Hard-coded full expected JSON objects for both create and update
    const expectedNotifyV1 = {
      to: ['alpha.to@example.com'],
      cc: ['alpha.cc@example.com'],
      events: {
        NEW: true,
        ASSIGN: false,
        PAUSE: true,
        ARRIVED: false,
        SOLVING: true,
        SOLVED: false,
        APPROVAL: true,
      },
    };
    const expectedNotifyV2 = {
      to: ['beta.to@example.com', 'gamma.to@example.com'],
      cc: ['beta.cc@example.com'],
      events: {
        NEW: false,
        ASSIGN: true,
        PAUSE: false,
        ARRIVED: true,
        SOLVING: false,
        SOLVED: true,
        APPROVAL: false,
      },
    };
    const expectedRulesV1 = [
      { match: 'prefix', pattern: 'Laser Printer' },
      { match: 'contains', pattern: 'Slow Card' },
    ];
    const expectedRulesV2 = [{ match: 'contains', pattern: 'Cash Dispenser' }];

    expectSafeEqual(
      JSON.parse(createNotify!.new_value ?? 'null'),
      expectedNotifyV1,
      'create bank_notify_config new_value must match full hard-coded JSON',
    );
    expectSafeEqual(
      JSON.parse(createRules!.new_value ?? 'null'),
      expectedRulesV1,
      'create d10_review_rules new_value must match full hard-coded JSON',
    );

    expectSafeEqual(
      JSON.parse(updateNotify!.old_value ?? 'null'),
      expectedNotifyV1,
      'update bank_notify_config old_value must match full hard-coded v1 JSON',
    );
    expectSafeEqual(
      JSON.parse(updateNotify!.new_value ?? 'null'),
      expectedNotifyV2,
      'update bank_notify_config new_value must match full hard-coded v2 JSON',
    );
    expectSafeEqual(
      JSON.parse(updateRules!.old_value ?? 'null'),
      expectedRulesV1,
      'update d10_review_rules old_value must match full hard-coded v1 JSON',
    );
    expectSafeEqual(
      JSON.parse(updateRules!.new_value ?? 'null'),
      expectedRulesV2,
      'update d10_review_rules new_value must match full hard-coded v2 JSON',
    );
  });
});
