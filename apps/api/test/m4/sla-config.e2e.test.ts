import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { slaConfigs } from '../../src/modules/m4-sla-config/schema.js';
import { SlaConfigService } from '../../src/modules/m4-sla-config/sla-config.service.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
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

describe('M4 Customer SLA Config (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const cust = await insertTestCustomer(testApp.db, { name: 'SLA Config Bank' });
    customerId = cust.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.cfg.admin',
      full_name: 'Admin SLA Config',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.cfg.coord',
      full_name: 'Coord SLA Config',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('returns default config for new customer, versions updates immutably, enforces STALE_VERSION, skips no-op, and checks 404/403', async () => {
    const server = testApp.app.getHttpServer();
    const slaConfigService = testApp.app.get(SlaConfigService);

    // 1. GET new customer -> defaults with is_default: true
    const defaultRes = await request(server)
      .get(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie);
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body).toEqual({
      customer_id: customerId,
      feedback_threshold_minutes: 30,
      early_arrival_warn_minutes: 180,
      subtract_pause: false,
      running_hours_per_day: 13,
      rule_version: null,
      is_default: true,
    });

    // SlaConfigService.current also returns default
    expect(await slaConfigService.current(customerId)).toEqual(defaultRes.body);

    // 2. First PUT -> rule_version 1
    const v1Res = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 45,
        early_arrival_warn_minutes: 150,
        subtract_pause: true,
        running_hours_per_day: 14.5,
        base_version: null,
      });
    expect(v1Res.status).toBe(200);
    const v1 = v1Res.body as SlaConfigResponse;
    expect(v1).toEqual({
      customer_id: customerId,
      feedback_threshold_minutes: 45,
      early_arrival_warn_minutes: 150,
      subtract_pause: true,
      running_hours_per_day: 14.5,
      rule_version: 1,
      is_default: false,
    });
    expect(typeof v1.running_hours_per_day).toBe('number');

    // 3. Second PUT with different values -> rule_version 2, version 1 remains immutable in DB
    const v2Res = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 12,
        base_version: 1,
      });
    expect(v2Res.status).toBe(200);
    expect((v2Res.body as SlaConfigResponse).rule_version).toBe(2);

    // Verify DB immutability of version 1 field-by-field (Trap 7)
    const [dbV1] = await testApp.db
      .select()
      .from(slaConfigs)
      .where(and(eq(slaConfigs.customer_id, customerId), eq(slaConfigs.rule_version, 1)));
    expect(dbV1).toBeDefined();
    expect(dbV1?.feedback_threshold_minutes).toBe(45);
    expect(dbV1?.early_arrival_warn_minutes).toBe(150);
    expect(dbV1?.subtract_pause).toBe(true);
    expect(dbV1?.running_hours_per_day).toBe(14.5);

    // Verify audit_log rows for sla_config v1 and v2 (Item 7)
    const cfgAuditRows = await testApp.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'sla_config'), eq(auditLog.entity_id, String(customerId))));
    expect(cfgAuditRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'feedback_threshold_minutes',
          old_value: null,
          new_value: '45',
          user_id: adminUser.id,
          source: 'WEB',
        }),
        expect.objectContaining({
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'feedback_threshold_minutes',
          old_value: '45',
          new_value: '60',
          user_id: adminUser.id,
          source: 'WEB',
        }),
        expect.objectContaining({
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'rule_version',
          old_value: '1',
          new_value: '2',
          user_id: adminUser.id,
          source: 'WEB',
        }),
      ]),
    );

    // 4. Stale base_version: 1 -> 409 STALE_VERSION
    const staleRes = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 20,
        early_arrival_warn_minutes: 120,
        subtract_pause: true,
        running_hours_per_day: 13,
        base_version: 1,
      });
    expect(staleRes.status).toBe(409);
    expect((staleRes.body as { code: string }).code).toBe('STALE_VERSION');

    // 5. PUT identical values -> no new version, no new audit rows
    const auditBeforeNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'sla_config'));

    const noopRes = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 12,
        base_version: 2,
      });
    expect(noopRes.status).toBe(200);
    expect((noopRes.body as SlaConfigResponse).rule_version).toBe(2);

    const auditAfterNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'sla_config'));
    expect(auditAfterNoop.length).toBe(auditBeforeNoop.length);

    // 6. Customer 9999 -> 404
    const notFoundGet = await request(server)
      .get('/api/v1/customers/9999/sla-config')
      .set('Cookie', adminUser.cookie);
    expect(notFoundGet.status).toBe(404);

    const notFoundPut = await request(server)
      .put('/api/v1/customers/9999/sla-config')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 30,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13,
        base_version: null,
      });
    expect(notFoundPut.status).toBe(404);

    // 7. Precision validation on running_hours_per_day: 1e-12 -> 400, 13.000000000001 -> 400, 13.25 -> 200 (Item 3)
    const tinyRunningRes = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 1e-12,
        base_version: 2,
      });
    expect(tinyRunningRes.status).toBe(400);
    expect((tinyRunningRes.body as { code: string }).code).toBe('VALIDATION_FAILED');

    const extraPrecisionRunningRes = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13.000000000001,
        base_version: 2,
      });
    expect(extraPrecisionRunningRes.status).toBe(400);
    expect((extraPrecisionRunningRes.body as { code: string }).code).toBe('VALIDATION_FAILED');

    const validDecimalRunningRes = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13.25,
        base_version: 2,
      });
    expect(validDecimalRunningRes.status).toBe(200);
    expect((validDecimalRunningRes.body as SlaConfigResponse).running_hours_per_day).toBe(13.25);

    // 8. COORD -> 403 on GET and PUT
    const coordGet = await request(server)
      .get(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', coordUser.cookie);
    expect(coordGet.status).toBe(403);

    const coordPut = await request(server)
      .put(`/api/v1/customers/${customerId}/sla-config`)
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({
        feedback_threshold_minutes: 30,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13,
        base_version: 3,
      });
    expect(coordPut.status).toBe(403);
  });

  it('handles two concurrent PUT /sla-config with same base_version: one 200 and one 409 STALE_VERSION', async () => {
    const server = testApp.app.getHttpServer();
    const raceCust = await insertTestCustomer(testApp.db, { name: 'Race SLA Config Bank' });

    const [resA, resB] = await Promise.all([
      request(server)
        .put(`/api/v1/customers/${raceCust.id}/sla-config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          feedback_threshold_minutes: 35,
          early_arrival_warn_minutes: 180,
          subtract_pause: false,
          running_hours_per_day: 13,
          base_version: null,
        }),
      request(server)
        .put(`/api/v1/customers/${raceCust.id}/sla-config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          feedback_threshold_minutes: 40,
          early_arrival_warn_minutes: 180,
          subtract_pause: true,
          running_hours_per_day: 15,
          base_version: null,
        }),
    ]);

    expect([resA.status, resB.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const loser = resA.status === 409 ? resA : resB;
    expect((loser.body as { code: string }).code).toBe('STALE_VERSION');

    // Verify DB has exactly one version row after concurrent PUT (Item 10)
    const rowsAfterRace = await testApp.db
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, raceCust.id));
    expect(rowsAfterRace).toHaveLength(1);
    expect(rowsAfterRace[0]?.rule_version).toBe(1);
  });
});
