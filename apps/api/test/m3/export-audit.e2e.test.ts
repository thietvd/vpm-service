import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq } from 'drizzle-orm';
import { readSheet } from 'read-excel-file/node';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as excelExport from '../../src/common/excel/excel-export.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import {
  auditLog,
  rolePermissions,
  roles,
  stations,
  users,
  userStations,
} from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { EXCEL_EXPORT_MAX_CONCURRENT } from '../../src/modules/m3-equipment/equipment-export.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { assignStationsToUser, createAndLoginUser, insertTestStation } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  awaitSensitiveRequest,
  capturePerTxSql,
  expectWriterVerificationSql,
} from '../helpers/writer-verification.js';

vi.mock('../../src/common/excel/excel-export.js', async (importOriginal) => {
  const actual = await importOriginal<typeof excelExport>();
  return { ...actual, writeSheet: vi.fn(actual.writeSheet) };
});

const EXPORT_URL = '/api/v1/equipment/export';
const PRICES = [511111, 522222, 533333, 544444] as const;

/** So trong bộ nhớ, không để JSON.parse hay Vitest in nội dung nhật ký. */
function sameJson(value: string | null, expected: unknown): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(value ?? 'null'), expected);
  } catch {
    return false;
  }
}

function binaryParser(res: request.Response, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

/** Phản hồi lỗi JSON có mã và thông điệp cố định, không phải tệp, không kèm chi tiết nào khác. */
function expectScopeChanged(res: request.Response): void {
  expect(res.status).toBe(409);
  expect(res.headers['content-type']).toContain('application/json');
  const body = res.body as { code?: unknown; message?: unknown; details?: unknown };
  expectSafe(body.code === 'EXPORT_SCOPE_CHANGED', 'mã lỗi phải là EXPORT_SCOPE_CHANGED');
  expectSafe(
    body.message === 'Station scope changed while the export was being generated',
    'thông điệp phải là câu cố định, không kèm mã máy hay trạm',
  );
  expectSafe(body.details === undefined, 'lỗi không được kèm chi tiết');
}

describe('Nhật ký khi xuất tệp thiết bị có giá (#171)', { timeout: 30_000 }, () => {
  let activeApp: TestApp | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (activeApp) {
      await activeApp.close();
      activeApp = null;
    }
  });

  async function setup() {
    const testApp = await createTestApp();
    activeApp = testApp;
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    const [cust] = await testApp.db
      .insert(customers)
      .values({ name: 'KH Xuat', register_address: '1 Duong X' })
      .returning();
    const base = { equipment_type: 'I60XL', customer_id: cust!.id, station_id: hn.id };
    const [list_price, sales_price, settlement_price, cost_price] = PRICES;
    await testApp.db.insert(equipment).values([
      {
        ...base,
        serial_no: 'X-001',
        contract_no: 'HD-A',
        list_price,
        sales_price,
        settlement_price,
        cost_price,
      },
      { ...base, serial_no: 'X-002', contract_no: 'HD-B' },
    ]);
    const admin = await createAndLoginUser(testApp.db, server, {
      username: 'xuat.admin',
      full_name: 'Admin Xuat',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const coord = await createAndLoginUser(testApp.db, server, {
      username: 'xuat.coord',
      full_name: 'Coord Xuat',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });
    const appAdmin = await createAndLoginUser(testApp.db, server, {
      username: 'xuat.app',
      full_name: 'Admin App Xuat',
      all_stations: true,
      roleCodes: ['ADMIN'],
      clientType: 'APP',
    });
    const get = (url: string, user: { cookie: string }) =>
      awaitSensitiveRequest('GET', request(server).get(url).set('Cookie', user.cookie));
    const exportRows = () =>
      testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity, 'equipment_export'))
        .orderBy(asc(auditLog.id));
    const scopedPriceViewer = async () => {
      const role = await testApp.db
        .insert(roles)
        .values({ code: 'XUAT_GIA', name_vi: 'Xem giá theo trạm', name_en: 'Scoped price viewer' })
        .returning();
      await testApp.db.insert(rolePermissions).values(
        ['audit.view', 'equipment.view', 'equipment.view_sensitive'].map((permission) => ({
          role_id: role[0]!.id,
          permission,
        })),
      );
      const user = await createAndLoginUser(testApp.db, server, {
        username: 'xuat.gia',
        full_name: 'Xem Gia Mot Tram',
        roleCodes: ['XUAT_GIA'],
        stationIds: [hn.id],
      });
      return { ...user, roleId: role[0]!.id };
    };
    /** Trạm thứ hai có một máy. Gọi trước khi xuất. */
    const addStation = async (parent_id: number | null = null) => {
      const station = await insertTestStation(testApp.db, { name: 'HCM', type: 'OPT', parent_id });
      await testApp.db
        .insert(equipment)
        .values({ ...base, station_id: station.id, serial_no: 'X-003', contract_no: 'HD-C' });
      return station.id;
    };
    const removeStation = (userId: number, stationId: number) =>
      testApp.db
        .delete(userStations)
        .where(and(eq(userStations.user_id, userId), eq(userStations.station_id, stationId)));
    return {
      testApp,
      server,
      hnId: hn.id,
      addStation,
      removeStation,
      scopedPriceViewer,
      customerId: cust!.id,
      admin,
      coord,
      appAdmin,
      get,
      exportRows,
    };
  }

  it('171-1: ghi đúng một dòng mỗi lần xuất, gồm người, nguồn, số dòng và bộ lọc, không có giá', async () => {
    const { customerId, admin, get, exportRows } = await setup();

    const res = await get(`${EXPORT_URL}?customer_id=${customerId}&contract_no=HD-A`, admin);
    expect(res.status).toBe(200);

    const rows = await exportRows();
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    expect(row.entity_id).toBe(String(admin.id));
    expect(row.user_id).toBe(admin.id);
    expect(row.source).toBe('WEB');
    expect(row.field).toBe('PRICE_EXPORTED');
    expectSafe(row.old_value === null, 'giá trị cũ phải trống');
    const newValue = row.new_value ?? '';
    const matches = sameJson(row.new_value, {
      rows: 1,
      filters: { customer_id: customerId, contract_no: 'HD-A' },
    });
    expectSafe(matches, 'nhật ký phải có đúng số dòng và bộ lọc');
    const leaksPrice = PRICES.some((price) => newValue.includes(String(price)));
    expectSafe(!leaksPrice, 'nhật ký có chứa giá');
  });

  it('171-2: tệp có cột giá mà 0 dòng vẫn ghi, không lọc thì filters rỗng', async () => {
    const { admin, get, exportRows } = await setup();

    expect((await get(`${EXPORT_URL}?serial_no=KHONG-CO`, admin)).status).toBe(200);
    expect((await get(EXPORT_URL, admin)).status).toBe(200);

    const rows = await exportRows();
    expect(rows.length).toBe(2);
    expectSafe(
      sameJson(rows[0]!.new_value, { rows: 0, filters: { serial_no: 'KHONG-CO' } }),
      'lần xuất 0 dòng phải ghi rows = 0',
    );
    expectSafe(
      sameJson(rows[1]!.new_value, { rows: 2, filters: {} }),
      'không lọc thì filters phải rỗng',
    );
  });

  it('171-3: tệp không có cột giá thì không ghi (COORD, ADMIN phiên APP, tải mẫu)', async () => {
    const { admin, coord, appAdmin, get, exportRows } = await setup();

    expect((await get(EXPORT_URL, coord)).status).toBe(200);
    expect((await get(EXPORT_URL, appAdmin)).status).toBe(200);
    expect((await get('/api/v1/equipment/import/template?kind=equipment', admin)).status).toBe(200);

    expect((await exportRows()).length).toBe(0);
  });

  it('171-4: tệp dựng lỗi ở bước cuối thì không ghi nhật ký', async () => {
    const { admin, get, exportRows } = await setup();
    vi.mocked(excelExport.writeSheet).mockRejectedValueOnce(new Error('loi dung tep'));

    expect((await get(EXPORT_URL, admin)).status).toBe(500);
    expect((await exportRows()).length).toBe(0);
  });

  it('171-5: ghi nhật ký lỗi trước khi commit thì hoàn tác và không trả tệp, lần sau vẫn xuất được', async () => {
    const { testApp, admin, get, exportRows } = await setup();
    const audit = testApp.app.get(AuditService);
    const write = audit.write.bind(audit);
    const spy = vi.spyOn(audit, 'write').mockImplementationOnce(async (...args) => {
      await write(...args);
      throw new Error('loi ghi nhat ky');
    });

    const failed = await get(EXPORT_URL, admin);
    expect(spy.mock.calls.length).toBe(1);
    expect(failed.status).toBe(500);
    expect(failed.headers['content-type']).toContain('application/json');
    expect((await exportRows()).length).toBe(0);

    expect((await get(EXPORT_URL, admin)).status).toBe(200);
    expect((await exportRows()).length).toBe(1);
  });

  it('171-7: bị thu quyền xem giá trong lúc dựng tệp thì không trả tệp, không ghi', async () => {
    const { testApp, scopedPriceViewer, get, exportRows } = await setup();
    const viewer = await scopedPriceViewer();
    const { writeSheet } = await vi.importActual<typeof excelExport>(
      '../../src/common/excel/excel-export.js',
    );
    vi.mocked(excelExport.writeSheet).mockImplementationOnce(async (columns, rows) => {
      await testApp.db
        .delete(rolePermissions)
        .where(
          and(
            eq(rolePermissions.role_id, viewer.roleId),
            eq(rolePermissions.permission, 'equipment.view_sensitive'),
          ),
        );
      return writeSheet(columns, rows);
    });

    expect((await get(EXPORT_URL, viewer)).status).toBe(403);
    expect((await exportRows()).length).toBe(0);
  });

  it('171-6: GET /audit che số dòng và bộ lọc với người không được xem giá hoặc chỉ phụ trách một trạm, vẫn thấy có lần xuất', async () => {
    const { admin, coord, appAdmin, scopedPriceViewer, get } = await setup();
    const viewer = await scopedPriceViewer();
    expect((await get(`${EXPORT_URL}?contract_no=HD-A`, admin)).status).toBe(200);

    const read = async (user: { cookie: string }, query = 'entity=equipment_export') => {
      const res = await get(`/api/v1/audit?${query}`, user);
      expect(res.status).toBe(200);
      const body = res.body as {
        total: number;
        items: {
          entity: string;
          user_id: number;
          field: string;
          old_value: null;
          new_value: string;
        }[];
      };
      const exported = body.items.filter((row) => row.entity === 'equipment_export');
      expect(exported.length).toBe(1);
      const item = exported[0]!;
      expect(item.user_id).toBe(admin.id);
      expect(item.field).toBe('PRICE_EXPORTED');
      expectSafe(item.old_value === null, 'giá trị cũ phải trống');
      return item.new_value;
    };

    expectSafe((await read(coord)) === '***', 'COORD phải thấy giá trị đã che');
    expectSafe((await read(appAdmin)) === '***', 'phiên APP phải thấy giá trị đã che');
    for (const query of ['entity=equipment_export', 'page=1&page_size=200']) {
      const seen = await read(viewer, query);
      expectSafe(seen === '***', 'người xem giá của một trạm phải thấy giá trị đã che');
    }
    const adminSees = sameJson(await read(admin), { rows: 1, filters: { contract_no: 'HD-A' } });
    expectSafe(adminSees, 'ADMIN phiên WEB phải thấy đủ số dòng và bộ lọc');
  });

  /** Đổi dữ liệu sau khi đã đọc máy, trong lúc dựng tệp của lần xuất kế tiếp. */
  async function changeDuringBuild(change: () => Promise<unknown>): Promise<void> {
    const { writeSheet } = await vi.importActual<typeof excelExport>(
      '../../src/common/excel/excel-export.js',
    );
    vi.mocked(excelExport.writeSheet).mockImplementationOnce(async (columns, rows) => {
      await change();
      return writeSheet(columns, rows);
    });
  }

  describe('Kiểm lại phiên, quyền và phạm vi trạm trước khi trả tệp (#183)', () => {
    it('183-1: COORD bị gỡ một trong hai trạm trong lúc dựng tệp không giá thì 409, không trả tệp', async () => {
      const { testApp, coord, get, exportRows, addStation, removeStation } = await setup();
      const hcmId = await addStation();
      await assignStationsToUser(testApp.db, coord.id, [hcmId]);
      await changeDuringBuild(() => removeStation(coord.id, hcmId));

      expectScopeChanged(await get(EXPORT_URL, coord));
      expect((await exportRows()).length).toBe(0);
    });

    it('183-2: người xem giá theo trạm bị gỡ trạm trong lúc dựng tệp thì 409, không ghi nhật ký', async () => {
      const { scopedPriceViewer, get, exportRows, hnId, removeStation } = await setup();
      const viewer = await scopedPriceViewer();
      await changeDuringBuild(() => removeStation(viewer.id, hnId));

      expectScopeChanged(await get(EXPORT_URL, viewer));
      expect((await exportRows()).length).toBe(0);
    });

    it('183-3: người all_stations bị hạ xuống một trạm khác trong lúc dựng tệp thì 409', async () => {
      const { testApp, server, get } = await setup();
      const other = await insertTestStation(testApp.db, { name: 'DN', type: 'OPT' });
      const user = await createAndLoginUser(testApp.db, server, {
        username: 'xuat.moitram',
        full_name: 'Coord Moi Tram',
        all_stations: true,
        roleCodes: ['COORD'],
      });
      await changeDuringBuild(async () => {
        await testApp.db.update(users).set({ all_stations: false }).where(eq(users.id, user.id));
        await assignStationsToUser(testApp.db, user.id, [other.id]);
      });

      expectScopeChanged(await get(EXPORT_URL, user));
    });

    it('183-4a: được thêm trạm trong lúc dựng tệp thì vẫn trả tệp', async () => {
      const { testApp, coord, get, addStation } = await setup();
      const hcmId = await addStation();
      await changeDuringBuild(() => assignStationsToUser(testApp.db, coord.id, [hcmId]));

      expect((await get(EXPORT_URL, coord)).status).toBe(200);
    });

    it('183-4b: bị gỡ trạm mà tệp đã lọc không có máy nào của trạm đó thì vẫn trả tệp', async () => {
      const { testApp, coord, get, addStation, removeStation } = await setup();
      const hcmId = await addStation();
      await assignStationsToUser(testApp.db, coord.id, [hcmId]);
      await changeDuringBuild(() => removeStation(coord.id, hcmId));

      expect((await get(`${EXPORT_URL}?contract_no=HD-A`, coord)).status).toBe(200);
    });

    it.each([
      ['có dòng', ''],
      ['0 dòng', '?serial_no=KHONG-CO'],
    ])(
      '183-5a: COORD bị khóa tài khoản trong lúc dựng tệp %s thì 401',
      async (_label, queryString) => {
        const { testApp, coord, get } = await setup();
        await changeDuringBuild(() =>
          testApp.db.update(users).set({ locked: true }).where(eq(users.id, coord.id)),
        );

        const res = await get(`${EXPORT_URL}${queryString}`, coord);
        expect(res.status).toBe(401);
        expect(res.headers['content-type']).toContain('application/json');
        expectSafe(
          (res.body as { code?: unknown }).code === 'UNAUTHENTICATED',
          'mã lỗi phải là UNAUTHENTICATED',
        );
      },
    );

    it.each([
      ['có dòng', ''],
      ['0 dòng', '?serial_no=KHONG-CO'],
    ])(
      '183-5b: COORD mất quyền equipment.view trong lúc dựng tệp %s thì 403',
      async (_label, queryString) => {
        const { testApp, coord, get } = await setup();
        const [role] = await testApp.db.select().from(roles).where(eq(roles.code, 'COORD'));
        await changeDuringBuild(() =>
          testApp.db
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, role!.id),
                eq(rolePermissions.permission, 'equipment.view'),
              ),
            ),
        );

        const res = await get(`${EXPORT_URL}${queryString}`, coord);
        expect(res.status).toBe(403);
        expect(res.headers['content-type']).toContain('application/json');
        expectSafe(
          (res.body as { code?: unknown }).code === 'FORBIDDEN',
          'mã lỗi phải là FORBIDDEN',
        );
      },
    );

    it('183-6: sau 409, xuất lại thì tệp chỉ còn máy của trạm còn trong phạm vi', async () => {
      const { testApp, server, coord, get, addStation, removeStation } = await setup();
      const hcmId = await addStation();
      await assignStationsToUser(testApp.db, coord.id, [hcmId]);
      await changeDuringBuild(() => removeStation(coord.id, hcmId));
      expectScopeChanged(await get(EXPORT_URL, coord));

      const retry = await awaitSensitiveRequest(
        'GET',
        request(server)
          .get(EXPORT_URL)
          .set('Cookie', coord.cookie)
          .buffer(true)
          .parse(binaryParser),
      );
      expect(retry.status).toBe(200);
      const sheet = await readSheet(retry.body as Buffer, { trim: false });
      const serials = sheet.slice(1).map((row) => String(row[0]));
      expectExactIdSet(serials, ['X-001', 'X-002'], 'máy trong tệp xuất lại');
    });

    it('183-7: trạm con bị chuyển ra ngoài cây của người dùng trong lúc dựng tệp thì 409', async () => {
      const { testApp, coord, get, hnId, addStation } = await setup();
      const childId = await addStation(hnId);
      await changeDuringBuild(() =>
        testApp.db.update(stations).set({ parent_id: null }).where(eq(stations.id, childId)),
      );

      expectScopeChanged(await get(EXPORT_URL, coord));
    });

    it('183-8: mất cả quyền xem giá lẫn trạm trong lúc dựng tệp thì 403, không ghi nhật ký', async () => {
      const { testApp, scopedPriceViewer, get, exportRows, hnId, removeStation } = await setup();
      const viewer = await scopedPriceViewer();
      await changeDuringBuild(async () => {
        await removeStation(viewer.id, hnId);
        await testApp.db
          .delete(rolePermissions)
          .where(
            and(
              eq(rolePermissions.role_id, viewer.roleId),
              eq(rolePermissions.permission, 'equipment.view_sensitive'),
            ),
          );
      });

      const res = await get(EXPORT_URL, viewer);
      expect(res.status).toBe(403);
      expectSafe((res.body as { code?: unknown }).code === 'FORBIDDEN', 'mã lỗi phải là FORBIDDEN');
      expect((await exportRows()).length).toBe(0);
    });

    it('183-9: phiên APP bị gỡ trạm trong lúc dựng tệp thì 409, không ghi nhật ký', async () => {
      const { testApp, server, get, exportRows, hnId, removeStation } = await setup();
      const user = await createAndLoginUser(testApp.db, server, {
        username: 'xuat.app.tram',
        full_name: 'Coord App Mot Tram',
        roleCodes: ['COORD'],
        stationIds: [hnId],
        clientType: 'APP',
      });
      await changeDuringBuild(() => removeStation(user.id, hnId));

      expectScopeChanged(await get(EXPORT_URL, user));
      expect((await exportRows()).length).toBe(0);
    });

    it('183-10: kiểm lại và ghi nhật ký nằm trong cùng một giao dịch, khóa đúng thứ tự', async () => {
      const { testApp, admin, coord, get } = await setup();
      const isAudit = (sql: string) => /insert\s+into\s+"audit_log"/i.test(sql);
      const verifying = async (user: { cookie: string }) => {
        const traces = await capturePerTxSql(testApp.db, async () => {
          expect((await get(EXPORT_URL, user)).status).toBe(200);
        });
        const audits = traces.flatMap(({ queries }) => queries.filter(isAudit)).length;
        const verified = traces.filter(({ queries }) =>
          queries.some((sql) => /from\s+"user_session"[\s\S]*for\s+update/i.test(sql)),
        );
        expect(verified.length).toBe(1);
        return { trace: verified[0]!, audits };
      };

      const priced = await verifying(admin);
      expect(priced.audits).toBe(1);
      expectWriterVerificationSql(priced.trace, { beforeSql: /insert\s+into\s+"audit_log"/i });

      const unpriced = await verifying(coord);
      expect(unpriced.audits).toBe(0);
      expectWriterVerificationSql(unpriced.trace);
    });

    it('183-11: bị 409 nhiều lần bằng số lượt xuất đồng thời thì lần sau vẫn xuất được', async () => {
      const { testApp, coord, get, addStation, removeStation } = await setup();
      const hcmId = await addStation();
      for (let attempt = 0; attempt < EXCEL_EXPORT_MAX_CONCURRENT; attempt += 1) {
        await assignStationsToUser(testApp.db, coord.id, [hcmId]);
        await changeDuringBuild(() => removeStation(coord.id, hcmId));
        expectScopeChanged(await get(EXPORT_URL, coord));
      }

      expect((await get(EXPORT_URL, coord)).status).toBe(200);
    });
  });
});
