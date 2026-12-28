import type { ImportResult } from '@vpm/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import type { Db } from '../../src/db/client.js';
import {
  rolePermissions,
  roles,
  userStations,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { BranchesService } from '../../src/modules/m2-customers/branches.service.js';
import { ContactsService } from '../../src/modules/m2-customers/contacts.service.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import {
  equipment,
  equipmentContacts,
  equipmentModules,
} from '../../src/modules/m3-equipment/schema.js';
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

    describe('two imports at the same time (#277)', () => {
      const OBSERVE_MS = 4_000;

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
        path: 'import' | 'import-contacts',
        session: FreshLoginSession,
        file: Buffer,
        fields: Record<string, string> = {},
      ) =>
        awaitSensitiveRequest(
          `POST /equipment/${path}`,
          request(testApp.app.getHttpServer())
            .post(`/api/v1/equipment/${path}`)
            .set('Cookie', session.cookie)
            .set('X-CSRF-Token', session.csrfToken)
            .field({ mode: 'ALL_OR_NOTHING', dry_run: 'false', ...fields })
            .attach('file', file, 'import.xlsx'),
        );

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
        const sent: Promise<request.Response>[] = [];
        try {
          const first = sendFirst();
          sent.push(first);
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
          const second = sendSecond().finally(() => {
            isSecondDone = true;
          });
          sent.push(second);
          const waiter = await waitForBlockedByPid(
            testApp.db,
            firstPid,
            () => readCount >= 2 || isSecondDone,
            OBSERVE_MS,
          );
          const isInterleaved = readCount >= 2 || waiter !== null;

          releaseFirst.resolve();
          const results = await Promise.all([first, second]);
          if (!isInterleaved) {
            throw new Error(
              `Import 2 neither read nor waited for import 1 (HTTP ${results.map((r) => r.status).join(', ')})`,
            );
          }
          return results;
        } finally {
          releaseFirst.resolve();
          await Promise.allSettled(sent);
          spy.mockRestore();
        }
      }

      it('T04-01: two contact imports for two machines of one customer create a new contact once', async () => {
        const bank = await insertTestCustomer(testApp.db, { name: 'Import Race Contact Bank' });
        const serials = ['SN-IMP-RACE-CT-1', 'SN-IMP-RACE-CT-2'] as const;
        const machines = await testApp.db
          .insert(equipment)
          .values(
            serials.map((serial_no) => ({
              serial_no,
              equipment_type: 'I60XL',
              customer_id: bank.id,
              station_id: hnStationId,
            })),
          )
          .returning({ id: equipment.id });
        const machineIds = machines.map((m) => m.id).sort((a, b) => a - b);
        const contactFile = (serialNo: string) =>
          buildXlsx(
            ['Số seri thiết bị', 'Họ tên', 'Giới tính', 'SĐT di động'],
            [
              [
                textCell(serialNo),
                strCell('Imp Race Contact'),
                strCell('MALE'),
                strCell('0900000277'),
              ],
            ],
          );
        const files = [await contactFile(serials[0]), await contactFile(serials[1])] as const;
        const sessions = await twoSessions();

        const results = await interleaveImports(
          testApp.app.get(ContactsService),
          () => postImport('import-contacts', sessions[0], files[0]),
          () => postImport('import-contacts', sessions[1], files[1]),
        );
        expect(results.map(outcomeOf)).toEqual([ONE_ROW_IMPORTED, ONE_ROW_IMPORTED]);

        const third = await postImport('import-contacts', sessions[0], files[0]);
        const created = await testApp.db
          .select({ id: contacts.id })
          .from(contacts)
          .where(eq(contacts.customer_id, bank.id));
        expect({ contacts: created.length, thirdImport: outcomeOf(third) }).toEqual({
          contacts: 1,
          thirdImport: ONE_ROW_IMPORTED,
        });
        const links = await testApp.db
          .select({
            equipment_id: equipmentContacts.equipment_id,
            contact_id: equipmentContacts.contact_id,
          })
          .from(equipmentContacts)
          .where(inArray(equipmentContacts.equipment_id, machineIds))
          .orderBy(asc(equipmentContacts.equipment_id));
        expect(links).toEqual(
          machineIds.map((id) => ({ equipment_id: id, contact_id: created[0]!.id })),
        );
      });

      it('T04-02: two equipment imports with new machines of one customer create a missing branch once', async () => {
        const bank = await insertTestCustomer(testApp.db, { name: 'Import Race Branch Bank' });
        const serials = ['SN-IMP-RACE-NEW-1', 'SN-IMP-RACE-NEW-2'] as const;
        const machineFile = (serialNo: string) =>
          buildXlsx(
            ['Số seri (S/N)', 'Loại thiết bị', 'Khách hàng', 'Chi nhánh', 'Trạm dịch vụ'],
            [
              [
                textCell(serialNo),
                strCell('I60XL'),
                strCell(bank.name),
                strCell('CN Imp Race'),
                strCell('HN Imp WV'),
              ],
            ],
          );
        const files = [await machineFile(serials[0]), await machineFile(serials[1])] as const;
        const sessions = await twoSessions();
        const fields = { create_missing_branches: 'true' };

        const results = await interleaveImports(
          testApp.app.get(BranchesService),
          () => postImport('import', sessions[0], files[0], fields),
          () => postImport('import', sessions[1], files[1], fields),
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
    });
  });
});
