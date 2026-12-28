import type { ImportResult } from '@vpm/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import type { Db } from '../../src/db/client.js';
import { ApiError } from '../../src/common/errors.js';
import {
  acquireAdvisoryXactLock,
  ADVISORY_LOCKS,
  setTransactionLockTimeout,
} from '../../src/db/pg-utils.js';
import {
  rolePermissions,
  roles,
  userStations,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { BranchesService } from '../../src/modules/m2-customers/branches.service.js';
import { ContactsService } from '../../src/modules/m2-customers/contacts.service.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import {
  assignRolesToUser,
  assignStationsToUser,
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  HAS_POSTGRES,
  awaitSensitiveRequest,
  awaitWithTimeout,
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getBackendPid,
  getMaxAuditId,
  loginFresh,
  runRevokeFirstRace,
  runWriterFirstRace,
  waitForBlockedByPid,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

function textCell(
  v: string | null,
): { value: string; type: StringConstructor; format: '@' } | null {
  return v === null ? null : { value: v, type: String, format: '@' };
}

function strCell(v: string | null): { value: string; type: StringConstructor } | null {
  return v === null ? null : { value: v, type: String };
}

async function buildXlsx(headers: string[], dataRows: Row[]): Promise<Buffer> {
  return writeXlsxFile([headers.map((h) => strCell(h)), ...dataRows]).toBuffer();
}

describe('M3 Excel Import Writer Caller Verification (e2e)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let impWriter: LoggedInTestUser;
  let hnStationId: number;
  let hcmStationId: number;
  let customerName: string;
  let customerId: number;
  let hnEqId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Imp WV', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Imp WV', type: 'OPT' });
    hnStationId = hn.id;
    hcmStationId = hcm.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'imp.wv.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const role = await createCustomRole(testApp.db, {
      code: 'IMP_WRITER_CUSTOM',
      permissions: ['equipment.view', 'equipment.manage', 'customer.manage'],
    });

    impWriter = await createAndLoginUser(testApp.db, server, {
      username: 'imp.wv.writer',
      roleCodes: [role.code],
      stationIds: [hnStationId],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'Import WV Bank' });
    customerName = cust.name;
    customerId = cust.id;

    const eqRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-IMP-WV-HN',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnStationId,
        equipment_status: 'IN_USE',
      });
    expect(eqRes.status).toBe(201);
    hnEqId = (eqRes.body as { id: number }).id;

    const hcmEqRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-IMP-WV-HCM',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hcmStationId,
        equipment_status: 'IN_USE',
      });
    expect(hcmEqRes.status).toBe(201);
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('verifies caller ONCE in real write (before locking equipment) on all 3 Excel imports, keeps timeouts + scoped FOR UPDATE, and leaves dry_run=true read-only without FOR SHARE/FOR UPDATE', async () => {
    const server = testApp.app.getHttpServer();

    // 1. POST /equipment/import (dry_run=true -> NO FOR SHARE / FOR UPDATE)
    const eqBuf = await buildXlsx(
      ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ'],
      [
        [
          textCell('SN-IMP-WV-NEW-1'),
          strCell('I60XL'),
          strCell(customerName),
          strCell('CN Imp WV 1'),
          strCell('HN Imp WV'),
        ],
        [
          textCell('SN-IMP-WV-NEW-2'),
          strCell('I60XL'),
          strCell(customerName),
          strCell('CN Imp WV 2'),
          strCell('HN Imp WV'),
        ],
        [
          textCell('SN-IMP-WV-HCM'),
          strCell('I60XL'),
          strCell(customerName),
          null,
          strCell('HN Imp WV'),
        ],
      ],
    );

    const dryEqSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'true')
        .field('create_missing_branches', 'true')
        .attach('file', eqBuf, 'eq.xlsx');
      expect(res.status).toBe(200);
      const body = res.body as ImportResult;
      expect(body.valid_rows).toBe(2);
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'OUT_OF_SCOPE' })]),
      );
    });
    expect(dryEqSql.queries.some((q) => /for\s+(share|update)\b/i.test(q))).toBe(false);

    // 2. POST /equipment/import (dry_run=false -> verify ONCE even with 2 rows + 2 new branches;
    //    SET LOCAL lock_timeout = '5s' runs AFTER verifyWriterInTx and BEFORE locking equipment)
    const realEqSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'false')
        .field('create_missing_branches', 'true')
        .attach('file', eqBuf, 'eq.xlsx');
      expect(res.status).toBe(200);
      const body = res.body as ImportResult;
      expect(body.created).toBe(2);
      expect(body.branches_created).toHaveLength(2);
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'OUT_OF_SCOPE' })]),
      );
    });
    expectWriterVerificationSql(realEqSql, {
      expectedCount: 1,
      beforeSql: /SET LOCAL lock_timeout\s*=\s*'5s'/i,
    });
    const eqLock5sIdx = realEqSql.queries.findIndex((q) =>
      /SET LOCAL lock_timeout\s*=\s*'5s'/i.test(q),
    );
    const eqStmt120sIdx = realEqSql.queries.findIndex((q) =>
      /SET LOCAL statement_timeout\s*=\s*'120s'/i.test(q),
    );
    const eqLockRowsIdx = realEqSql.queries.findIndex((q) =>
      /from\s+"equipment"[\s\S]*order\s+by\s+"equipment"\."id"\s+asc[\s\S]*for\s+update/i.test(q),
    );
    expect(eqStmt120sIdx).toBeGreaterThan(eqLock5sIdx);
    expect(eqLockRowsIdx).toBeGreaterThan(eqStmt120sIdx);

    // 3. POST /equipment/import-modules (dry_run=true vs dry_run=false)
    const modBuf = await buildXlsx(
      ['Số seri thiết bị', 'Mã linh kiện', 'Số seri module'],
      [
        [textCell('SN-IMP-WV-HN'), textCell('PART-WV-1'), textCell('MSN-1')],
        [textCell('SN-IMP-WV-HN'), textCell('PART-WV-2'), textCell('MSN-2')],
      ],
    );

    const dryModSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import-modules')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'true')
        .attach('file', modBuf, 'mod.xlsx');
      expect(res.status).toBe(200);
    });
    expect(dryModSql.queries.some((q) => /for\s+(share|update)\b/i.test(q))).toBe(false);

    const realModSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import-modules')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'false')
        .attach('file', modBuf, 'mod.xlsx');
      expect(res.status).toBe(200);
      expect((res.body as ImportResult).created).toBe(2);
    });
    expectWriterVerificationSql(realModSql, {
      expectedCount: 1,
      beforeSql: /SET LOCAL lock_timeout\s*=\s*'5s'/i,
    });
    const modLock5sIdx = realModSql.queries.findIndex((q) =>
      /SET LOCAL lock_timeout\s*=\s*'5s'/i.test(q),
    );
    const modStmt120sIdx = realModSql.queries.findIndex((q) =>
      /SET LOCAL statement_timeout\s*=\s*'120s'/i.test(q),
    );
    const modLockRowsIdx = realModSql.queries.findIndex((q) =>
      /from\s+"equipment"[\s\S]*"equipment"\."station_id"\s+in\s*\([\s\S]*order\s+by\s+"equipment"\."id"\s+asc[\s\S]*for\s+update/i.test(
        q,
      ),
    );
    expect(modStmt120sIdx).toBeGreaterThan(modLock5sIdx);
    expect(modLockRowsIdx).toBeGreaterThan(modStmt120sIdx);

    // 4. POST /equipment/import-contacts (dry_run=true vs dry_run=false, keeps equipment.manage only)
    const ctBuf = await buildXlsx(
      ['Số seri thiết bị', 'Họ tên', 'Giới tính', 'SĐT di động'],
      [
        [
          textCell('SN-IMP-WV-HN'),
          strCell('Imp Contact 1'),
          strCell('MALE'),
          strCell('0903000001'),
        ],
        [
          textCell('SN-IMP-WV-HN'),
          strCell('Imp Contact 2'),
          strCell('FEMALE'),
          strCell('0903000002'),
        ],
      ],
    );

    const dryCtSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import-contacts')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'true')
        .attach('file', ctBuf, 'ct.xlsx');
      expect(res.status).toBe(200);
    });
    expect(dryCtSql.queries.some((q) => /for\s+(share|update)\b/i.test(q))).toBe(false);

    const realCtSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment/import-contacts')
        .set('Cookie', impWriter.cookie)
        .set('X-CSRF-Token', impWriter.csrfToken)
        .field('mode', 'VALID_ONLY')
        .field('dry_run', 'false')
        .attach('file', ctBuf, 'ct.xlsx');
      expect(res.status).toBe(200);
      expect((res.body as ImportResult).created).toBe(2);
    });
    expectWriterVerificationSql(realCtSql, {
      expectedCount: 1,
      beforeSql: /SET LOCAL lock_timeout\s*=\s*'5s'/i,
    });
    const ctLock5sIdx = realCtSql.queries.findIndex((q) =>
      /SET LOCAL lock_timeout\s*=\s*'5s'/i.test(q),
    );
    const ctStmt120sIdx = realCtSql.queries.findIndex((q) =>
      /SET LOCAL statement_timeout\s*=\s*'120s'/i.test(q),
    );
    const ctLockRowsIdx = realCtSql.queries.findIndex((q) =>
      /from\s+"equipment"[\s\S]*"equipment"\."station_id"\s+in\s*\([\s\S]*order\s+by\s+"equipment"\."id"\s+asc[\s\S]*for\s+update/i.test(
        q,
      ),
    );
    expect(ctStmt120sIdx).toBeGreaterThan(ctLock5sIdx);
    expect(ctLockRowsIdx).toBeGreaterThan(ctStmt120sIdx);
  });

  describe.runIf(HAS_POSTGRES)('PostgreSQL real concurrency races (Excel import)', () => {
    it('revoke-first (revoking conditional customer.manage during POST /equipment/import with create_missing_branches=true): blocks on role lock, returns 403 (NOT 500) with zero writes/audit', async () => {
      const server = testApp.app.getHttpServer();
      const role = await createCustomRole(testApp.db, {
        code: 'IMP_BRANCH_PERM_RACE',
        permissions: ['equipment.manage', 'customer.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'imp.race.branch.actor' });
      await assignRolesToUser(testApp.db, actor.id, [role.code]);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const buf = await buildXlsx(
        ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ'],
        [
          [
            textCell('SN-IMP-RACE-BR-1'),
            strCell('I60XL'),
            strCell(customerName),
            strCell('CN Must Not Create'),
            strCell('HN Imp WV'),
          ],
        ],
      );

      const auditBefore = await getMaxAuditId(testApp.db);

      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.update(roles).set({ updated_at: new Date() }).where(eq(roles.id, role.id));
          await tx
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, role.id),
                eq(rolePermissions.permission, 'customer.manage'),
              ),
            );
        },
        sendRequest: () =>
          request(server)
            .post('/api/v1/equipment/import')
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .field('mode', 'ALL_OR_NOTHING')
            .field('dry_run', 'false')
            .field('create_missing_branches', 'true')
            .attach('file', buf, 'imp-br.xlsx'),
      });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });

      const createdBr = await testApp.db
        .select()
        .from(branches)
        .where(eq(branches.name, 'CN Must Not Create'));
      expect(createdBr).toHaveLength(0);

      const createdEq = await testApp.db
        .select()
        .from(equipment)
        .where(eq(equipment.serial_no, 'SN-IMP-RACE-BR-1'));
      expect(createdEq).toHaveLength(0);

      const eqAudits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'equipment',
        userId: actor.id,
      });
      const brAudits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'branch',
        userId: actor.id,
      });
      expect(eqAudits).toHaveLength(0);
      expect(brAudits).toHaveLength(0);
    });

    it('revoke-first (user scope changed during POST /equipment/import): blocks on user lock, then returns 200 with OUT_OF_SCOPE and zero writes', async () => {
      const server = testApp.app.getHttpServer();
      const actor = await insertTestUser(testApp.db, { username: 'imp.race.scope.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['IMP_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const buf = await buildXlsx(
        ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Trạm dịch vụ'],
        [
          [
            textCell('SN-IMP-RACE-SCOPE-1'),
            strCell('I60XL'),
            strCell(customerName),
            strCell('HN Imp WV'),
          ],
        ],
      );

      const auditBefore = await getMaxAuditId(testApp.db);

      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.select().from(users).where(eq(users.id, actor.id)).for('update');
          await tx.delete(userStations).where(eq(userStations.user_id, actor.id));
        },
        sendRequest: () =>
          request(server)
            .post('/api/v1/equipment/import')
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .field('mode', 'ALL_OR_NOTHING')
            .field('dry_run', 'false')
            .attach('file', buf, 'imp-scope.xlsx'),
      });

      expect(res.status).toBe(200);
      const body = res.body as ImportResult;
      expect(body.created).toBe(0);
      expect(body.imported_rows).toBe(0);
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'OUT_OF_SCOPE' })]),
      );

      const createdEq = await testApp.db
        .select()
        .from(equipment)
        .where(eq(equipment.serial_no, 'SN-IMP-RACE-SCOPE-1'));
      expect(createdEq).toHaveLength(0);

      const eqAudits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'equipment',
        userId: actor.id,
      });
      expect(eqAudits).toHaveLength(0);
    });

    it('writer-first (POST /equipment/import-modules vs PUT /roles/:id): role update waits for import, follow-up import gets 403', async () => {
      const server = testApp.app.getHttpServer();
      const role = await createCustomRole(testApp.db, {
        code: 'IMP_WF_MOD_ROLE',
        nameVi: 'Vai trò nhập module',
        nameEn: 'Import Module Role',
        permissions: ['equipment.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'imp.wf.mod.actor' });
      await assignRolesToUser(testApp.db, actor.id, [role.code]);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const modBuf = await buildXlsx(
        ['Số seri thiết bị', 'Mã linh kiện'],
        [[textCell('SN-IMP-WV-HN'), textCell('WF-PART-1')]],
      );

      const roleVersion = await versionOf(testApp.db, 'role', role.id);
      const { writeRes, revokeRes } = await runWriterFirstRace({
        db: testApp.db,
        holdBusinessLock: async (tx) => {
          await tx.select().from(equipment).where(eq(equipment.id, hnEqId)).for('update');
        },
        sendWrite: () =>
          request(server)
            .post('/api/v1/equipment/import-modules')
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .field('mode', 'ALL_OR_NOTHING')
            .field('dry_run', 'false')
            .attach('file', modBuf, 'wf-mod.xlsx'),
        sendRevoke: () =>
          request(server)
            .put(`/api/v1/roles/${role.id}`)
            .set('Cookie', adminFresh.cookie)
            .set('X-CSRF-Token', adminFresh.csrfToken)
            .send({
              name_vi: 'Vai trò nhập module',
              name_en: 'Import Module Role',
              permissions: ['equipment.view'],
              base_version: roleVersion,
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const mods = await testApp.db
        .select()
        .from(equipmentModules)
        .where(eq(equipmentModules.equipment_id, hnEqId));
      expect(mods.some((m) => m.sparepart_code === 'WF-PART-1')).toBe(true);

      const followUp = await request(server)
        .post('/api/v1/equipment/import-modules')
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .field('mode', 'ALL_OR_NOTHING')
        .field('dry_run', 'false')
        .attach('file', modBuf, 'wf-mod2.xlsx');
      expect(followUp.status).toBe(403);
    });
  });

  describe('imports for the same customer (#277)', () => {
    /**
     * How long to watch for a wait, and then how long to wait for the answer. Each is longer than the
     * `lock_timeout` of a real import, which is 5 seconds.
     */
    const OBSERVE_MS = 10_000;
    const RESPONSE_MS = 10_000;
    /** Ends a request that hangs. Longer than OBSERVE_MS twice and RESPONSE_MS, so that they fail first. */
    const HTTP_DEADLINE_MS = 35_000;
    const SETTLE_MS = 5_000;
    const CUSTOMER_LOCK_NS = ADVISORY_LOCKS.M2_IMPORT_CUSTOMER_NS;
    const CREATE_BRANCHES = { create_missing_branches: 'true' };
    type ImportPath = 'import' | 'import-contacts';

    interface CustomerDataReader<TRow> {
      findAllByCustomerIds(customerIds: readonly number[], tx?: Db): Promise<TRow[]>;
    }

    /** Two sessions: imports of one session already wait for each other on its `user_session` row. */
    const twoSessions = async () => {
      const server = testApp.app.getHttpServer();
      return [
        await loginFresh(testApp.db, server, impWriter.username, impWriter.password),
        await loginFresh(testApp.db, server, impWriter.username, impWriter.password),
      ] as const;
    };

    const postImport = (
      path: ImportPath,
      session: Pick<FreshLoginSession, 'cookie' | 'csrfToken'>,
      file: Buffer,
      fields: Record<string, string> = {},
    ) =>
      awaitSensitiveRequest(
        `POST /equipment/${path}`,
        request(testApp.app.getHttpServer())
          .post(`/api/v1/equipment/${path}`)
          .set('Cookie', session.cookie)
          .set('X-CSRF-Token', session.csrfToken)
          .timeout({ deadline: HTTP_DEADLINE_MS })
          .field({ mode: 'ALL_OR_NOTHING', dry_run: 'false', ...fields })
          .attach('file', file, 'import.xlsx'),
      );

    /**
     * The requests of one case, so that a case that fails early leaves none behind for the next one.
     * Release what they wait for before `settle`. It gives up after a while and never throws: the
     * failure of the case is what has to be seen.
     */
    const trackRequests = () => {
      const sent: Promise<request.Response>[] = [];
      return {
        send: (pending: Promise<request.Response>) => {
          pending.catch(() => undefined);
          sent.push(pending);
          return pending;
        },
        settle: async () => {
          await awaitWithTimeout(Promise.allSettled(sent), SETTLE_MS, 'Open requests').catch(
            () => undefined,
          );
        },
      };
    };

    /** Only numbers and codes, so that a failure prints no name or phone number. */
    const outcomeOf = (res: request.Response) => {
      const body = res.body as Partial<ImportResult>;
      return {
        status: res.status,
        total_rows: body.total_rows,
        imported_rows: body.imported_rows,
        errorCodes: body.errors?.map((e) => e.code),
      };
    };
    const ONE_ROW_IMPORTED = { status: 200, total_rows: 1, imported_rows: 1, errorCodes: [] };

    /** One row per machine, all with the same new contact. */
    const contactFile = (serials: readonly string[]) =>
      buildXlsx(
        ['Số seri thiết bị', 'Họ tên', 'Giới tính', 'SĐT di động'],
        serials.map((serialNo) => [
          textCell(serialNo),
          strCell('Imp Race Contact'),
          strCell('MALE'),
          strCell('0900000277'),
        ]),
      );

    /** One row per machine, all at a branch of the same name. */
    const machineFile = (rows: readonly { serialNo: string; customer: string }[]) =>
      buildXlsx(
        ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ'],
        rows.map(({ serialNo, customer }) => [
          textCell(serialNo),
          strCell('I60XL'),
          strCell(customer),
          strCell('CN Imp Race'),
          strCell('HN Imp WV'),
        ]),
      );

    const insertMachine = async (serialNo: string, ownerId: number): Promise<number> => {
      const [created] = await testApp.db
        .insert(equipment)
        .values({
          serial_no: serialNo,
          equipment_type: 'I60XL',
          customer_id: ownerId,
          station_id: hnStationId,
        })
        .returning({ id: equipment.id });
      return created!.id;
    };

    const countsOf = async (ownerId: number) => {
      const { db } = testApp;
      const machineIds = db
        .select({ id: equipment.id })
        .from(equipment)
        .where(eq(equipment.customer_id, ownerId));
      return {
        machines: await db.$count(equipment, eq(equipment.customer_id, ownerId)),
        branches: await db.$count(branches, eq(branches.customer_id, ownerId)),
        contacts: await db.$count(contacts, eq(contacts.customer_id, ownerId)),
        links: await db.$count(
          equipmentContacts,
          inArray(equipmentContacts.equipment_id, machineIds),
        ),
      };
    };

    // PGlite has one connection, so it cannot show a wait. It does show which locks are asked for.
    it('T04-03, T04-05: a real import locks its customers by ascending id, a dry run locks none', async () => {
      // Two ids whose order as text is the opposite of their order as numbers, such as 2 and 10.
      const maxCustomers = 20;
      const made: { id: number; name: string }[] = [];
      let pair: { first: (typeof made)[number]; last: (typeof made)[number] } | undefined;
      while (pair === undefined && made.length < maxCustomers) {
        const name = `Import Order Bank ${made.length}`;
        const last = await insertTestCustomer(testApp.db, { name });
        const first = made.find((c) => c.id < last.id && String(c.id) > String(last.id));
        made.push(last);
        if (first !== undefined) {
          pair = { first, last };
        }
      }
      if (pair === undefined) {
        throw new Error(
          `No pair in ${maxCustomers} new customer ids sorts differently as text (from ${made[0]!.id})`,
        );
      }
      const { first, last } = pair;
      const ascending = [first.id, last.id].map((id) => [CUSTOMER_LOCK_NS, id]);
      await insertMachine('SN-IMP-ORDER-CT-LAST', last.id);
      await insertMachine('SN-IMP-ORDER-CT-FIRST', first.id);
      const contactRows = await contactFile(['SN-IMP-ORDER-CT-LAST', 'SN-IMP-ORDER-CT-FIRST']);
      const machineRows = await machineFile([
        { serialNo: 'SN-IMP-ORDER-NEW-LAST', customer: last.name },
        { serialNo: 'SN-IMP-ORDER-NEW-FIRST', customer: first.name },
      ]);

      const locksOf = async (path: ImportPath, file: Buffer, fields: Record<string, string>) => {
        let importedRows: number | undefined;
        const { advisoryKeys } = await captureTxSql(testApp.db, async () => {
          const res = await postImport(path, impWriter, file, fields);
          importedRows = outcomeOf(res).imported_rows;
        });
        return { importedRows, locks: advisoryKeys.filter(([ns]) => ns === CUSTOMER_LOCK_NS) };
      };
      const dryRun = { dry_run: 'true' };
      const none = { importedRows: 0, locks: [] };

      expect(await locksOf('import-contacts', contactRows, dryRun)).toEqual(none);
      expect(await locksOf('import-contacts', contactRows, {})).toEqual({
        importedRows: 2,
        locks: ascending,
      });
      expect(await locksOf('import', machineRows, { ...CREATE_BRANCHES, ...dryRun })).toEqual(none);
      // Without the option no branch is created, so there is nothing to take turns for.
      expect(await locksOf('import', machineRows, {})).toEqual(none);
      expect(await locksOf('import', machineRows, CREATE_BRANCHES)).toEqual({
        importedRows: 2,
        locks: ascending,
      });
    });

    it.each([
      [
        'CONFLICT without field',
        new ApiError(409, 'CONFLICT', 'Unexpected conflict without field'),
      ],
      [
        'CONFLICT with other field',
        new ApiError(409, 'CONFLICT', 'Unexpected conflict on other field', { field: 'other' }),
      ],
      [
        'CONFLICT with non-409 status',
        new ApiError(400, 'CONFLICT', 'Unexpected conflict status', { field: 'serial_no' }),
      ],
      ['VALIDATION_FAILED', new ApiError(400, 'VALIDATION_FAILED', 'Unexpected validation error')],
    ] as const)(
      'T284-03: importEquipment still turns non-serial_no ApiError (%s) into 500 and rolls back',
      async (_label, thrownError) => {
        const bank = await insertTestCustomer(testApp.db, {
          name: `Import Err500 Bank ${_label}`,
        });
        const file = await machineFile([
          { serialNo: `SN-IMP-284-ERR-${_label}`, customer: bank.name },
        ]);
        const beforeCounts = await countsOf(bank.id);
        const auditBefore = await getMaxAuditId(testApp.db);

        const eqService = testApp.app.get(EquipmentService);
        const spy = vi.spyOn(eqService, 'createRowInTx').mockRejectedValueOnce(thrownError);
        try {
          const res = await postImport('import', impWriter, file, CREATE_BRANCHES);
          expect(res.status).toBe(500);
          expect((res.body as { code?: unknown }).code).toBe('INTERNAL_ERROR');
        } finally {
          spy.mockRestore();
        }

        expect(await countsOf(bank.id)).toEqual(beforeCounts);
        expect(await getAuditRowsAfter(testApp.db, auditBefore)).toEqual([]);
      },
    );

    it('T284-04: re-importing branch, contact and customer names with repeated leading quotes does not create duplicates', async () => {
      const bank = await insertTestCustomer(testApp.db, { name: 'Import Quote 284 Bank' });
      const quotedBank = await insertTestCustomer(testApp.db, { name: "' ' 'KH Quote 284" });
      const quotedSerial = 'SN-IMP-284-QUOTE-1';
      const quotedBankSerial = 'SN-IMP-284-QUOTE-2';

      const makeBranchFile = (branchName: string, serialNo: string, customerName: string) =>
        buildXlsx(
          ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ'],
          [
            [
              textCell(serialNo),
              strCell('I60XL'),
              strCell(customerName),
              strCell(branchName),
              strCell('HN Imp WV'),
            ],
          ],
        );

      const makeContactFile = (serialNo: string, contactName: string) =>
        buildXlsx(
          ['Số seri thiết bị', 'Họ tên', 'Giới tính', 'SĐT di động'],
          [[textCell(serialNo), strCell(contactName), strCell('MALE'), strCell('0900000284')]],
        );

      // 1. Equipment import with missing branch "' ' 'CN Quote 284": import twice + re-import stored name
      const eqFile1 = await makeBranchFile("' ' 'CN Quote 284", quotedSerial, bank.name);
      const eqRes1 = await postImport('import', impWriter, eqFile1, CREATE_BRANCHES);
      expect(outcomeOf(eqRes1)).toEqual(ONE_ROW_IMPORTED);
      expect((eqRes1.body as Partial<ImportResult>).branches_created).toHaveLength(1);

      const eqRes2 = await postImport('import', impWriter, eqFile1, CREATE_BRANCHES);
      expect(outcomeOf(eqRes2)).toEqual(ONE_ROW_IMPORTED);
      expect((eqRes2.body as Partial<ImportResult>).branches_created).toEqual([]);
      expect((eqRes2.body as Partial<ImportResult>).updated).toBe(1);

      const [storedBranch] = await testApp.db
        .select({ id: branches.id, name: branches.name })
        .from(branches)
        .where(eq(branches.customer_id, bank.id));
      expect(storedBranch).toBeDefined();
      const eqFileStored = await makeBranchFile(storedBranch!.name, quotedSerial, bank.name);
      const eqRes3 = await postImport('import', impWriter, eqFileStored, CREATE_BRANCHES);
      expect(outcomeOf(eqRes3)).toEqual(ONE_ROW_IMPORTED);
      expect((eqRes3.body as Partial<ImportResult>).branches_created).toEqual([]);

      // 2. Contact import with "' ' 'LH Quote 284": import twice + re-import stored name
      const ctFile1 = await makeContactFile(quotedSerial, "' ' 'LH Quote 284");
      const ctRes1 = await postImport('import-contacts', impWriter, ctFile1);
      expect(outcomeOf(ctRes1)).toEqual(ONE_ROW_IMPORTED);
      expect((ctRes1.body as Partial<ImportResult>).created).toBe(1);

      const ctRes2 = await postImport('import-contacts', impWriter, ctFile1);
      expect(outcomeOf(ctRes2)).toEqual(ONE_ROW_IMPORTED);
      expect((ctRes2.body as Partial<ImportResult>).created).toBe(0);

      const [storedContact] = await testApp.db
        .select({ id: contacts.id, name: contacts.name })
        .from(contacts)
        .where(eq(contacts.customer_id, bank.id));
      expect(storedContact).toBeDefined();
      const ctFileStored = await makeContactFile(quotedSerial, storedContact!.name);
      const ctRes3 = await postImport('import-contacts', impWriter, ctFileStored);
      expect(outcomeOf(ctRes3)).toEqual(ONE_ROW_IMPORTED);
      expect((ctRes3.body as Partial<ImportResult>).created).toBe(0);

      expect(await countsOf(bank.id)).toEqual({
        machines: 1,
        branches: 1,
        contacts: 1,
        links: 1,
      });

      // 3. Customer lookup with "' ' 'KH Quote 284" (stored vs parsed Excel cell) + branch import twice
      const quotedCustFile = await makeBranchFile(
        "' ' 'CN QuotedCust 284",
        quotedBankSerial,
        quotedBank.name,
      );
      const qcRes1 = await postImport('import', impWriter, quotedCustFile, CREATE_BRANCHES);
      expect(outcomeOf(qcRes1)).toEqual(ONE_ROW_IMPORTED);
      expect((qcRes1.body as Partial<ImportResult>).branches_created).toHaveLength(1);

      const qcRes2 = await postImport('import', impWriter, quotedCustFile, CREATE_BRANCHES);
      expect(outcomeOf(qcRes2)).toEqual(ONE_ROW_IMPORTED);
      expect((qcRes2.body as Partial<ImportResult>).branches_created).toEqual([]);
      expect(await countsOf(quotedBank.id)).toEqual({
        machines: 1,
        branches: 1,
        contacts: 0,
        links: 0,
      });
    });

    // Room for all limits of one case together: OBSERVE_MS twice, RESPONSE_MS and SETTLE_MS.
    describe.runIf(HAS_POSTGRES)('PostgreSQL', { timeout: 60_000 }, () => {
      /**
       * Stops import 1 in its transaction right after `reader` has read what the customer has. Import 2
       * then runs until it has read the same, or until PostgreSQL shows that it waits for import 1.
       * Only then does import 1 go on.
       */
      async function interleaveImports<TRow>(
        reader: CustomerDataReader<TRow>,
        sendFirst: () => Promise<request.Response>,
        sendSecond: () => Promise<request.Response>,
      ): Promise<[request.Response, request.Response]> {
        const firstHasRead = Promise.withResolvers<number>();
        const releaseFirst = Promise.withResolvers<void>();
        let readCount = 0;
        const read = reader.findAllByCustomerIds.bind(reader);
        const spy = vi
          .spyOn(reader, 'findAllByCustomerIds')
          .mockImplementation(async (customerIds, tx) => {
            const rows = await read(customerIds, tx);
            readCount += 1;
            if (readCount === 1) {
              firstHasRead.resolve(await getBackendPid(tx!));
              await releaseFirst.promise;
            }
            return rows;
          });
        const { send, settle } = trackRequests();
        try {
          const first = send(sendFirst());
          const firstPid = await awaitWithTimeout(
            Promise.race([
              firstHasRead.promise,
              first.then((res) => {
                throw new Error(`Import 1 ended before it read (HTTP ${res.status})`);
              }),
            ]),
            OBSERVE_MS,
            'Import 1 reading',
          );

          let isSecondDone = false;
          const second = send(
            sendSecond().finally(() => {
              isSecondDone = true;
            }),
          );
          const waiter = await waitForBlockedByPid(
            testApp.db,
            firstPid,
            () => readCount >= 2 || isSecondDone,
            OBSERVE_MS,
          );
          const isInterleaved = readCount >= 2 || waiter !== null;

          releaseFirst.resolve();
          const results = await awaitWithTimeout(
            Promise.all([first, second]),
            RESPONSE_MS,
            'Both imports',
          );
          if (!isInterleaved) {
            throw new Error(
              `Import 2 neither read nor waited for import 1 (HTTP ${results.map((r) => r.status).join(', ')})`,
            );
          }
          return results;
        } finally {
          releaseFirst.resolve();
          try {
            spy.mockRestore();
          } finally {
            await settle();
          }
        }
      }

      it('T284-01: two equipment imports creating the same new S/N return 200 and 409 serial_no, roll back the loser, and allow re-importing as update', async () => {
        const bank1 = await insertTestCustomer(testApp.db, { name: 'Import Dup SN Bank 1' });
        const bank2 = await insertTestCustomer(testApp.db, { name: 'Import Dup SN Bank 2' });
        const serialNo = 'SN-IMP-284-DUP';
        const file1 = await buildXlsx(
          ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ', 'Model'],
          [
            [
              textCell(serialNo),
              strCell('I60XL'),
              strCell(bank1.name),
              strCell('CN Dup 284 One'),
              strCell('HN Imp WV'),
              strCell('MODEL-284-1'),
            ],
          ],
        );
        const file2 = await buildXlsx(
          ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ', 'Model'],
          [
            [
              textCell(serialNo),
              strCell('I60XL'),
              strCell(bank2.name),
              strCell('CN Dup 284 Two'),
              strCell('HN Imp WV'),
              strCell('MODEL-284-2'),
            ],
          ],
        );
        const sessions = await twoSessions();
        const auditBefore = await getMaxAuditId(testApp.db);

        const eqService = testApp.app.get(EquipmentService);
        const origCreateRow = eqService.createRowInTx.bind(eqService);
        const firstInserted = Promise.withResolvers<number>();
        const releaseFirst = Promise.withResolvers<void>();
        let pausedFirst = false;
        const spy = vi
          .spyOn(eqService, 'createRowInTx')
          .mockImplementation(async (tx, input, caller, opts) => {
            const result = await origCreateRow(tx, input, caller, opts);
            if (!pausedFirst) {
              pausedFirst = true;
              firstInserted.resolve(await getBackendPid(tx));
              await releaseFirst.promise;
            }
            return result;
          });

        const { send, settle } = trackRequests();
        let waiter: Awaited<ReturnType<typeof waitForBlockedByPid>> = null;
        let firstRes!: request.Response;
        let secondRes!: request.Response;
        try {
          const first = send(postImport('import', sessions[0], file1, CREATE_BRANCHES));
          const firstPid = await awaitWithTimeout(
            Promise.race([
              firstInserted.promise,
              first.then((res) => {
                throw new Error(`Import 1 ended before inserting equipment (HTTP ${res.status})`);
              }),
            ]),
            OBSERVE_MS,
            'Import 1 inserting equipment',
          );

          let isSecondDone = false;
          const second = send(
            postImport('import', sessions[1], file2, CREATE_BRANCHES).finally(() => {
              isSecondDone = true;
            }),
          );
          waiter = await waitForBlockedByPid(testApp.db, firstPid, () => isSecondDone, OBSERVE_MS);
          releaseFirst.resolve();
          [firstRes, secondRes] = await awaitWithTimeout(
            Promise.all([first, second]),
            RESPONSE_MS,
            'Both duplicate S/N imports',
          );
        } finally {
          releaseFirst.resolve();
          try {
            spy.mockRestore();
          } finally {
            await settle();
          }
        }

        expect(waiter).not.toBeNull();
        expect(outcomeOf(firstRes)).toEqual(ONE_ROW_IMPORTED);
        expect((firstRes.body as Partial<ImportResult>).created).toBe(1);
        expect(secondRes.status).toBe(409);
        expect(secondRes.body).toEqual({
          code: 'CONFLICT',
          message: 'Equipment serial number already exists',
          details: { field: 'serial_no' },
        });

        const bank1Branches = await testApp.db
          .select({ id: branches.id })
          .from(branches)
          .where(eq(branches.customer_id, bank1.id));
        expect(bank1Branches).toHaveLength(1);
        const savedMachines = await testApp.db
          .select({
            id: equipment.id,
            serial_no: equipment.serial_no,
            customer_id: equipment.customer_id,
            branch_id: equipment.branch_id,
            model: equipment.model,
          })
          .from(equipment)
          .where(eq(equipment.serial_no, serialNo));
        expect(savedMachines).toEqual([
          {
            id: expect.any(Number) as number,
            serial_no: serialNo,
            customer_id: bank1.id,
            branch_id: bank1Branches[0]!.id,
            model: 'MODEL-284-1',
          },
        ]);

        // Loser transaction rolled back completely: 0 branches, 0 equipment, 0 audit rows.
        expect(await countsOf(bank2.id)).toEqual({
          machines: 0,
          branches: 0,
          contacts: 0,
          links: 0,
        });
        const audits = await getAuditRowsAfter(testApp.db, auditBefore);
        expect(audits.length).toBeGreaterThan(0);
        expect(
          audits.every(
            (row) =>
              (row.entity === 'branch' && row.entity_id === String(bank1Branches[0]!.id)) ||
              (row.entity === 'equipment' && row.entity_id === String(savedMachines[0]!.id)),
          ),
        ).toBe(true);

        // Re-importing file 2 now succeeds as an update.
        const retryRes = await postImport('import', sessions[1], file2, CREATE_BRANCHES);
        expect(outcomeOf(retryRes)).toEqual(ONE_ROW_IMPORTED);
        expect((retryRes.body as Partial<ImportResult>).created).toBe(0);
        expect((retryRes.body as Partial<ImportResult>).updated).toBe(1);
        const [updatedMachine] = await testApp.db
          .select({ customer_id: equipment.customer_id, model: equipment.model })
          .from(equipment)
          .where(eq(equipment.serial_no, serialNo));
        expect(updatedMachine).toEqual({ customer_id: bank2.id, model: 'MODEL-284-2' });
      });

      it('T284-02: two equipment imports creating S/N A and B in reverse order do not deadlock', async () => {
        const bank1 = await insertTestCustomer(testApp.db, { name: 'Import Rev SN Bank 1' });
        const bank2 = await insertTestCustomer(testApp.db, { name: 'Import Rev SN Bank 2' });
        const serialA = 'SN-IMP-284-REV-A';
        const serialB = 'SN-IMP-284-REV-B';
        const file1 = await machineFile([
          { serialNo: serialA, customer: bank1.name },
          { serialNo: serialB, customer: bank1.name },
        ]);
        const file2 = await machineFile([
          { serialNo: serialB, customer: bank2.name },
          { serialNo: serialA, customer: bank2.name },
        ]);
        const sessions = await twoSessions();

        const eqService = testApp.app.get(EquipmentService);
        const origCreateRow = eqService.createRowInTx.bind(eqService);
        const firstInserted = Promise.withResolvers<number>();
        const releaseFirst = Promise.withResolvers<void>();
        let pausedFirst = false;
        const spy = vi
          .spyOn(eqService, 'createRowInTx')
          .mockImplementation(async (tx, input, caller, opts) => {
            const result = await origCreateRow(tx, input, caller, opts);
            if (!pausedFirst) {
              pausedFirst = true;
              firstInserted.resolve(await getBackendPid(tx));
              await releaseFirst.promise;
            }
            return result;
          });

        const { send, settle } = trackRequests();
        let waiter: Awaited<ReturnType<typeof waitForBlockedByPid>> = null;
        let firstRes!: request.Response;
        let secondRes!: request.Response;
        try {
          const first = send(postImport('import', sessions[0], file1, CREATE_BRANCHES));
          const firstPid = await awaitWithTimeout(
            Promise.race([
              firstInserted.promise,
              first.then((res) => {
                throw new Error(`Import 1 ended before inserting first S/N (HTTP ${res.status})`);
              }),
            ]),
            OBSERVE_MS,
            'Import 1 inserting first S/N',
          );

          let isSecondDone = false;
          const second = send(
            postImport('import', sessions[1], file2, CREATE_BRANCHES).finally(() => {
              isSecondDone = true;
            }),
          );
          waiter = await waitForBlockedByPid(testApp.db, firstPid, () => isSecondDone, OBSERVE_MS);
          releaseFirst.resolve();
          [firstRes, secondRes] = await awaitWithTimeout(
            Promise.all([first, second]),
            RESPONSE_MS,
            'Both reverse-order S/N imports',
          );
        } finally {
          releaseFirst.resolve();
          try {
            spy.mockRestore();
          } finally {
            await settle();
          }
        }

        expect(waiter).not.toBeNull();
        expect([firstRes.status, secondRes.status].sort((a, b) => a - b)).toEqual([200, 409]);
        const winner = firstRes.status === 200 ? firstRes : secondRes;
        const loser = firstRes.status === 409 ? firstRes : secondRes;
        expect(outcomeOf(winner)).toEqual({
          status: 200,
          total_rows: 2,
          imported_rows: 2,
          errorCodes: [],
        });
        expect((winner.body as Partial<ImportResult>).created).toBe(2);
        expect(loser.body).toEqual({
          code: 'CONFLICT',
          message: 'Equipment serial number already exists',
          details: { field: 'serial_no' },
        });
        expect(await countsOf(bank1.id)).toEqual({
          machines: 2,
          branches: 1,
          contacts: 0,
          links: 0,
        });
        expect(await countsOf(bank2.id)).toEqual({
          machines: 0,
          branches: 0,
          contacts: 0,
          links: 0,
        });
      });

      it('T04-01: two contact imports for two machines of one customer create a new contact once', async () => {
        const bank = await insertTestCustomer(testApp.db, { name: 'Import Race Contact Bank' });
        const serials = ['SN-IMP-RACE-CT-1', 'SN-IMP-RACE-CT-2'] as const;
        const machineIds = [
          await insertMachine(serials[0], bank.id),
          await insertMachine(serials[1], bank.id),
        ];
        const files = [await contactFile([serials[0]]), await contactFile([serials[1]])] as const;
        const sessions = await twoSessions();

        const results = await interleaveImports(
          testApp.app.get(ContactsService),
          () => postImport('import-contacts', sessions[0], files[0]),
          () => postImport('import-contacts', sessions[1], files[1]),
        );
        expect(results.map(outcomeOf)).toEqual([ONE_ROW_IMPORTED, ONE_ROW_IMPORTED]);

        const contactIds = async () => {
          const rows = await testApp.db
            .select({ id: contacts.id })
            .from(contacts)
            .where(eq(contacts.customer_id, bank.id));
          return rows.map((row) => row.id);
        };
        const links = () =>
          testApp.db
            .select({
              equipment_id: equipmentContacts.equipment_id,
              contact_id: equipmentContacts.contact_id,
            })
            .from(equipmentContacts)
            .where(inArray(equipmentContacts.equipment_id, machineIds))
            .orderBy(asc(equipmentContacts.equipment_id));

        // Before the third import, which would add a link that the first one left out.
        const created = await contactIds();
        expect({ contacts: created.length }).toEqual({ contacts: 1 });
        const bothLinks = machineIds.map((id) => ({ equipment_id: id, contact_id: created[0]! }));
        expect(await links()).toEqual(bothLinks);

        const third = await postImport('import-contacts', sessions[0], files[0]);
        expect(outcomeOf(third)).toEqual(ONE_ROW_IMPORTED);
        expect(await contactIds()).toEqual(created);
        expect(await links()).toEqual(bothLinks);
      });

      it('T04-02: two equipment imports with new machines of one customer create a missing branch once', async () => {
        const bank = await insertTestCustomer(testApp.db, { name: 'Import Race Branch Bank' });
        const serials = ['SN-IMP-RACE-NEW-1', 'SN-IMP-RACE-NEW-2'] as const;
        const files = [
          await machineFile([{ serialNo: serials[0], customer: bank.name }]),
          await machineFile([{ serialNo: serials[1], customer: bank.name }]),
        ] as const;
        const sessions = await twoSessions();

        const results = await interleaveImports(
          testApp.app.get(BranchesService),
          () => postImport('import', sessions[0], files[0], CREATE_BRANCHES),
          () => postImport('import', sessions[1], files[1], CREATE_BRANCHES),
        );
        expect(
          results.map((res) => ({
            ...outcomeOf(res),
            created: (res.body as Partial<ImportResult>).created,
          })),
        ).toEqual([
          { ...ONE_ROW_IMPORTED, created: 1 },
          { ...ONE_ROW_IMPORTED, created: 1 },
        ]);

        const created = await testApp.db
          .select({ id: branches.id })
          .from(branches)
          .where(eq(branches.customer_id, bank.id));
        expect({ branches: created.length }).toEqual({ branches: 1 });
        const machines = await testApp.db
          .select({ serial_no: equipment.serial_no, branch_id: equipment.branch_id })
          .from(equipment)
          .where(eq(equipment.customer_id, bank.id))
          .orderBy(asc(equipment.serial_no));
        expect(machines).toEqual(
          serials.map((serial_no) => ({ serial_no, branch_id: created[0]!.id })),
        );
      });

      it('T04-03: two imports that name two customers in opposite order do not deadlock', async () => {
        const bankA = await insertTestCustomer(testApp.db, { name: 'Import Race Bank A' });
        const bankB = await insertTestCustomer(testApp.db, { name: 'Import Race Bank B' });
        const files = [
          await machineFile([
            { serialNo: 'SN-IMP-RACE-AB-1', customer: bankA.name },
            { serialNo: 'SN-IMP-RACE-AB-2', customer: bankB.name },
          ]),
          await machineFile([
            { serialNo: 'SN-IMP-RACE-BA-1', customer: bankB.name },
            { serialNo: 'SN-IMP-RACE-BA-2', customer: bankA.name },
          ]),
        ] as const;
        const sessions = await twoSessions();

        // Import 1 stops with the lock of A until import 2 waits for A. If import 2 took its locks in
        // the order of its file, it would hold B by then, which import 1 asks for next.
        const { send, settle } = trackRequests();
        const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
          { db: testApp.db, lockKey: [CUSTOMER_LOCK_NS, bankA.id], timeoutMs: OBSERVE_MS },
          () => send(postImport('import', sessions[0], files[0], CREATE_BRANCHES)),
          () => send(postImport('import', sessions[1], files[1], CREATE_BRANCHES)),
          // When one import fails, the helper lets the other one go on but does not wait for it.
        ).finally(settle);

        const bothRows = { status: 200, total_rows: 2, imported_rows: 2, errorCodes: [] };
        expect([blockerResult, waiterResult].map(outcomeOf)).toEqual([bothRows, bothRows]);
        const each = { machines: 2, branches: 1, contacts: 0, links: 0 };
        expect([await countsOf(bankA.id), await countsOf(bankB.id)]).toEqual([each, each]);
      });

      /** Runs `run` while another transaction holds the import lock of the customer. */
      const whileCustomerLocked = async <T>(
        ownerId: number,
        run: (holderPid: number) => Promise<T>,
      ): Promise<T> => {
        const held = Promise.withResolvers<number>();
        const released = Promise.withResolvers<void>();
        const holder = testApp.db.transaction(async (tx) => {
          await setTransactionLockTimeout(tx, OBSERVE_MS);
          await acquireAdvisoryXactLock(tx, [CUSTOMER_LOCK_NS, ownerId]);
          held.resolve(await getBackendPid(tx));
          await released.promise;
        });
        try {
          // A holder that fails never resolves `held`.
          const holderPid = await Promise.race([
            held.promise,
            holder.then((): never => {
              throw new Error('The holder ended before it was released');
            }),
          ]);
          return await run(holderPid);
        } finally {
          released.resolve();
          await holder;
        }
      };

      /** A customer and a file with one valid row that would create a contact or a machine and a branch. */
      const oneRowImport = async (path: ImportPath, tag: string) => {
        const bank = await insertTestCustomer(testApp.db, { name: `Import ${tag} Bank ${path}` });
        const serialNo = `SN-IMP-${tag}-${path}`;
        if (path === 'import-contacts') {
          await insertMachine(serialNo, bank.id);
          return { ownerId: bank.id, file: await contactFile([serialNo]), fields: {} };
        }
        const file = await machineFile([{ serialNo, customer: bank.name }]);
        return { ownerId: bank.id, file, fields: CREATE_BRANCHES };
      };
      const writtenFor = async (ownerId: number) => ({
        ...(await countsOf(ownerId)),
        lastAuditId: await getMaxAuditId(testApp.db),
      });

      it.each(['import-contacts', 'import'] as const)(
        'T04-04: %s that waits too long for the customer is 429 LOCK_TIMEOUT and writes nothing',
        async (path) => {
          const { ownerId, file, fields } = await oneRowImport(path, 'TIMEOUT');
          const before = await writtenFor(ownerId);
          const { send, settle } = trackRequests();
          const { hasWaited, res } = await whileCustomerLocked(ownerId, async (holderPid) => {
            let isDone = false;
            const pending = send(
              postImport(path, impWriter, file, fields).finally(() => {
                isDone = true;
              }),
            );
            const waiter = await waitForBlockedByPid(
              testApp.db,
              holderPid,
              () => isDone,
              OBSERVE_MS,
            );
            return {
              hasWaited: waiter !== null,
              res: await awaitWithTimeout(pending, RESPONSE_MS, `Refused ${path}`),
            };
          }).finally(settle);

          const { code, details } = res.body as { code?: string; details?: { reason?: string } };
          expect([hasWaited, res.status, code, details?.reason]).toEqual([
            true,
            429,
            'RATE_LIMITED',
            'LOCK_TIMEOUT',
          ]);
          expect(await writtenFor(ownerId)).toEqual(before);
        },
      );

      it.each(['import-contacts', 'import'] as const)(
        'T04-05: a dry run of %s answers while the customer is locked',
        async (path) => {
          const { ownerId, file, fields } = await oneRowImport(path, 'DRY');
          const before = await writtenFor(ownerId);
          const { send, settle } = trackRequests();
          // A dry run has no `lock_timeout`, so one that asked for the lock would wait until it is
          // released. That happens only after the answer, or as soon as the wait is seen.
          const res = await whileCustomerLocked(ownerId, async (holderPid) => {
            let isDone = false;
            const pending = send(
              postImport(path, impWriter, file, { ...fields, dry_run: 'true' }).finally(() => {
                isDone = true;
              }),
            );
            const neverWaits = waitForBlockedByPid(
              testApp.db,
              holderPid,
              () => isDone,
              RESPONSE_MS,
            ).then((waiter) => {
              if (waiter !== null) {
                throw new Error(`Dry run of ${path} waits for the lock of the customer`);
              }
            });
            const [answer] = await Promise.all([
              awaitWithTimeout(pending, RESPONSE_MS, `Dry run of ${path}`),
              neverWaits,
            ]);
            return answer;
          }).finally(settle);

          expect({
            ...outcomeOf(res),
            valid_rows: (res.body as Partial<ImportResult>).valid_rows,
          }).toEqual({
            status: 200,
            total_rows: 1,
            valid_rows: 1,
            imported_rows: 0,
            errorCodes: [],
          });
          expect(await writtenFor(ownerId)).toEqual(before);
        },
      );

      describe('T04-06 [Hồi quy]: a machine moves to another customer while it gets a contact', () => {
        const NOTHING = { machines: 0, branches: 0, contacts: 0, links: 0 };

        const moveCase = async (tag: string) => {
          const from = await insertTestCustomer(testApp.db, { name: `Import Move ${tag} From` });
          const to = await insertTestCustomer(testApp.db, { name: `Import Move ${tag} To` });
          const serialNo = `SN-IMP-MOVE-${tag}`;
          await insertMachine(serialNo, from.id);
          const moveRows = await machineFile([{ serialNo, customer: to.name }]);
          const contactRows = await contactFile([serialNo]);
          const [moveSession, contactSession] = await twoSessions();
          return {
            from,
            to,
            move: () => postImport('import', moveSession, moveRows, CREATE_BRANCHES),
            addContact: () => postImport('import-contacts', contactSession, contactRows),
          };
        };

        it('T04-06: the move comes first, so the contact is created for the new customer', async () => {
          const { from, to, move, addContact } = await moveCase('FIRST');
          const results = await interleaveImports(
            testApp.app.get(BranchesService),
            move,
            addContact,
          );
          expect(results.map(outcomeOf)).toEqual([ONE_ROW_IMPORTED, ONE_ROW_IMPORTED]);
          expect({ from: await countsOf(from.id), to: await countsOf(to.id) }).toEqual({
            from: NOTHING,
            to: { machines: 1, branches: 1, contacts: 1, links: 1 },
          });
        });

        it('T04-06: the contact comes first, so the move is refused with EQUIPMENT_HAS_CONTACTS', async () => {
          const { from, to, move, addContact } = await moveCase('LAST');
          const results = await interleaveImports(
            testApp.app.get(ContactsService),
            addContact,
            move,
          );
          expect(results.map(outcomeOf)).toEqual([
            ONE_ROW_IMPORTED,
            {
              status: 200,
              total_rows: 1,
              imported_rows: 0,
              errorCodes: ['EQUIPMENT_HAS_CONTACTS'],
            },
          ]);
          expect({ from: await countsOf(from.id), to: await countsOf(to.id) }).toEqual({
            from: { machines: 1, branches: 0, contacts: 1, links: 1 },
            to: NOTHING,
          });
        });
      });
    });
  });
});
