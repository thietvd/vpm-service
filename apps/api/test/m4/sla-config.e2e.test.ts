import { and, asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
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
import { expectSafe } from '../../../web/e2e/helpers-core.js';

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

  async function maxAuditId(): Promise<number> {
    const [row] = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1);
    return row?.id ?? 0;
  }

  async function auditRowsAfter(afterId: number) {
    const rows = await testApp.db
      .select({
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
        user_id: auditLog.user_id,
        source: auditLog.source,
      })
      .from(auditLog)
      .where(gt(auditLog.id, afterId))
      .orderBy(asc(auditLog.id));
    return rows.sort((a, b) =>
      `${a.entity}:${a.entity_id}:${a.field ?? ''}`.localeCompare(
        `${b.entity}:${b.entity_id}:${b.field ?? ''}`,
      ),
    );
  }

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
    expectSafeEqual(
      defaultRes.body,
      {
        customer_id: customerId,
        feedback_threshold_minutes: 30,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13,
        rule_version: null,
        is_default: true,
      },
      'defaultRes body must equal the expected value (body withheld)',
    );

    // SlaConfigService.current also returns default
    expectSafeEqual(
      await slaConfigService.current(customerId),
      defaultRes.body,
      'await slaConfigService.current customerId must match the expected value (value withheld)',
    );

    // 2. First PUT -> rule_version 1 + exact 5 audit rows
    const auditBeforeV1 = await maxAuditId();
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
    expectSafeEqual(
      v1,
      {
        customer_id: customerId,
        feedback_threshold_minutes: 45,
        early_arrival_warn_minutes: 150,
        subtract_pause: true,
        running_hours_per_day: 14.5,
        rule_version: 1,
        is_default: false,
      },
      'v1 must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof v1.running_hours_per_day, 'number'),
      'typeof v1.running_hours_per_day must match the expected value (value withheld)',
    );

    const v1AuditRows = await auditRowsAfter(auditBeforeV1);
    expect(v1AuditRows).toHaveLength(5);
    expectSafeEqual(
      v1AuditRows,
      [
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'early_arrival_warn_minutes',
          old_value: null,
          new_value: '150',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'feedback_threshold_minutes',
          old_value: null,
          new_value: '45',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'rule_version',
          old_value: null,
          new_value: '1',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'running_hours_per_day',
          old_value: null,
          new_value: '14.5',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'subtract_pause',
          old_value: null,
          new_value: 'true',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'sla_config v1 must audit all 5 fields',
    );

    // 3. Second PUT with different values -> rule_version 2 + exact 5 audit rows, version 1 immutable in DB
    const auditBeforeV2 = await maxAuditId();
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

    // Verify exact audit_log row set for v2 (no duplicates)
    const v2AuditRows = await auditRowsAfter(auditBeforeV2);
    expect(v2AuditRows).toHaveLength(5);
    expectSafeEqual(
      v2AuditRows,
      [
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'early_arrival_warn_minutes',
          old_value: '150',
          new_value: '180',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'feedback_threshold_minutes',
          old_value: '45',
          new_value: '60',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'rule_version',
          old_value: '1',
          new_value: '2',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'running_hours_per_day',
          old_value: '14.5',
          new_value: '12',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_config',
          entity_id: String(customerId),
          field: 'subtract_pause',
          old_value: 'true',
          new_value: 'false',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'sla_config v2 must audit all 5 fields',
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
    expectSafe(
      Object.is((staleRes.body as { code: string }).code, 'STALE_VERSION'),
      'staleRes.body.code must match the expected value (value withheld)',
    );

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
    expectSafe(
      Object.is((tinyRunningRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'tinyRunningRes.body.code must match the expected value (value withheld)',
    );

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
    expectSafe(
      Object.is((extraPrecisionRunningRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'extraPrecisionRunningRes.body.code must match the expected value (value withheld)',
    );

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
    expectSafe(
      Object.is((loser.body as { code: string }).code, 'STALE_VERSION'),
      'loser.body.code must match the expected value (value withheld)',
    );

    // Verify DB has exactly one version row after concurrent PUT (Item 10)
    const rowsAfterRace = await testApp.db
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, raceCust.id));
    expect(rowsAfterRace).toHaveLength(1);
    expect(rowsAfterRace[0]?.rule_version).toBe(1);
  });
});
