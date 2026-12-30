import { and, asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { ApiError } from '../../src/common/errors.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { CatalogService } from '../../src/modules/m1-platform/core/catalog.service.js';
import { auditLog, catalogs } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitWithTimeout } from '../helpers/writer-verification.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

describe('M1 Catalog (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let catalogService: CatalogService;
  let adminUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;
  let signerUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    catalogService = testApp.app.get(CatalogService);
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'catalog.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'catalog.eng',
      roleCodes: ['ENG'],
    });
    const cust = await insertTestCustomer(testApp.db);
    signerUser = await createAndLoginUser(testApp.db, server, {
      username: 'catalog.signer',
      customer_id: cust.id,
      roleCodes: ['CUSTOMER_SIGNER'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('returns seeded EQUIPMENT_STATUS with 8 codes in exact spec section 7 order for any logged-in user', async () => {
    const server = testApp.app.getHttpServer();

    for (const user of [adminUser, engUser, signerUser]) {
      const res = await request(server)
        .get('/api/v1/catalog/EQUIPMENT_STATUS')
        .set('Cookie', user.cookie);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      const items = res.body as Array<{
        code: string;
        label_vi: string;
        label_en: string;
        sort: number;
        active: boolean;
      }>;
      expectSafeEqual(
        items.map((i) => i.code),
        [
          'IN_USE',
          'TO_BE_INSTALLED',
          'SUSPENDED_SERVICE',
          'SCRAPPED',
          'RETURNED_BACK',
          'DEMO',
          'PILOT',
          'TEST',
        ],
        'items.map i must match the expected value (value withheld)',
      );
      expectSafeMatch(
        items[0],
        {
          code: 'IN_USE',
          label_vi: 'Đang sử dụng',
          label_en: 'In Use',
          sort: 1,
          active: true,
        },
        'items[0] must match the expected value (value withheld)',
      );
    }

    // Seeded SERVICE_STATUS, BRANCH_TYPE, GENDER, OS, and empty EQUIPMENT_TYPE
    const osRes = await request(server).get('/api/v1/catalog/OS').set('Cookie', adminUser.cookie);
    expect(osRes.status).toBe(200);
    expectSafeEqual(
      (osRes.body as Array<{ code: string }>).map((i) => i.code),
      ['WIN_XP', 'WIN_2000', 'WIN_NT', 'WIN_XPE', 'WIN_7', 'WIN_10'],
      'osRes.body.map i must match the expected value (value withheld)',
    );

    const eqLineRes = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_LINE')
      .set('Cookie', adminUser.cookie);
    expect(eqLineRes.status).toBe(200);
    expectSafeEqual(
      (eqLineRes.body as Array<{ code: string; label_vi: string; label_en: string }>).map((i) => ({
        code: i.code,
        label_vi: i.label_vi,
        label_en: i.label_en,
      })),
      [
        { code: 'VTM', label_vi: 'VTM', label_en: 'VTM' },
        { code: 'CDM', label_vi: 'CDM', label_en: 'CDM' },
        { code: 'CRS', label_vi: 'CRS', label_en: 'CRS' },
        { code: 'ATM', label_vi: 'ATM', label_en: 'ATM' },
        { code: 'EKYC', label_vi: 'eKYC', label_en: 'eKYC' },
      ],
      'eqLineRes.body.map i code i.code label_vi i.label_vi label_e must match the expected value (value withheld)',
    );

    const eqTypeRes = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie);
    expect(eqTypeRes.status).toBe(200);
    const eqTypes = eqTypeRes.body as Array<{ code: string; parent_code: string | null }>;
    expectSafeEqual(
      eqTypes.map((i) => i.code),
      [
        'CM100VA',
        'CM200',
        'CM200V',
        'CM400',
        'CM600',
        'H22T',
        'H34N',
        'H34NL',
        'H68N',
        'H68NL',
        'H68V',
        'i62',
        'i66',
        'I93',
        'PS2800L',
        'STM1000',
        'CDMP5500',
        'I60XL',
        'I60NL',
        'H68VL',
        'CRS',
        'S005',
      ],
      'eqTypes.map i must match the expected value (value withheld)',
    );
    const parentByCode = new Map(eqTypes.map((i) => [i.code, i.parent_code]));
    expectSafe(
      Object.is(parentByCode.get('S005'), 'EKYC'),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('CDMP5500'), 'CDM'),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('I60XL'), 'VTM'),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('H68VL'), 'VTM'),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('CRS'), 'CRS'),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('CM200'), null),
      'parentByCode.get must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(parentByCode.get('i62'), null),
      'parentByCode.get must match the expected value (value withheld)',
    );
  });

  it('returns 404 for unknown catalog groups and 403 when non-catalog.manage calls PUT', async () => {
    const server = testApp.app.getHttpServer();

    const getUnknown = await request(server)
      .get('/api/v1/catalog/UNKNOWN_GROUP')
      .set('Cookie', adminUser.cookie);
    expect(getUnknown.status).toBe(404);
    expectSafeMatch(
      getUnknown.body,
      { code: 'NOT_FOUND' },
      'getUnknown body must match the expected value (body withheld)',
    );

    const putUnknown = await request(server)
      .put('/api/v1/catalog/UNKNOWN_GROUP')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [{ code: 'X', label_vi: 'X', label_en: 'X', sort: 1, active: true }],
      });
    expect(putUnknown.status).toBe(404);
    expectSafeMatch(
      putUnknown.body,
      { code: 'NOT_FOUND' },
      'putUnknown body must match the expected value (body withheld)',
    );

    const engPut = await request(server)
      .put('/api/v1/catalog/OS')
      .set('Cookie', engUser.cookie)
      .set('X-CSRF-Token', engUser.csrfToken)
      .send({
        items: [
          { code: 'WIN_11', label_vi: 'Windows 11', label_en: 'Windows 11', sort: 7, active: true },
        ],
      });
    expect(engPut.status).toBe(403);
    expectSafeMatch(
      engPut.body,
      { code: 'FORBIDDEN' },
      'engPut body must match the expected value (body withheld)',
    );
  });

  it('adds WIN_11 to extensible OS group, rejects case-insensitive duplicate win_xp with 409, and preserves unmentioned codes', async () => {
    const server = testApp.app.getHttpServer();

    const addRes = await request(server)
      .put('/api/v1/catalog/OS')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'WIN_11',
            label_vi: 'Windows 11',
            label_en: 'Windows 11',
            sort: 7,
            active: true,
          },
        ],
      });
    expect(addRes.status).toBe(200);
    const osItems = addRes.body as Array<{ code: string }>;
    expectSafeEqual(
      osItems.map((i) => i.code),
      ['WIN_XP', 'WIN_2000', 'WIN_NT', 'WIN_XPE', 'WIN_7', 'WIN_10', 'WIN_11'],
      'osItems.map i must match the expected value (value withheld)',
    );

    const auditsBeforeConflict = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));

    // Case-insensitive duplicate of existing WIN_XP -> 409 CONFLICT
    const dupRes = await request(server)
      .put('/api/v1/catalog/OS')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'win_xp',
            label_vi: 'Windows XP Duplicate',
            label_en: 'Windows XP Duplicate',
            sort: 99,
            active: true,
          },
        ],
      });
    expect(dupRes.status).toBe(409);
    expectSafeMatch(
      dupRes.body,
      {
        code: 'CONFLICT',
        details: { field: 'code' },
      },
      'dupRes body must match the expected value (body withheld)',
    );

    // Duplicate case-insensitively within the same PUT payload -> 409 CONFLICT
    const dupInPayload = await request(server)
      .put('/api/v1/catalog/OS')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          { code: 'LINUX_A', label_vi: 'Linux A', label_en: 'Linux A', sort: 8, active: true },
          { code: 'linux_a', label_vi: 'Linux A2', label_en: 'Linux A2', sort: 9, active: true },
        ],
      });
    expect(dupInPayload.status).toBe(409);
    expectSafeMatch(
      dupInPayload.body,
      {
        code: 'CONFLICT',
        details: { field: 'code' },
      },
      'dupInPayload body must match the expected value (body withheld)',
    );

    // Failed writes did not write audit_log
    const auditsAfterConflict = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));
    expectSafe(
      auditsAfterConflict.length === auditsBeforeConflict.length,
      'rejected catalog create must not add an audit row',
    );
  });

  it('rejects adding new codes to non-extensible groups (GENDER) with 422 CATALOG_NOT_EXTENSIBLE', async () => {
    const server = testApp.app.getHttpServer();

    const auditsBefore = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));

    const res = await request(server)
      .put('/api/v1/catalog/GENDER')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'OTHER',
            label_vi: 'Khác',
            label_en: 'Other',
            sort: 3,
            active: true,
          },
        ],
      });
    expect(res.status).toBe(422);
    expectSafeMatch(
      res.body,
      { code: 'CATALOG_NOT_EXTENSIBLE' },
      'res body must match the expected value (body withheld)',
    );

    const auditsAfter = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));
    expectSafe(
      auditsAfter.length === auditsBefore.length,
      'rejected catalog update must not add an audit row',
    );
  });

  it('updates label_vi with audit_log, deactivates DEMO, respects include_inactive, and enforces CatalogService.assertCode', async () => {
    const server = testApp.app.getHttpServer();

    // Update label_vi of IN_USE and deactivate DEMO
    const putRes = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_STATUS')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'IN_USE',
            label_vi: 'Đang hoạt động',
            label_en: 'In Use',
            sort: 1,
            active: true,
          },
          {
            code: 'DEMO',
            label_vi: 'DEMO',
            label_en: 'DEMO',
            sort: 6,
            active: false,
          },
        ],
      });
    expect(putRes.status).toBe(200);

    // Default GET omits inactive DEMO
    const activeOnly = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_STATUS')
      .set('Cookie', adminUser.cookie);
    expect(activeOnly.status).toBe(200);
    const activeCodes = (activeOnly.body as Array<{ code: string }>).map((i) => i.code);
    expectSafe(
      !activeCodes.includes('DEMO'),
      'inactive codes must be hidden by default (value withheld)',
    );
    expectSafe(activeCodes.includes('IN_USE'), 'active codes must be listed (value withheld)');

    // include_inactive=true returns DEMO with active: false
    const withInactive = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_STATUS?include_inactive=true')
      .set('Cookie', adminUser.cookie);
    expect(withInactive.status).toBe(200);
    const demoItem = (withInactive.body as Array<{ code: string; active: boolean }>).find(
      (i) => i.code === 'DEMO',
    );
    expectSafeMatch(
      demoItem,
      { code: 'DEMO', active: false },
      'demoItem must match the expected value (value withheld)',
    );

    // Audit log recorded label_vi change on IN_USE
    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'))
      .orderBy(asc(auditLog.id));
    expect(
      audits.some(
        (r) =>
          r.field === 'label_vi' &&
          r.old_value === 'Đang sử dụng' &&
          r.new_value === 'Đang hoạt động',
      ),
    ).toBe(true);

    // CatalogService.assertCode checks
    expect(await catalogService.assertCode('EQUIPMENT_STATUS', 'in_use')).toBe('IN_USE');

    let unknownErr: unknown;
    try {
      await catalogService.assertCode('EQUIPMENT_STATUS', 'NO_SUCH_CODE');
    } catch (err) {
      unknownErr = err;
    }
    expect(unknownErr).toBeInstanceOf(ApiError);
    expect((unknownErr as ApiError).status).toBe(422);
    expectSafe(
      Object.is((unknownErr as ApiError).code, 'CATALOG_CODE_UNKNOWN'),
      'unknownErr.code must match the expected value (value withheld)',
    );

    let inactiveErr: unknown;
    try {
      await catalogService.assertCode('EQUIPMENT_STATUS', 'DEMO');
    } catch (err) {
      inactiveErr = err;
    }
    expect(inactiveErr).toBeInstanceOf(ApiError);
    expect((inactiveErr as ApiError).status).toBe(422);
    expectSafe(
      Object.is((inactiveErr as ApiError).code, 'CATALOG_CODE_INACTIVE'),
      'inactiveErr.code must match the expected value (value withheld)',
    );

    // With { current: 'DEMO' }, inactive code is accepted and returns canonical code
    expect(await catalogService.assertCode('EQUIPMENT_STATUS', 'demo', { current: 'DEMO' })).toBe(
      'DEMO',
    );
  });

  it('validates parent_code against active parentGroup for EQUIPMENT_TYPE while preserving OS behavior', async () => {
    const server = testApp.app.getHttpServer();

    // Case-insensitive match against active EQUIPMENT_LINE stores canonical code
    const addWithParent = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'X1',
            parent_code: 'vtm',
            label_vi: 'X1',
            label_en: 'X1',
            sort: 100,
            active: true,
          },
        ],
      });
    expect(addWithParent.status).toBe(200);
    const x1 = (addWithParent.body as Array<{ code: string; parent_code: string | null }>).find(
      (i) => i.code === 'X1',
    );
    expectSafe(
      Object.is(x1?.parent_code, 'VTM'),
      'x1.parent_code must match the expected value (value withheld)',
    );

    // Unknown parent_code -> 422 CATALOG_PARENT_INVALID with details.field = 'parent_code'
    const badParent = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'X2',
            parent_code: 'ABC',
            label_vi: 'X2',
            label_en: 'X2',
            sort: 101,
            active: true,
          },
        ],
      });
    expect(badParent.status).toBe(422);
    expectSafeMatch(
      badParent.body,
      {
        code: 'CATALOG_PARENT_INVALID',
        details: { field: 'parent_code' },
      },
      'badParent body must match the expected value (body withheld)',
    );

    // Deactivate ATM line -> assigning ATM as parent_code must also fail with 422 CATALOG_PARENT_INVALID
    const deactivateAtm = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_LINE')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'ATM',
            label_vi: 'ATM',
            label_en: 'ATM',
            sort: 4,
            active: false,
          },
        ],
      });
    expect(deactivateAtm.status).toBe(200);

    const inactiveParent = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'X3',
            parent_code: 'atm',
            label_vi: 'X3',
            label_en: 'X3',
            sort: 102,
            active: true,
          },
        ],
      });
    expect(inactiveParent.status).toBe(422);
    expectSafeMatch(
      inactiveParent.body,
      {
        code: 'CATALOG_PARENT_INVALID',
        details: { field: 'parent_code' },
      },
      'inactiveParent body must match the expected value (body withheld)',
    );

    // parent_code: null is allowed
    const nullParent = await request(server)
      .put('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'X1',
            parent_code: null,
            label_vi: 'X1',
            label_en: 'X1',
            sort: 100,
            active: true,
          },
        ],
      });
    expect(nullParent.status).toBe(200);
    const x1Cleared = (nullParent.body as Array<{ code: string; parent_code: string | null }>).find(
      (i) => i.code === 'X1',
    );
    expectSafe(
      Object.is(x1Cleared?.parent_code, null),
      'x1Cleared.parent_code must match the expected value (value withheld)',
    );

    // Group without parentGroup (OS) keeps existing behavior with arbitrary parent_code
    const osWithParent = await request(server)
      .put('/api/v1/catalog/OS')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [
          {
            code: 'WIN_CUSTOM',
            parent_code: 'ABC',
            label_vi: 'Windows Custom',
            label_en: 'Windows Custom',
            sort: 99,
            active: true,
          },
        ],
      });
    expect(osWithParent.status).toBe(200);
    const osCustom = (
      osWithParent.body as Array<{ code: string; parent_code: string | null }>
    ).find((i) => i.code === 'WIN_CUSTOM');
    expectSafe(
      Object.is(osCustom?.parent_code, 'ABC'),
      'osCustom.parent_code must match the expected value (value withheld)',
    );
  });
});

