import { and, asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { slaCommitments, slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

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

describe('M4 SLA Levels & Commitments field coverage (e2e, #376)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.lvlf.admin',
      full_name: 'Admin SLA Levels Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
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

  async function createLevel(name: string): Promise<SlaLevelResponse> {
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name });
    expect(res.status).toBe(201);
    return res.body as SlaLevelResponse;
  }

  async function getLevels(): Promise<SlaLevelResponse[]> {
    const res = await request(testApp.app.getHttpServer())
      .get('/api/v1/sla/levels')
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as SlaLevelResponse[];
  }

  it('T376-28: PUT /sla/levels/:id rejects renaming to an existing level name with 409 CONFLICT and leaves both levels and audit_log unchanged', async () => {
    const server = testApp.app.getHttpServer();
    const alpha = await createLevel('Rename Alpha 376');
    const beta = await createLevel('Rename Beta 376');

    const [alphaBefore] = await testApp.db
      .select()
      .from(slaLevels)
      .where(eq(slaLevels.id, alpha.id));
    const [betaBefore] = await testApp.db.select().from(slaLevels).where(eq(slaLevels.id, beta.id));
    expect(alphaBefore).toBeDefined();
    expect(betaBefore).toBeDefined();

    // Exact duplicate name
    const auditBeforeExact = await maxAuditId();
    const exactDupRes = await request(server)
      .put(`/api/v1/sla/levels/${beta.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'Rename Alpha 376' });
    expect(exactDupRes.status).toBe(409);
    expectSafeEqual(
      exactDupRes.body,
      {
        code: 'CONFLICT',
        message: 'SLA level name already exists',
        details: { field: 'name' },
      },
      'exact duplicate rename must return 409 CONFLICT on name',
    );

    const [alphaAfterExact] = await testApp.db
      .select()
      .from(slaLevels)
      .where(eq(slaLevels.id, alpha.id));
    const [betaAfterExact] = await testApp.db
      .select()
      .from(slaLevels)
      .where(eq(slaLevels.id, beta.id));
    expectSafeEqual(
      alphaAfterExact,
      alphaBefore,
      'other SLA level row must be unchanged after 409',
    );
    expectSafeEqual(betaAfterExact, betaBefore, 'edited SLA level row must be unchanged after 409');
    expectSafeEqual(
      await auditRowsAfter(auditBeforeExact),
      [],
      'exact duplicate rename must write zero audit rows',
    );

    // Case-insensitive + leading quote / whitespace duplicate
    const auditBeforeNorm = await maxAuditId();
    const normDupRes = await request(server)
      .put(`/api/v1/sla/levels/${beta.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: "  ''rename alpha 376  " });
    expect(normDupRes.status).toBe(409);
    expectSafeEqual(
      normDupRes.body,
      {
        code: 'CONFLICT',
        message: 'SLA level name already exists',
        details: { field: 'name' },
      },
      'normalized duplicate rename must return 409 CONFLICT on name',
    );

    const [alphaAfterNorm] = await testApp.db
      .select()
      .from(slaLevels)
      .where(eq(slaLevels.id, alpha.id));
    const [betaAfterNorm] = await testApp.db
      .select()
      .from(slaLevels)
      .where(eq(slaLevels.id, beta.id));
    expectSafeEqual(alphaAfterNorm, alphaBefore, 'other SLA level row must stay unchanged');
    expectSafeEqual(betaAfterNorm, betaBefore, 'edited SLA level row must stay unchanged');
    expectSafeEqual(
      await auditRowsAfter(auditBeforeNorm),
      [],
      'normalized duplicate rename must write zero audit rows',
    );

    const listAfter = await getLevels();
    const gotAlpha = listAfter.find((l) => l.id === alpha.id);
    const gotBeta = listAfter.find((l) => l.id === beta.id);
    expectSafe(gotAlpha?.name === 'Rename Alpha 376', 'GET must still return original alpha name');
    expectSafe(gotBeta?.name === 'Rename Beta 376', 'GET must still return original beta name');
  });

  it('T376-29: PUT /sla/levels/:id and GET /sla/levels preserve all six distinct commitment hours across both branches on initial save and update', async () => {
    const server = testApp.app.getHttpServer();
    // Decoy level with different commitments so missing where-filters are caught.
    const decoy = await createLevel('Distinct Decoy 376');
    const decoyRes = await request(server)
      .put(`/api/v1/sla/levels/${decoy.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 10,
            handling_hours: 20,
            tat_hours: 30,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 40,
            handling_hours: 50,
            tat_hours: 60,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(decoyRes.status).toBe(200);

    const target = await createLevel('Distinct Target 376');

    // Initial save (v1): six pairwise-distinct hours
    const putV1 = await request(server)
      .put(`/api/v1/sla/levels/${target.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 1.5,
            handling_hours: 3.25,
            tat_hours: 7.5,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 2.5,
            handling_hours: 9.75,
            tat_hours: 15.25,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(putV1.status).toBe(200);
    const bodyV1 = putV1.body as SlaLevelResponse;

    expectSafe(
      bodyV1.commitments.without_part?.with_part === false,
      'PUT v1 without_part flag must be false',
    );
    expectSafe(
      bodyV1.commitments.without_part?.response_hours === 1.5,
      'PUT v1 without_part.response_hours must be 1.5',
    );
    expectSafe(
      bodyV1.commitments.without_part?.handling_hours === 3.25,
      'PUT v1 without_part.handling_hours must be 3.25',
    );
    expectSafe(
      bodyV1.commitments.without_part?.tat_hours === 7.5,
      'PUT v1 without_part.tat_hours must be 7.5',
    );
    expectSafe(
      bodyV1.commitments.without_part?.version === 1,
      'PUT v1 without_part.version must be 1',
    );

    expectSafe(
      bodyV1.commitments.with_part?.with_part === true,
      'PUT v1 with_part flag must be true',
    );
    expectSafe(
      bodyV1.commitments.with_part?.response_hours === 2.5,
      'PUT v1 with_part.response_hours must be 2.5',
    );
    expectSafe(
      bodyV1.commitments.with_part?.handling_hours === 9.75,
      'PUT v1 with_part.handling_hours must be 9.75',
    );
    expectSafe(
      bodyV1.commitments.with_part?.tat_hours === 15.25,
      'PUT v1 with_part.tat_hours must be 15.25',
    );
    expectSafe(bodyV1.commitments.with_part?.version === 1, 'PUT v1 with_part.version must be 1');

    // Readback via GET /sla/levels for v1
    const listV1 = await getLevels();
    const gotV1 = listV1.find((l) => l.id === target.id);
    expect(gotV1).toBeDefined();
    expectSafe(
      gotV1?.commitments.without_part?.with_part === false,
      'GET v1 without_part flag must be false',
    );
    expectSafe(
      gotV1?.commitments.without_part?.response_hours === 1.5,
      'GET v1 without_part.response_hours must be 1.5',
    );
    expectSafe(
      gotV1?.commitments.without_part?.handling_hours === 3.25,
      'GET v1 without_part.handling_hours must be 3.25',
    );
    expectSafe(
      gotV1?.commitments.without_part?.tat_hours === 7.5,
      'GET v1 without_part.tat_hours must be 7.5',
    );
    expectSafe(
      gotV1?.commitments.with_part?.with_part === true,
      'GET v1 with_part flag must be true',
    );
    expectSafe(
      gotV1?.commitments.with_part?.response_hours === 2.5,
      'GET v1 with_part.response_hours must be 2.5',
    );
    expectSafe(
      gotV1?.commitments.with_part?.handling_hours === 9.75,
      'GET v1 with_part.handling_hours must be 9.75',
    );
    expectSafe(
      gotV1?.commitments.with_part?.tat_hours === 15.25,
      'GET v1 with_part.tat_hours must be 15.25',
    );

    // Update save (v2): six new pairwise-distinct hours
    const putV2 = await request(server)
      .put(`/api/v1/sla/levels/${target.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 1.25,
            handling_hours: 4.5,
            tat_hours: 8.75,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
          {
            with_part: true,
            response_hours: 2.75,
            handling_hours: 11.5,
            tat_hours: 21.25,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      });
    expect(putV2.status).toBe(200);
    const bodyV2 = putV2.body as SlaLevelResponse;
    expectSafe(
      bodyV2.commitments.without_part?.response_hours === 1.25,
      'PUT v2 without_part.response_hours must be 1.25',
    );
    expectSafe(
      bodyV2.commitments.without_part?.handling_hours === 4.5,
      'PUT v2 without_part.handling_hours must be 4.5',
    );
    expectSafe(
      bodyV2.commitments.without_part?.tat_hours === 8.75,
      'PUT v2 without_part.tat_hours must be 8.75',
    );
    expectSafe(
      bodyV2.commitments.with_part?.response_hours === 2.75,
      'PUT v2 with_part.response_hours must be 2.75',
    );
    expectSafe(
      bodyV2.commitments.with_part?.handling_hours === 11.5,
      'PUT v2 with_part.handling_hours must be 11.5',
    );
    expectSafe(
      bodyV2.commitments.with_part?.tat_hours === 21.25,
      'PUT v2 with_part.tat_hours must be 21.25',
    );

    const listV2 = await getLevels();
    const gotV2 = listV2.find((l) => l.id === target.id);
    expectSafe(
      gotV2?.commitments.without_part?.response_hours === 1.25,
      'GET v2 without_part.response_hours must be 1.25',
    );
    expectSafe(
      gotV2?.commitments.without_part?.handling_hours === 4.5,
      'GET v2 without_part.handling_hours must be 4.5',
    );
    expectSafe(
      gotV2?.commitments.without_part?.tat_hours === 8.75,
      'GET v2 without_part.tat_hours must be 8.75',
    );
    expectSafe(
      gotV2?.commitments.without_part?.version === 2,
      'GET v2 without_part.version must be 2',
    );
    expectSafe(
      gotV2?.commitments.with_part?.response_hours === 2.75,
      'GET v2 with_part.response_hours must be 2.75',
    );
    expectSafe(
      gotV2?.commitments.with_part?.handling_hours === 11.5,
      'GET v2 with_part.handling_hours must be 11.5',
    );
    expectSafe(
      gotV2?.commitments.with_part?.tat_hours === 21.25,
      'GET v2 with_part.tat_hours must be 21.25',
    );
    expectSafe(gotV2?.commitments.with_part?.version === 2, 'GET v2 with_part.version must be 2');

    // Old v1 rows remain immutable in DB
    const dbV1Rows = await testApp.db
      .select()
      .from(slaCommitments)
      .where(and(eq(slaCommitments.sla_level_id, target.id), eq(slaCommitments.version, 1)))
      .orderBy(asc(slaCommitments.with_part));
    expect(dbV1Rows).toHaveLength(2);
    expectSafe(
      dbV1Rows[0]?.response_hours === 1.5 &&
        dbV1Rows[0]?.handling_hours === 3.25 &&
        dbV1Rows[0]?.tat_hours === 7.5,
      'v1 without_part DB row must stay immutable',
    );
    expectSafe(
      dbV1Rows[1]?.response_hours === 2.5 &&
        dbV1Rows[1]?.handling_hours === 9.75 &&
        dbV1Rows[1]?.tat_hours === 15.25,
      'v1 with_part DB row must stay immutable',
    );
  });

  it('T376-39: PUT /sla/levels/:id versions and audits each of the eight commitment cells individually while keeping prior versions immutable', async () => {
    const server = testApp.app.getHttpServer();
    const level = await createLevel('Audit All Cells 376');

    const branchState = {
      false: {
        response_hours: 2,
        handling_hours: 5,
        tat_hours: 9,
        early_arrival_warn_minutes: 45 as number | null,
        version: 1,
        id: 0,
      },
      true: {
        response_hours: 3,
        handling_hours: 11,
        tat_hours: 19,
        early_arrival_warn_minutes: 75 as number | null,
        version: 1,
        id: 0,
      },
    };

    const seedRes = await request(server)
      .put(`/api/v1/sla/levels/${level.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: branchState.false.response_hours,
            handling_hours: branchState.false.handling_hours,
            tat_hours: branchState.false.tat_hours,
            early_arrival_warn_minutes: branchState.false.early_arrival_warn_minutes,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: branchState.true.response_hours,
            handling_hours: branchState.true.handling_hours,
            tat_hours: branchState.true.tat_hours,
            early_arrival_warn_minutes: branchState.true.early_arrival_warn_minutes,
            base_version: null,
          },
        ],
      });
    expect(seedRes.status).toBe(200);
    const seededBody = seedRes.body as SlaLevelResponse;
    branchState.false.id = seededBody.commitments.without_part!.id;
    branchState.true.id = seededBody.commitments.with_part!.id;

    type CellField =
      'response_hours' | 'handling_hours' | 'tat_hours' | 'early_arrival_warn_minutes';
    const steps: Array<{ withPart: boolean; field: CellField; nextValue: number }> = [
      { withPart: false, field: 'response_hours', nextValue: 2.5 },
      { withPart: false, field: 'handling_hours', nextValue: 6.5 },
      { withPart: false, field: 'tat_hours', nextValue: 10.5 },
      { withPart: false, field: 'early_arrival_warn_minutes', nextValue: 60 },
      { withPart: true, field: 'response_hours', nextValue: 3.5 },
      { withPart: true, field: 'handling_hours', nextValue: 12.5 },
      { withPart: true, field: 'tat_hours', nextValue: 22.5 },
      { withPart: true, field: 'early_arrival_warn_minutes', nextValue: 95 },
    ];

    for (const step of steps) {
      const key = step.withPart ? 'true' : 'false';
      const cur = branchState[key];
      const prevValue = cur[step.field];
      const prevVersion = cur.version;
      const prevId = cur.id;

      const [prevDbRow] = await testApp.db
        .select()
        .from(slaCommitments)
        .where(eq(slaCommitments.id, prevId));
      expect(prevDbRow).toBeDefined();

      const payload = {
        with_part: step.withPart,
        response_hours: cur.response_hours,
        handling_hours: cur.handling_hours,
        tat_hours: cur.tat_hours,
        early_arrival_warn_minutes: cur.early_arrival_warn_minutes,
        base_version: prevVersion,
        [step.field]: step.nextValue,
      };

      const auditBefore = await maxAuditId();
      const res = await request(server)
        .put(`/api/v1/sla/levels/${level.id}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ commitments: [payload] });
      expect(res.status).toBe(200);

      const updatedBranch = step.withPart
        ? (res.body as SlaLevelResponse).commitments.with_part
        : (res.body as SlaLevelResponse).commitments.without_part;
      expect(updatedBranch).toBeDefined();
      expectSafe(
        updatedBranch!.id !== prevId,
        'commitment update must insert a new row id instead of overwriting',
      );
      expectSafe(
        updatedBranch!.version === prevVersion + 1,
        'commitment update must increment version by 1',
      );
      expectSafe(
        updatedBranch![step.field] === step.nextValue,
        'commitment PUT response must reflect the updated cell value',
      );

      // Previous DB row must remain completely untouched
      const [prevDbAfter] = await testApp.db
        .select()
        .from(slaCommitments)
        .where(eq(slaCommitments.id, prevId));
      expectSafeEqual(
        prevDbAfter,
        prevDbRow,
        'previous commitment version row must remain immutable in DB',
      );

      // Exact audit_log row set: changed field + version
      const actualAudit = await auditRowsAfter(auditBefore);
      const expectedAudit = [
        {
          entity: 'sla_commitment',
          entity_id: String(updatedBranch!.id),
          field: step.field,
          old_value: String(prevValue),
          new_value: String(step.nextValue),
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'sla_commitment',
          entity_id: String(updatedBranch!.id),
          field: 'version',
          old_value: String(prevVersion),
          new_value: String(prevVersion + 1),
          user_id: adminUser.id,
          source: 'WEB',
        },
      ].sort((a, b) => a.field.localeCompare(b.field));

      expectSafeEqual(
        actualAudit,
        expectedAudit,
        'commitment cell update must audit exact changed field and version',
      );

      // Advance local tracking state
      cur[step.field] = step.nextValue;
      cur.version = updatedBranch!.version;
      cur.id = updatedBranch!.id;
    }

    // Verify GET /sla/levels returns final values for all eight cells
    const finalList = await getLevels();
    const finalLvl = finalList.find((l) => l.id === level.id);
    expectSafe(
      finalLvl?.commitments.without_part?.response_hours === 2.5 &&
        finalLvl?.commitments.without_part?.handling_hours === 6.5 &&
        finalLvl?.commitments.without_part?.tat_hours === 10.5 &&
        finalLvl?.commitments.without_part?.early_arrival_warn_minutes === 60 &&
        finalLvl?.commitments.without_part?.version === 5,
      'GET must match final without_part commitment cells',
    );
    expectSafe(
      finalLvl?.commitments.with_part?.response_hours === 3.5 &&
        finalLvl?.commitments.with_part?.handling_hours === 12.5 &&
        finalLvl?.commitments.with_part?.tat_hours === 22.5 &&
        finalLvl?.commitments.with_part?.early_arrival_warn_minutes === 95 &&
        finalLvl?.commitments.with_part?.version === 5,
      'GET must match final with_part commitment cells',
    );
  });

  it('T376-45: PUT /sla/levels/:id clears early_arrival_warn_minutes to null on GET /sla/levels while preserving all three commitment hours', async () => {
    const server = testApp.app.getHttpServer();
    const level = await createLevel('Warn Clear 376');

    const v1Res = await request(server)
      .put(`/api/v1/sla/levels/${level.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2.5,
            handling_hours: 5.5,
            tat_hours: 9.5,
            early_arrival_warn_minutes: 60,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 3.5,
            handling_hours: 11.5,
            tat_hours: 19.5,
            early_arrival_warn_minutes: 90,
            base_version: null,
          },
        ],
      });
    expect(v1Res.status).toBe(200);

    // Clear early_arrival_warn_minutes to null on both branches
    const auditBeforeClear = await maxAuditId();
    const clearRes = await request(server)
      .put(`/api/v1/sla/levels/${level.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2.5,
            handling_hours: 5.5,
            tat_hours: 9.5,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
          {
            with_part: true,
            response_hours: 3.5,
            handling_hours: 11.5,
            tat_hours: 19.5,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      });
    expect(clearRes.status).toBe(200);
    const cleared = clearRes.body as SlaLevelResponse;
    expectSafe(
      cleared.commitments.without_part?.early_arrival_warn_minutes === null,
      'PUT response without_part warn must be null',
    );
    expectSafe(
      cleared.commitments.without_part?.response_hours === 2.5 &&
        cleared.commitments.without_part?.handling_hours === 5.5 &&
        cleared.commitments.without_part?.tat_hours === 9.5 &&
        cleared.commitments.without_part?.version === 2,
      'PUT response without_part hours must stay intact after clearing warn',
    );
    expectSafe(
      cleared.commitments.with_part?.early_arrival_warn_minutes === null,
      'PUT response with_part warn must be null',
    );
    expectSafe(
      cleared.commitments.with_part?.response_hours === 3.5 &&
        cleared.commitments.with_part?.handling_hours === 11.5 &&
        cleared.commitments.with_part?.tat_hours === 19.5 &&
        cleared.commitments.with_part?.version === 2,
      'PUT response with_part hours must stay intact after clearing warn',
    );

    // Readback via GET /sla/levels
    const listAfter = await getLevels();
    const got = listAfter.find((l) => l.id === level.id);
    expectSafe(
      got?.commitments.without_part?.early_arrival_warn_minutes === null,
      'GET without_part warn must be null',
    );
    expectSafe(
      got?.commitments.without_part?.response_hours === 2.5,
      'GET without_part response_hours must remain 2.5',
    );
    expectSafe(
      got?.commitments.without_part?.handling_hours === 5.5,
      'GET without_part handling_hours must remain 5.5',
    );
    expectSafe(
      got?.commitments.without_part?.tat_hours === 9.5,
      'GET without_part tat_hours must remain 9.5',
    );
    expectSafe(
      got?.commitments.with_part?.early_arrival_warn_minutes === null,
      'GET with_part warn must be null',
    );
    expectSafe(
      got?.commitments.with_part?.response_hours === 3.5,
      'GET with_part response_hours must remain 3.5',
    );
    expectSafe(
      got?.commitments.with_part?.handling_hours === 11.5,
      'GET with_part handling_hours must remain 11.5',
    );
    expectSafe(
      got?.commitments.with_part?.tat_hours === 19.5,
      'GET with_part tat_hours must remain 19.5',
    );

    // Audit records clearing warn from 60 -> null and 90 -> null
    const auditRows = await auditRowsAfter(auditBeforeClear);
    const expectedAudit = [
      {
        entity: 'sla_commitment',
        entity_id: String(cleared.commitments.without_part!.id),
        field: 'early_arrival_warn_minutes',
        old_value: '60',
        new_value: null,
        user_id: adminUser.id,
        source: 'WEB',
      },
      {
        entity: 'sla_commitment',
        entity_id: String(cleared.commitments.without_part!.id),
        field: 'version',
        old_value: '1',
        new_value: '2',
        user_id: adminUser.id,
        source: 'WEB',
      },
      {
        entity: 'sla_commitment',
        entity_id: String(cleared.commitments.with_part!.id),
        field: 'early_arrival_warn_minutes',
        old_value: '90',
        new_value: null,
        user_id: adminUser.id,
        source: 'WEB',
      },
      {
        entity: 'sla_commitment',
        entity_id: String(cleared.commitments.with_part!.id),
        field: 'version',
        old_value: '1',
        new_value: '2',
        user_id: adminUser.id,
        source: 'WEB',
      },
    ].sort((a, b) =>
      `${a.entity}:${a.entity_id}:${a.field}`.localeCompare(
        `${b.entity}:${b.entity_id}:${b.field}`,
      ),
    );
    expectSafeEqual(auditRows, expectedAudit, 'clearing warn must audit exact old and null values');
  });

  it('T376-46: PUT /sla/levels/:id and GET /sla/levels keep distinct early_arrival_warn_minutes for without_part and with_part branches', async () => {
    const server = testApp.app.getHttpServer();
    const level = await createLevel('Warn Branches 376');

    // Initial save (v1): distinct warn minutes per branch
    const putV1 = await request(server)
      .put(`/api/v1/sla/levels/${level.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 45,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 3,
            handling_hours: 12,
            tat_hours: 24,
            early_arrival_warn_minutes: 135,
            base_version: null,
          },
        ],
      });
    expect(putV1.status).toBe(200);
    const bodyV1 = putV1.body as SlaLevelResponse;
    expectSafe(
      bodyV1.commitments.without_part?.early_arrival_warn_minutes === 45,
      'PUT v1 without_part warn must be 45',
    );
    expectSafe(
      bodyV1.commitments.with_part?.early_arrival_warn_minutes === 135,
      'PUT v1 with_part warn must be 135',
    );

    const listV1 = await getLevels();
    const gotV1 = listV1.find((l) => l.id === level.id);
    expectSafe(
      gotV1?.commitments.without_part?.early_arrival_warn_minutes === 45,
      'GET v1 without_part warn must be 45',
    );
    expectSafe(
      gotV1?.commitments.with_part?.early_arrival_warn_minutes === 135,
      'GET v1 with_part warn must be 135',
    );

    // Update save (v2): distinct new warn minutes per branch
    const putV2 = await request(server)
      .put(`/api/v1/sla/levels/${level.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 55,
            base_version: 1,
          },
          {
            with_part: true,
            response_hours: 3,
            handling_hours: 12,
            tat_hours: 24,
            early_arrival_warn_minutes: 165,
            base_version: 1,
          },
        ],
      });
    expect(putV2.status).toBe(200);
    const listV2 = await getLevels();
    const gotV2 = listV2.find((l) => l.id === level.id);
    expectSafe(
      gotV2?.commitments.without_part?.early_arrival_warn_minutes === 55,
      'GET v2 without_part warn must be 55',
    );
    expectSafe(
      gotV2?.commitments.with_part?.early_arrival_warn_minutes === 165,
      'GET v2 with_part warn must be 165',
    );
  });

  it('T376-47: PUT /sla/levels/:id and GET /sla/levels isolate early_arrival_warn_minutes across SLA levels and keep undeclared levels null', async () => {
    const server = testApp.app.getHttpServer();
    const levelOne = await createLevel('Warn Iso One 376');
    const levelTwo = await createLevel('Warn Iso Two 376');
    const levelUnsetWarn = await createLevel('Warn Iso Null 376');
    const levelEmpty = await createLevel('Warn Iso Empty 376');

    const resOne = await request(server)
      .put(`/api/v1/sla/levels/${levelOne.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 40,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 3,
            handling_hours: 10,
            tat_hours: 16,
            early_arrival_warn_minutes: 110,
            base_version: null,
          },
        ],
      });
    expect(resOne.status).toBe(200);

    const resTwo = await request(server)
      .put(`/api/v1/sla/levels/${levelTwo.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 85,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 3,
            handling_hours: 10,
            tat_hours: 16,
            early_arrival_warn_minutes: 145,
            base_version: null,
          },
        ],
      });
    expect(resTwo.status).toBe(200);

    // Level with commitments declared but warn explicitly null
    const resNullWarn = await request(server)
      .put(`/api/v1/sla/levels/${levelUnsetWarn.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 3,
            handling_hours: 10,
            tat_hours: 16,
            early_arrival_warn_minutes: null,
            base_version: null,
          },
        ],
      });
    expect(resNullWarn.status).toBe(200);

    // Readback after v1 saves
    const list1 = await getLevels();
    const gotOne1 = list1.find((l) => l.id === levelOne.id);
    const gotTwo1 = list1.find((l) => l.id === levelTwo.id);
    const gotNull1 = list1.find((l) => l.id === levelUnsetWarn.id);
    const gotEmpty1 = list1.find((l) => l.id === levelEmpty.id);

    expectSafe(
      gotOne1?.commitments.without_part?.early_arrival_warn_minutes === 40 &&
        gotOne1?.commitments.with_part?.early_arrival_warn_minutes === 110,
      'level one must return its own warn thresholds (40 / 110)',
    );
    expectSafe(
      gotTwo1?.commitments.without_part?.early_arrival_warn_minutes === 85 &&
        gotTwo1?.commitments.with_part?.early_arrival_warn_minutes === 145,
      'level two must return its own warn thresholds (85 / 145)',
    );
    expectSafe(
      gotNull1?.commitments.without_part?.early_arrival_warn_minutes === null &&
        gotNull1?.commitments.with_part?.early_arrival_warn_minutes === null,
      'level with null warn must remain null on both branches',
    );
    expectSafe(
      gotEmpty1?.commitments.without_part === null && gotEmpty1?.commitments.with_part === null,
      'level with no commitments must remain null on both branches',
    );

    // Update levelTwo to v2 and verify levelOne, levelUnsetWarn, and levelEmpty remain untouched
    const resTwoV2 = await request(server)
      .put(`/api/v1/sla/levels/${levelTwo.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        commitments: [
          {
            with_part: false,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 95,
            base_version: 1,
          },
        ],
      });
    expect(resTwoV2.status).toBe(200);

    const list2 = await getLevels();
    const gotOne2 = list2.find((l) => l.id === levelOne.id);
    const gotTwo2 = list2.find((l) => l.id === levelTwo.id);
    const gotNull2 = list2.find((l) => l.id === levelUnsetWarn.id);
    const gotEmpty2 = list2.find((l) => l.id === levelEmpty.id);

    expectSafe(
      gotOne2?.commitments.without_part?.early_arrival_warn_minutes === 40,
      'level one without_part warn must stay 40 after level two update',
    );
    expectSafe(
      gotTwo2?.commitments.without_part?.early_arrival_warn_minutes === 95,
      'level two without_part warn must update to 95',
    );
    expectSafe(
      gotNull2?.commitments.without_part?.early_arrival_warn_minutes === null,
      'level with null warn must stay null after level two update',
    );
    expectSafe(
      gotEmpty2?.commitments.without_part === null && gotEmpty2?.commitments.with_part === null,
      'undeclared level must stay null after level two update',
    );
  });
});
