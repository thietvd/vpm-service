import { and, asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { slaCommitments, slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { SlaLevelsService } from '../../src/modules/m4-sla-config/sla-levels.service.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

interface CommitmentResponse {
  id: number;
  sla_level_id: number;
  with_part: boolean;
  response_hours: number;
  handling_hours: number;
  tat_hours: number;
  early_arrival_warn_minutes: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

interface SlaLevelResponse {
  id: number;
  name: string;
  active: boolean;
  commitments: {
    without_part: CommitmentResponse | null;
    with_part: CommitmentResponse | null;
  };
  created_at: string;
  updated_at: string;
}

describe('M4 SLA Levels & Commitments (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.lvl.admin',
      full_name: 'Admin SLA Levels',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.lvl.coord',
      full_name: 'Coord SLA Levels',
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

  it('seeds Service Level A..D with null commitments, creates versioned commitments, keeps old versions immutable, and enforces STALE_VERSION + no-op', async () => {
    const server = testApp.app.getHttpServer();

    // 1. Seed check: 4 levels A..D, commitments all null
    const listRes = await request(server).get('/api/v1/sla/levels').set('Cookie', adminUser.cookie);
    expect(listRes.status).toBe(200);
    const seeded = listRes.body as SlaLevelResponse[];
    expectSafeEqual(
      seeded.map((l) => l.name),
      ['Service Level A', 'Service Level B', 'Service Level C', 'Service Level D'],
      'seeded.map l must match the expected value (value withheld)',
    );
    for (const lvl of seeded) {
      expect(lvl.active).toBe(true);
      expectSafeEqual(
        lvl.commitments,
        { without_part: null, with_part: null },
        'lvl.commitments must match the expected value (value withheld)',
      );
    }

    const levelA = seeded[0]!;

    // 2. Declare 4/4/8 (without_part) and 4/14/18 (with_part) for level A -> each version 1
    const v1Res = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 4,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 4,
            handling_hours: 14,
            tat_hours: 18,
            early_arrival_warn_minutes: 120,
            base_version: null,
          },
        ],
      });
    expect(v1Res.status).toBe(200);
    const v1Body = v1Res.body as SlaLevelResponse;
    expectSafeMatch(
      v1Body.commitments.without_part,
      {
        sla_level_id: levelA.id,
        with_part: false,
        response_hours: 4,
        handling_hours: 4,
        tat_hours: 8,
        early_arrival_warn_minutes: null,
        version: 1,
      },
      'v1Body.commitments.without_part must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof v1Body.commitments.without_part?.response_hours, 'number'),
      'typeof v1Body.commitments.without_part.response_hours must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof v1Body.commitments.without_part?.handling_hours, 'number'),
      'typeof v1Body.commitments.without_part.handling_hours must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(typeof v1Body.commitments.without_part?.tat_hours, 'number'),
      'typeof v1Body.commitments.without_part.tat_hours must match the expected value (value withheld)',
    );
    expectSafeMatch(
      v1Body.commitments.with_part,
      {
        sla_level_id: levelA.id,
        with_part: true,
        response_hours: 4,
        handling_hours: 14,
        tat_hours: 18,
        early_arrival_warn_minutes: 120,
        version: 1,
      },
      'v1Body.commitments.with_part must match the expected value (value withheld)',
    );

    // 3. Update response_hours to 8 with base_version: 1 -> version 2; version 1 remains immutable in DB
    const auditBeforeV2 = await maxAuditId();
    const v2Res = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 8,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      });
    expect(v2Res.status).toBe(200);
    const v2Body = v2Res.body as SlaLevelResponse;
    expect(v2Body.commitments.without_part?.version).toBe(2);
    expect(v2Body.commitments.without_part?.response_hours).toBe(8);

    // Verify DB immutability of version 1 row field-by-field (Trap 7)
    const [dbV1] = await testApp.db
      .select()
      .from(slaCommitments)
      .where(
        and(
          eq(slaCommitments.sla_level_id, levelA.id),
          eq(slaCommitments.with_part, false),
          eq(slaCommitments.version, 1),
        ),
      );
    expect(dbV1).toBeDefined();
    expect(dbV1?.response_hours).toBe(4);
    expect(dbV1?.handling_hours).toBe(4);
    expect(dbV1?.tat_hours).toBe(8);
    expectSafe(
      Object.is(dbV1?.early_arrival_warn_minutes, null),
      'dbV1.early_arrival_warn_minutes must match the expected value (value withheld)',
    );

    // Verify exact audit_log row set for sla_commitment v2 (no duplicates)
    const v2CommitmentId = String(v2Body.commitments.without_part!.id);
    const v2AuditRows = await auditRowsAfter(auditBeforeV2);
    expect(v2AuditRows.length).toBe(2);
    expectSafeEqual(
      v2AuditRows,
      [
        {
          entity: 'sla_commitment',
          entity_id: v2CommitmentId,
          field: 'response_hours',
          old_value: '4',
          new_value: '8',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_commitment',
          entity_id: v2CommitmentId,
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'sla_commitment v2 must audit response_hours and version',
    );

    // 4. Stale base_version: 1 -> 409 STALE_VERSION
    const staleRes = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 12,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      });
    expect(staleRes.status).toBe(409);
    expectSafe(
      Object.is((staleRes.body as { code: string }).code, 'STALE_VERSION'),
      'staleRes.body.code must match the expected value (value withheld)',
    );

    // 5. Same values with current base_version: 2 -> no new version, no new audit rows
    const auditBeforeNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'sla_commitment'));

    const noopRes = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 8.0,
            handling_hours: 4.0,
            tat_hours: 8.0,
            early_arrival_warn_minutes: null,
            base_version: 2,
          },
        ],
      });
    expect(noopRes.status).toBe(200);
    expect((noopRes.body as SlaLevelResponse).commitments.without_part?.version).toBe(2);

    const auditAfterNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'sla_commitment'));
    expect(auditAfterNoop.length).toBe(auditBeforeNoop.length);

    // 5.5 Missing early_arrival_warn_minutes when level has 120 -> 400, preserves 120 (Item 1)
    const missingWarnRes = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: true,
            response_hours: 6,
            handling_hours: 14,
            tat_hours: 18,
            base_version: 1,
          },
        ],
      });
    expect(missingWarnRes.status).toBe(400);
    expectSafe(
      Object.is((missingWarnRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'missingWarnRes.body.code must match the expected value (value withheld)',
    );

    const [dbWithPartStill120] = await testApp.db
      .select()
      .from(slaCommitments)
      .where(
        and(
          eq(slaCommitments.sla_level_id, levelA.id),
          eq(slaCommitments.with_part, true),
          eq(slaCommitments.version, 1),
        ),
      );
    expect(dbWithPartStill120?.early_arrival_warn_minutes).toBe(120);

    // 6. Changing early_arrival_warn_minutes from 120 to null IS a real change (Trap 2)
    const nullWarnRes = await request(server)
      .put(`/api/v1/sla/levels/${levelA.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: true,
            response_hours: 4,
            handling_hours: 14,
            tat_hours: 18,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      });
    expect(nullWarnRes.status).toBe(200);
    expect((nullWarnRes.body as SlaLevelResponse).commitments.with_part?.version).toBe(2);
    expectSafe(
      Object.is(
        (nullWarnRes.body as SlaLevelResponse).commitments.with_part?.early_arrival_warn_minutes,
        null,
      ),
      'nullWarnRes.body.commitments.with_part.early_arrival_warn_mi must match the expected value (value withheld)',
    );

    // 7. SlaLevelsService.currentCommitment & findById internal interfaces
    const slaLevelsService = testApp.app.get(SlaLevelsService);
    const currentWithout = await slaLevelsService.currentCommitment(levelA.id, false);
    expectSafeMatch(
      currentWithout,
      {
        sla_level_id: levelA.id,
        with_part: false,
        response_hours: 8,
        version: 2,
      },
      'currentWithout must match the expected value (value withheld)',
    );
    const levelB = seeded[1]!;
    expectSafe(
      Object.is(await slaLevelsService.currentCommitment(levelB.id, false), null),
      'await slaLevelsService.currentCommitment levelB.id false must match the expected value (value withheld)',
    );
    expectSafeEqual(
      await slaLevelsService.findById(levelA.id),
      {
        id: levelA.id,
        name: 'Service Level A',
        active: true,
      },
      'await slaLevelsService.findById levelA.id must match the expected value (value withheld)',
    );
  });

  it('validates input constraints, normalizes names, rejects duplicate names with 409 CONFLICT, and blocks COORD with 403', async () => {
    const server = testApp.app.getHttpServer();

    // COORD -> 403 on all endpoints
    const coordGet = await request(server)
      .get('/api/v1/sla/levels')
      .set('Cookie', coordUser.cookie);
    expect(coordGet.status).toBe(403);

    const coordPost = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ name: 'Coord Level' });
    expect(coordPost.status).toBe(403);

    const coordPut = await request(server)
      .put('/api/v1/sla/levels/1')
      .set('Cookie', coordUser.cookie)
      .set('X-CSRF-Token', coordUser.csrfToken)
      .send({ active: false });
    expect(coordPut.status).toBe(403);

    // POST creates with normalizeText and writes exact audit rows
    const auditBeforeCreateE = await maxAuditId();
    const createRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: "  ''Service Level E  " });
    expect(createRes.status).toBe(201);
    const levelE = createRes.body as SlaLevelResponse;
    expectSafe(
      Object.is(levelE.name, 'Service Level E'),
      'levelE.name must match the expected value (value withheld)',
    );

    const createEAudit = await auditRowsAfter(auditBeforeCreateE);
    expect(createEAudit.length).toBe(2);
    expectSafeEqual(
      createEAudit,
      [
        {
          entity: 'sla_level',
          entity_id: String(levelE.id),
          field: 'active',
          old_value: null,
          new_value: 'true',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_level',
          entity_id: String(levelE.id),
          field: 'name',
          old_value: null,
          new_value: 'Service Level E',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'sla_level create must audit active and name',
    );

    // Duplicate name (different case / leading quote) -> 409 CONFLICT { field: 'name' }
    const dupRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: "'service level e" });
    expect(dupRes.status).toBe(409);
    expectSafe(
      Object.is((dupRes.body as { code: string; details?: { field?: string } }).code, 'CONFLICT'),
      'dupRes.body.code must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is((dupRes.body as { details?: { field?: string } }).details?.field, 'name'),
      'dupRes.body.details.field must match the expected value (value withheld)',
    );

    // Blank after normalizeText -> 400
    const blankRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: "  '''  " });
    expect(blankRes.status).toBe(400);

    // tat_hours: 0 -> 400, > 1000 -> 400
    const zeroTatRes = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 4,
            handling_hours: 4,
            tat_hours: 0,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(zeroTatRes.status).toBe(400);

    const over1000Res = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 1000.01,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(over1000Res.status).toBe(400);

    // Non-existent level -> 404
    const notFoundRes = await request(server)
      .put('/api/v1/sla/levels/999999')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ active: false });
    expect(notFoundRes.status).toBe(404);

    // Update SLA level name and active -> verify DB and exact audit_log rows (Review round 2 item 1)
    const auditBeforeUpdateE = await maxAuditId();
    const updateERes = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: " 'Service Level E2 ", active: false });
    expect(updateERes.status).toBe(200);
    expectSafe(
      Object.is((updateERes.body as SlaLevelResponse).name, 'Service Level E2'),
      'updateERes.body.name must match the expected value (value withheld)',
    );
    expect((updateERes.body as SlaLevelResponse).active).toBe(false);

    const [dbLevelE] = await testApp.db.select().from(slaLevels).where(eq(slaLevels.id, levelE.id));
    expectSafe(
      Object.is(dbLevelE?.name, 'Service Level E2'),
      'dbLevelE.name must match the expected value (value withheld)',
    );
    expect(dbLevelE?.active).toBe(false);

    const updateEAudit = await auditRowsAfter(auditBeforeUpdateE);
    expect(updateEAudit.length).toBe(2);
    expectSafeEqual(
      updateEAudit,
      [
        {
          entity: 'sla_level',
          entity_id: String(levelE.id),
          field: 'active',
          old_value: 'true',
          new_value: 'false',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_level',
          entity_id: String(levelE.id),
          field: 'name',
          old_value: 'Service Level E',
          new_value: 'Service Level E2',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'sla_level update must audit active and name',
    );

    // Precision validation: 1e-12 -> 400, 4.000000000001 -> 400, 4.25 -> 200 (Item 3)
    const tinyTatRes = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 4,
            handling_hours: 4,
            tat_hours: 1e-12,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(tinyTatRes.status).toBe(400);
    expectSafe(
      Object.is((tinyTatRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'tinyTatRes.body.code must match the expected value (value withheld)',
    );

    const extraPrecisionRes = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 4.000000000001,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(extraPrecisionRes.status).toBe(400);
    expectSafe(
      Object.is((extraPrecisionRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'extraPrecisionRes.body.code must match the expected value (value withheld)',
    );

    const validDecimalRes = await request(server)
      .put(`/api/v1/sla/levels/${levelE.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 4.25,
            handling_hours: 4.5,
            tat_hours: 8.75,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(validDecimalRes.status).toBe(200);
    expect(
      (validDecimalRes.body as SlaLevelResponse).commitments.without_part?.response_hours,
    ).toBe(4.25);
  });

  it('handles two concurrent PUT commitment updates with the same base_version: one 200 and one 409 STALE_VERSION', async () => {
    const server = testApp.app.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Concurrent Level' });
    expect(createRes.status).toBe(201);
    const levelId = (createRes.body as SlaLevelResponse).id;

    // Concurrent initial PUT with base_version: null
    const [firstA, firstB] = await Promise.all([
      request(server)
        .put(`/api/v1/sla/levels/${levelId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 4,
              handling_hours: 4,
              tat_hours: 8,
              early_arrival_warn_minutes: null,
              base_version: null,
            },
          ],
        }),
      request(server)
        .put(`/api/v1/sla/levels/${levelId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 6,
              handling_hours: 6,
              tat_hours: 12,
              early_arrival_warn_minutes: null,
              base_version: null,
            },
          ],
        }),
    ]);

    const statuses1 = [firstA.status, firstB.status].sort((a, b) => a - b);
    expectSafeEqual(
      statuses1,
      [200, 409],
      'statuses1 must match the expected value (value withheld)',
    );
    const loser1 = firstA.status === 409 ? firstA : firstB;
    expectSafe(
      Object.is((loser1.body as { code: string }).code, 'STALE_VERSION'),
      'loser1.body.code must match the expected value (value withheld)',
    );

    // Verify DB has exactly one version row after concurrent initial PUT (Item 10)
    const rowsAfterFirst = await testApp.db
      .select()
      .from(slaCommitments)
      .where(and(eq(slaCommitments.sla_level_id, levelId), eq(slaCommitments.with_part, false)));
    expect(rowsAfterFirst.length).toBe(1);
    expect(rowsAfterFirst[0]?.version).toBe(1);

    // Concurrent update PUT with base_version: 1
    const [updA, updB] = await Promise.all([
      request(server)
        .put(`/api/v1/sla/levels/${levelId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 10,
              handling_hours: 10,
              tat_hours: 20,
              early_arrival_warn_minutes: null,
              base_version: 1,
            },
          ],
        }),
      request(server)
        .put(`/api/v1/sla/levels/${levelId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 12,
              handling_hours: 12,
              tat_hours: 24,
              early_arrival_warn_minutes: null,
              base_version: 1,
            },
          ],
        }),
    ]);

    const statuses2 = [updA.status, updB.status].sort((a, b) => a - b);
    expectSafeEqual(
      statuses2,
      [200, 409],
      'statuses2 must match the expected value (value withheld)',
    );
    const loser2 = updA.status === 409 ? updA : updB;
    expectSafe(
      Object.is((loser2.body as { code: string }).code, 'STALE_VERSION'),
      'loser2.body.code must match the expected value (value withheld)',
    );

    // Verify DB has exactly two versions total (only one new version created) (Item 10)
    const rowsAfterSecond = await testApp.db
      .select()
      .from(slaCommitments)
      .where(and(eq(slaCommitments.sla_level_id, levelId), eq(slaCommitments.with_part, false)));
    expectSafeEqual(
      rowsAfterSecond.map((r) => r.version).sort((a, b) => a - b),
      [1, 2],
      'rowsAfterSecond.map r must match the expected value (value withheld)',
    );
  });
});
