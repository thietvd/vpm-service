import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { slaConfigs } from '../../src/modules/m4-sla-config/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

interface SlaConfigResponse {
  customer_id: number;
  feedback_threshold_minutes: number;
  early_arrival_warn_minutes: number;
  subtract_pause: boolean;
  running_hours_per_day: number;
  rule_version: number | null;
  is_default: boolean;
}

describe('M4 Customer SLA Config field coverage (e2e, #376)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.cfgf.admin',
      full_name: 'Admin SLA Config Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function getConfig(customerId: number): Promise<SlaConfigResponse> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as SlaConfigResponse;
  }

  async function putConfig(
    customerId: number,
    payload: {
      feedback_threshold_minutes: number;
      early_arrival_warn_minutes: number;
      subtract_pause: boolean;
      running_hours_per_day: number;
      base_version: number | null;
    },
  ) {
    return request(testApp.app.getHttpServer())
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(payload);
  }

  it('T376-43: GET /customers/:id/sla-config returns all four updated values after editing SLA config', async () => {
    // Decoy customer with distinct config so queries without customer_id filter fail.
    const decoy = await insertTestCustomer(testApp.db, { name: 'Readback Decoy Bank 376' });
    const decoyRes = await putConfig(decoy.id, {
      feedback_threshold_minutes: 99,
      early_arrival_warn_minutes: 300,
      subtract_pause: true,
      running_hours_per_day: 20,
      base_version: null,
    });
    expect(decoyRes.status).toBe(200);

    const cust = await insertTestCustomer(testApp.db, { name: 'Readback Target Bank 376' });

    // v1: distinct from v2 (subtract_pause is false on v1 so v2=true differs from BOTH default false AND v1 false)
    const v1Res = await putConfig(cust.id, {
      feedback_threshold_minutes: 45,
      early_arrival_warn_minutes: 150,
      subtract_pause: false,
      running_hours_per_day: 14.5,
      base_version: null,
    });
    expect(v1Res.status).toBe(200);
    expectSafeEqual(
      await getConfig(cust.id),
      {
        customer_id: cust.id,
        feedback_threshold_minutes: 45,
        early_arrival_warn_minutes: 150,
        subtract_pause: false,
        running_hours_per_day: 14.5,
        rule_version: 1,
        is_default: false,
      },
      'GET after v1 must match v1 values',
    );

    // v2: all four values differ from SLA_CONFIG_DEFAULTS (30, 180, false, 13) AND from v1 (45, 150, false, 14.5)
    const v2Res = await putConfig(cust.id, {
      feedback_threshold_minutes: 75,
      early_arrival_warn_minutes: 210,
      subtract_pause: true,
      running_hours_per_day: 10.25,
      base_version: 1,
    });
    expect(v2Res.status).toBe(200);
    const v2Body = v2Res.body as SlaConfigResponse;
    expectSafe(v2Body.feedback_threshold_minutes === 75, 'PUT v2 feedback must be 75');
    expectSafe(v2Body.early_arrival_warn_minutes === 210, 'PUT v2 warn must be 210');
    expectSafe(v2Body.subtract_pause === true, 'PUT v2 subtract_pause must be true');
    expectSafe(
      v2Body.running_hours_per_day === 10.25,
      'PUT v2 running_hours_per_day must be 10.25',
    );
    expectSafe(v2Body.rule_version === 2, 'PUT v2 rule_version must be 2');
    expectSafe(v2Body.is_default === false, 'PUT v2 is_default must be false');

    // Readback via GET /customers/:id/sla-config: check each field individually
    const gotV2 = await getConfig(cust.id);
    expectSafe(gotV2.customer_id === cust.id, 'GET v2 customer_id must match');
    expectSafe(
      gotV2.feedback_threshold_minutes === 75,
      'GET v2 feedback_threshold_minutes must be 75',
    );
    expectSafe(
      gotV2.early_arrival_warn_minutes === 210,
      'GET v2 early_arrival_warn_minutes must be 210',
    );
    expectSafe(gotV2.subtract_pause === true, 'GET v2 subtract_pause must be true');
    expectSafe(gotV2.running_hours_per_day === 10.25, 'GET v2 running_hours_per_day must be 10.25');
    expectSafe(gotV2.rule_version === 2, 'GET v2 rule_version must be 2');
    expectSafe(gotV2.is_default === false, 'GET v2 is_default must be false');

    // Verify v1 DB row remains immutable
    const [dbV1] = await testApp.db
      .select()
      .from(slaConfigs)
      .where(and(eq(slaConfigs.customer_id, cust.id), eq(slaConfigs.rule_version, 1)));
    expect(dbV1).toBeDefined();
    expectSafe(
      dbV1?.feedback_threshold_minutes === 45 &&
        dbV1?.early_arrival_warn_minutes === 150 &&
        dbV1?.subtract_pause === false &&
        dbV1?.running_hours_per_day === 14.5,
      'sla_config v1 row must stay immutable after v2 update',
    );
  });

  it('T376-44: saving SLA config for one customer does not affect other configured or unconfigured customers', async () => {
    const custA = await insertTestCustomer(testApp.db, { name: 'Iso Bank A 376' });
    const custB = await insertTestCustomer(testApp.db, { name: 'Iso Bank B 376' });
    const custC = await insertTestCustomer(testApp.db, { name: 'Iso Bank C Unset 376' });

    const expectedDefaultC: SlaConfigResponse = {
      customer_id: custC.id,
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      rule_version: null,
      is_default: true,
    };

    // Configure custA (v1)
    const aV1Res = await putConfig(custA.id, {
      feedback_threshold_minutes: 40,
      early_arrival_warn_minutes: 140,
      subtract_pause: true,
      running_hours_per_day: 11,
      base_version: null,
    });
    expect(aV1Res.status).toBe(200);

    // Configure custB (v1) with different values
    const bV1Res = await putConfig(custB.id, {
      feedback_threshold_minutes: 55,
      early_arrival_warn_minutes: 220,
      subtract_pause: false,
      running_hours_per_day: 16,
      base_version: null,
    });
    expect(bV1Res.status).toBe(200);

    // Verify all three customers after initial saves
    expectSafeEqual(
      await getConfig(custA.id),
      {
        customer_id: custA.id,
        feedback_threshold_minutes: 40,
        early_arrival_warn_minutes: 140,
        subtract_pause: true,
        running_hours_per_day: 11,
        rule_version: 1,
        is_default: false,
      },
      'custA v1 must remain intact after configuring custB',
    );
    expectSafeEqual(
      await getConfig(custB.id),
      {
        customer_id: custB.id,
        feedback_threshold_minutes: 55,
        early_arrival_warn_minutes: 220,
        subtract_pause: false,
        running_hours_per_day: 16,
        rule_version: 1,
        is_default: false,
      },
      'custB v1 must match its own values',
    );
    expectSafeEqual(
      await getConfig(custC.id),
      expectedDefaultC,
      'unconfigured custC must still return defaults',
    );

    // Update custB to v2: custA must remain at v1 and custC must remain default
    const bV2Res = await putConfig(custB.id, {
      feedback_threshold_minutes: 65,
      early_arrival_warn_minutes: 240,
      subtract_pause: true,
      running_hours_per_day: 18,
      base_version: 1,
    });
    expect(bV2Res.status).toBe(200);

    expectSafeEqual(
      await getConfig(custA.id),
      {
        customer_id: custA.id,
        feedback_threshold_minutes: 40,
        early_arrival_warn_minutes: 140,
        subtract_pause: true,
        running_hours_per_day: 11,
        rule_version: 1,
        is_default: false,
      },
      'custA must stay at v1 after custB updates to v2',
    );
    expectSafeEqual(
      await getConfig(custB.id),
      {
        customer_id: custB.id,
        feedback_threshold_minutes: 65,
        early_arrival_warn_minutes: 240,
        subtract_pause: true,
        running_hours_per_day: 18,
        rule_version: 2,
        is_default: false,
      },
      'custB must return its v2 values',
    );
    expectSafeEqual(
      await getConfig(custC.id),
      expectedDefaultC,
      'unconfigured custC must stay default after custB updates to v2',
    );

    // Update custA to v2 using base_version: 1 (proves latest lookup filters by customer_id even when custB is at v2)
    const aV2Res = await putConfig(custA.id, {
      feedback_threshold_minutes: 50,
      early_arrival_warn_minutes: 160,
      subtract_pause: false,
      running_hours_per_day: 12,
      base_version: 1,
    });
    expect(aV2Res.status).toBe(200);

    expectSafeEqual(
      await getConfig(custA.id),
      {
        customer_id: custA.id,
        feedback_threshold_minutes: 50,
        early_arrival_warn_minutes: 160,
        subtract_pause: false,
        running_hours_per_day: 12,
        rule_version: 2,
        is_default: false,
      },
      'custA must return its v2 values',
    );
    expectSafeEqual(
      await getConfig(custB.id),
      {
        customer_id: custB.id,
        feedback_threshold_minutes: 65,
        early_arrival_warn_minutes: 240,
        subtract_pause: true,
        running_hours_per_day: 18,
        rule_version: 2,
        is_default: false,
      },
      'custB v2 must remain unchanged after custA updates to v2',
    );
    expectSafeEqual(
      await getConfig(custC.id),
      expectedDefaultC,
      'custC must still return defaults after both custA and custB update',
    );

    // Verify DB row counts per customer
    const rowsA = await testApp.db
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, custA.id));
    const rowsB = await testApp.db
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, custB.id));
    const rowsC = await testApp.db
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, custC.id));
    expect(rowsA).toHaveLength(2);
    expect(rowsB).toHaveLength(2);
    expect(rowsC).toHaveLength(0);
  });
});
