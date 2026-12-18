import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import { CatalogService } from '../../src/modules/m1-platform/core/catalog.service.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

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
      expect(items.map((i) => i.code)).toEqual([
        'IN_USE',
        'TO_BE_INSTALLED',
        'SUSPENDED_SERVICE',
        'SCRAPPED',
        'RETURNED_BACK',
        'DEMO',
        'PILOT',
        'TEST',
      ]);
      expect(items[0]).toMatchObject({
        code: 'IN_USE',
        label_vi: 'Đang sử dụng',
        label_en: 'In Use',
        sort: 1,
        active: true,
      });
    }

    // Seeded SERVICE_STATUS, BRANCH_TYPE, GENDER, OS, and empty EQUIPMENT_TYPE
    const osRes = await request(server).get('/api/v1/catalog/OS').set('Cookie', adminUser.cookie);
    expect(osRes.status).toBe(200);
    expect((osRes.body as Array<{ code: string }>).map((i) => i.code)).toEqual([
      'WIN_XP',
      'WIN_2000',
      'WIN_NT',
      'WIN_XPE',
      'WIN_7',
      'WIN_10',
    ]);

    const eqLineRes = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_LINE')
      .set('Cookie', adminUser.cookie);
    expect(eqLineRes.status).toBe(200);
    expect(
      (eqLineRes.body as Array<{ code: string; label_vi: string; label_en: string }>).map((i) => ({
        code: i.code,
        label_vi: i.label_vi,
        label_en: i.label_en,
      })),
    ).toEqual([
      { code: 'VTM', label_vi: 'VTM', label_en: 'VTM' },
      { code: 'CDM', label_vi: 'CDM', label_en: 'CDM' },
      { code: 'CRS', label_vi: 'CRS', label_en: 'CRS' },
      { code: 'ATM', label_vi: 'ATM', label_en: 'ATM' },
      { code: 'EKYC', label_vi: 'eKYC', label_en: 'eKYC' },
    ]);

    const eqTypeRes = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_TYPE')
      .set('Cookie', adminUser.cookie);
    expect(eqTypeRes.status).toBe(200);
    const eqTypes = eqTypeRes.body as Array<{ code: string; parent_code: string | null }>;
    expect(eqTypes.map((i) => i.code)).toEqual([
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
    ]);
    const parentByCode = new Map(eqTypes.map((i) => [i.code, i.parent_code]));
    expect(parentByCode.get('S005')).toBe('EKYC');
    expect(parentByCode.get('CDMP5500')).toBe('CDM');
    expect(parentByCode.get('I60XL')).toBe('VTM');
    expect(parentByCode.get('H68VL')).toBe('VTM');
    expect(parentByCode.get('CRS')).toBe('CRS');
    expect(parentByCode.get('CM200')).toBeNull();
    expect(parentByCode.get('i62')).toBeNull();
  });

  it('returns 404 for unknown catalog groups and 403 when non-catalog.manage calls PUT', async () => {
    const server = testApp.app.getHttpServer();

    const getUnknown = await request(server)
      .get('/api/v1/catalog/UNKNOWN_GROUP')
      .set('Cookie', adminUser.cookie);
    expect(getUnknown.status).toBe(404);
    expect(getUnknown.body).toMatchObject({ code: 'NOT_FOUND' });

    const putUnknown = await request(server)
      .put('/api/v1/catalog/UNKNOWN_GROUP')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        items: [{ code: 'X', label_vi: 'X', label_en: 'X', sort: 1, active: true }],
      });
    expect(putUnknown.status).toBe(404);
    expect(putUnknown.body).toMatchObject({ code: 'NOT_FOUND' });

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
    expect(engPut.body).toMatchObject({ code: 'FORBIDDEN' });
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
    expect(osItems.map((i) => i.code)).toEqual([
      'WIN_XP',
      'WIN_2000',
      'WIN_NT',
      'WIN_XPE',
      'WIN_7',
      'WIN_10',
      'WIN_11',
    ]);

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
    expect(dupRes.body).toMatchObject({
      code: 'CONFLICT',
      details: { field: 'code' },
    });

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
    expect(dupInPayload.body).toMatchObject({
      code: 'CONFLICT',
      details: { field: 'code' },
    });

    // Failed writes did not write audit_log
    const auditsAfterConflict = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));
    expect(auditsAfterConflict).toHaveLength(auditsBeforeConflict.length);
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
    expect(res.body).toMatchObject({ code: 'CATALOG_NOT_EXTENSIBLE' });

    const auditsAfter = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'catalog'));
    expect(auditsAfter).toHaveLength(auditsBefore.length);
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
    expect(activeCodes).not.toContain('DEMO');
    expect(activeCodes).toContain('IN_USE');

    // include_inactive=true returns DEMO with active: false
    const withInactive = await request(server)
      .get('/api/v1/catalog/EQUIPMENT_STATUS?include_inactive=true')
      .set('Cookie', adminUser.cookie);
    expect(withInactive.status).toBe(200);
    const demoItem = (withInactive.body as Array<{ code: string; active: boolean }>).find(
      (i) => i.code === 'DEMO',
    );
    expect(demoItem).toMatchObject({ code: 'DEMO', active: false });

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
    expect((unknownErr as ApiError).code).toBe('CATALOG_CODE_UNKNOWN');

    let inactiveErr: unknown;
    try {
      await catalogService.assertCode('EQUIPMENT_STATUS', 'DEMO');
    } catch (err) {
      inactiveErr = err;
    }
    expect(inactiveErr).toBeInstanceOf(ApiError);
    expect((inactiveErr as ApiError).status).toBe(422);
    expect((inactiveErr as ApiError).code).toBe('CATALOG_CODE_INACTIVE');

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
    expect(x1?.parent_code).toBe('VTM');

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
    expect(badParent.body).toMatchObject({
      code: 'CATALOG_PARENT_INVALID',
      details: { field: 'parent_code' },
    });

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
    expect(inactiveParent.body).toMatchObject({
      code: 'CATALOG_PARENT_INVALID',
      details: { field: 'parent_code' },
    });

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
    expect(x1Cleared?.parent_code).toBeNull();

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
    expect(osCustom?.parent_code).toBe('ABC');
  });
});