describe('M1 Catalog concurrent insert ordering (e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let admin1: LoggedInTestUser;
  let admin2: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    admin1 = await createAndLoginUser(testApp.db, server, {
      username: 'catalog.race.admin1',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    admin2 = await createAndLoginUser(testApp.db, server, {
      username: 'catalog.race.admin2',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('inserts new catalog codes in ascending ASCII lower(code) order regardless of payload order', async () => {
    const server = testApp.app.getHttpServer();

    // Ensure extensible group OS is truly empty before inserting.
    await testApp.db.delete(catalogs).where(eq(catalogs.group, 'OS'));
    const beforeRows = await testApp.db
      .select({ id: catalogs.id })
      .from(catalogs)
      .where(eq(catalogs.group, 'OS'));
    expectSafeEqual(beforeRows, [], 'catalog code must not exist before the first create');

    const insertedCodes: string[] = [];
    const origTransaction = testApp.db.transaction.bind(testApp.db);
    testApp.db.transaction = ((cb: (tx: typeof testApp.db) => Promise<unknown>, cfg?: unknown) =>
      origTransaction(async (tx) => {
        const session = (
          tx as unknown as {
            _: {
              session: {
                prepareQuery: (
                  query: { sql: string; params: unknown[] },
                  ...rest: unknown[]
                ) => unknown;
              };
            };
          }
        )._.session;
        const origPrepare = session.prepareQuery.bind(session);
        session.prepareQuery = (query: { sql: string; params: unknown[] }, ...rest: unknown[]) => {
          if (
            /^\s*insert\s+into\s+"catalog"/i.test(query.sql) &&
            typeof query.params[1] === 'string'
          ) {
            insertedCodes.push(query.params[1]);
          }
          return origPrepare(query, ...rest);
        };
        return cb(tx);
      }, cfg as never)) as typeof testApp.db.transaction;

    try {
      // Mixed casing ('Z_SORT', 'a_sort', 'M_SORT') with `sort` reversed against `lower(code)`:
      // raw ASCII order is M < Z < a, `sort` order is Z(1) < M(2) < a(3),
      // while normalized lower(code) ASCII order is a_sort < m_sort < z_sort.
      const res = await request(server)
        .put('/api/v1/catalog/OS')
        .set('Cookie', admin1.cookie)
        .set('X-CSRF-Token', admin1.csrfToken)
        .send({
          items: [
            { code: 'Z_SORT', label_vi: 'Z', label_en: 'Z', sort: 1, active: true },
            { code: 'a_sort', label_vi: 'A', label_en: 'A', sort: 3, active: true },
            { code: 'M_SORT', label_vi: 'M', label_en: 'M', sort: 2, active: true },
          ],
        });
      expect(res.status).toBe(200);
      expectSafeEqual(
        insertedCodes,
        ['a_sort', 'M_SORT', 'Z_SORT'],
        'insertedCodes must match the expected value (value withheld)',
      );

      // Mix exact-match update with unsorted new codes whose `sort` is reversed against `lower(code)`
      // -> updates preserved, new inserts still sorted by lower(code).
      insertedCodes.length = 0;
      const mixedRes = await request(server)
        .put('/api/v1/catalog/OS')
        .set('Cookie', admin1.cookie)
        .set('X-CSRF-Token', admin1.csrfToken)
        .send({
          items: [
            { code: 'Z_EXTRA', label_vi: 'Z Extra', label_en: 'Z Extra', sort: 4, active: true },
            { code: 'a_sort', label_vi: 'A Updated', label_en: 'A Updated', sort: 3, active: true },
            { code: 'b_extra', label_vi: 'B Extra', label_en: 'B Extra', sort: 5, active: true },
          ],
        });
      expect(mixedRes.status).toBe(200);
      expectSafeEqual(
        insertedCodes,
        ['b_extra', 'Z_EXTRA'],
        'insertedCodes must match the expected value (value withheld)',
      );
      const aSort = (mixedRes.body as Array<{ code: string; label_vi: string }>).find(
        (i) => i.code === 'a_sort',
      );
      expectSafe(
        Object.is(aSort?.label_vi, 'A Updated'),
        'aSort.label_vi must match the expected value (value withheld)',
      );
    } finally {
      testApp.db.transaction = origTransaction;
    }
  });

  it.runIf(process.env['TEST_DATABASE_URL'])(
    'serializes concurrent reversed inserts into an empty extensible group without deadlock (PostgreSQL)',
    { timeout: 20_000 },
    async () => {
      const server = testApp.app.getHttpServer();

      // Empty extensible group OS so existingRows SELECT ... FOR UPDATE locks 0 rows.
      await testApp.db.delete(catalogs).where(eq(catalogs.group, 'OS'));
      const beforeRows = await testApp.db
        .select({ id: catalogs.id })
        .from(catalogs)
        .where(eq(catalogs.group, 'OS'));
      expectSafeEqual(beforeRows, [], 'catalog code must not exist before the second create');

      const [maxAuditRow] = await testApp.db
        .select({ maxId: sql<number>`coalesce(max(${auditLog.id}), 0)::int` })
        .from(auditLog);
      const maxAuditId = Number(maxAuditRow?.maxId ?? 0);

      const itemA = {
        code: 'RACE_A',
        label_vi: 'Race A',
        label_en: 'Race A',
        sort: 1,
        active: true,
      };
      const itemB = {
        code: 'RACE_B',
        label_vi: 'Race B',
        label_en: 'Race B',
        sort: 2,
        active: true,
      };

      const t1InsertedA = Promise.withResolvers<number>();
      const releaseT1 = Promise.withResolvers<void>();
      let hookedT1 = false;

      const origTransaction = testApp.db.transaction.bind(testApp.db);
      testApp.db.transaction = ((cb: (tx: typeof testApp.db) => Promise<unknown>, cfg?: unknown) =>
        origTransaction(async (tx) => {
          const session = (
            tx as unknown as {
              _: {
                session: {
                  prepareQuery: (
                    query: { sql: string; params: unknown[] },
                    ...rest: unknown[]
                  ) => { execute: (...args: unknown[]) => Promise<unknown> };
                };
              };
            }
          )._.session;
          const origPrepare = session.prepareQuery.bind(session);
          session.prepareQuery = (
            query: { sql: string; params: unknown[] },
            ...rest: unknown[]
          ) => {
            const prepared = origPrepare(query, ...rest);
            if (
              !hookedT1 &&
              /^\s*insert\s+into\s+"catalog"/i.test(query.sql) &&
              query.params.includes('RACE_A')
            ) {
              hookedT1 = true;
              const origExecute = prepared.execute.bind(prepared);
              prepared.execute = async (...args: unknown[]) => {
                try {
                  const result = await origExecute(...args);
                  const pidResult = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
                  const pid = extractRows<{ pid: number }>(pidResult)[0]?.pid;
                  if (pid === undefined) {
                    throw new Error('Missing backend PID for T1');
                  }
                  t1InsertedA.resolve(pid);
                  await releaseT1.promise;
                  return result;
                } catch (err) {
                  t1InsertedA.reject(err);
                  throw err;
                }
              };
            }
            return prepared;
          };
          return cb(tx);
        }, cfg as never)) as typeof testApp.db.transaction;

      let observedWaiter = false;
      let t2CompletedEarly = false;

      try {
        // T1 sends [A, B] from session 1 and pauses right after INSERT A succeeds, before INSERT B.
        const t1Promise = Promise.resolve(
          request(server)
            .put('/api/v1/catalog/OS')
            .set('Cookie', admin1.cookie)
            .set('X-CSRF-Token', admin1.csrfToken)
            .send({ items: [itemA, itemB] }),
        );

        const t1Pid = await awaitWithTimeout(
          t1InsertedA.promise,
          10_000,
          'T1 did not complete INSERT A',
        );

        // T2 sends [B, A] from session 2 with reversed `sort` (B=1, A=2), opposite of `lower(code)`.
        const t2Promise = Promise.resolve(
          request(server)
            .put('/api/v1/catalog/OS')
            .set('Cookie', admin2.cookie)
            .set('X-CSRF-Token', admin2.csrfToken)
            .send({
              items: [
                { ...itemB, sort: 1 },
                { ...itemA, sort: 2 },
              ],
            }),
        ).then((res) => {
          if (!observedWaiter) {
            t2CompletedEarly = true;
          }
          return res;
        });

        // Wait until pg_locks proves T2 is actively blocked by T1, then release T1.
        let pollError: Error | undefined;
        try {
          await vi.waitFor(
            async () => {
              if (t2CompletedEarly) {
                return;
              }
              let blocked: unknown;
              try {
                blocked = await testApp.db.execute(sql`
                  SELECT 1 FROM pg_locks
                  WHERE NOT granted AND ${t1Pid} = ANY(pg_blocking_pids(pid))
                  LIMIT 1
                `);
              } catch (err) {
                pollError = err instanceof Error ? err : new Error(String(err));
                return;
              }
              if (extractRows(blocked).length > 0) {
                observedWaiter = true;
                return;
              }
              throw new Error('T2 not yet blocked on pg_locks');
            },
            { timeout: 10_000, interval: 15 },
          );
        } catch (err) {
          if (
            !(err instanceof Error) ||
            (err.message !== 'T2 not yet blocked on pg_locks' &&
              !err.message.startsWith('Timed out'))
          ) {
            throw err;
          }
        }
        if (pollError !== undefined) {
          throw pollError;
        }

        releaseT1.resolve();
        const [res1, res2] = await Promise.all([t1Promise, t2Promise]);

        expect(observedWaiter).toBe(true);
        expect(t2CompletedEarly).toBe(false);
        expect([res1.status, res2.status]).not.toContain(500);
        expect(res1.status).toBe(200);
        expect(res2.status).toBe(409);
        expectSafeMatch(
          res2.body,
          {
            code: 'CONFLICT',
            details: { field: 'code' },
          },
          'res2 body must match the expected value (body withheld)',
        );

        // Exactly two unique codes persisted.
        const persisted = await testApp.db
          .select({ code: catalogs.code })
          .from(catalogs)
          .where(eq(catalogs.group, 'OS'))
          .orderBy(asc(catalogs.code));
        expectSafeEqual(
          persisted.map((r) => r.code),
          ['RACE_A', 'RACE_B'],
          'persisted.map r must match the expected value (value withheld)',
        );

        // Rolled-back T2 wrote zero audit_log rows; only T1's audit rows exist.
        const newAudits = await testApp.db
          .select({ user_id: auditLog.user_id, entity: auditLog.entity })
          .from(auditLog)
          .where(and(eq(auditLog.entity, 'catalog'), gt(auditLog.id, maxAuditId)));
        expect(newAudits.length).toBeGreaterThan(0);
        expect(newAudits.every((r) => r.user_id === admin1.id)).toBe(true);
        expect(newAudits.some((r) => r.user_id === admin2.id)).toBe(false);
      } finally {
        releaseT1.resolve();
        testApp.db.transaction = origTransaction;
      }
    },
  );
});
