import { isDeepStrictEqual } from 'node:util';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createAndLoginUser, insertTestStation } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const EXPORT_URL = '/api/v1/equipment/export';
const PRICES = [511111, 522222, 533333, 544444] as const;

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
      request(server).get(url).set('Cookie', user.cookie);
    const exportRows = () =>
      testApp.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entity, 'equipment_export'))
        .orderBy(asc(auditLog.id));
    return { testApp, customerId: cust!.id, admin, coord, appAdmin, get, exportRows };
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
    expect(row.old_value).toBeNull();
    const newValue = row.new_value ?? 'null';
    const matches = isDeepStrictEqual(JSON.parse(newValue), {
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

    const values = (await exportRows()).map(
      (row) => JSON.parse(row.new_value ?? 'null') as unknown,
    );
    expect(values).toEqual([
      { rows: 0, filters: { serial_no: 'KHONG-CO' } },
      { rows: 2, filters: {} },
    ]);
  });

  it('171-3: tệp không có cột giá thì không ghi (COORD, ADMIN phiên APP, tải mẫu)', async () => {
    const { admin, coord, appAdmin, get, exportRows } = await setup();

    expect((await get(EXPORT_URL, coord)).status).toBe(200);
    expect((await get(EXPORT_URL, appAdmin)).status).toBe(200);
    expect((await get('/api/v1/equipment/import/template?kind=equipment', admin)).status).toBe(200);

    expect((await exportRows()).length).toBe(0);
  });

  it('171-4: lỗi khi dựng tệp thì không ghi nhật ký', async () => {
    const { testApp, admin, get, exportRows } = await setup();
    const service = testApp.app.get(EquipmentService);
    const original = service.listForExport.bind(service);
    vi.spyOn(service, 'listForExport').mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      const broken = new Proxy(result.rows[0]!, {
        get() {
          throw new Error('loi dung tep');
        },
      });
      return { ...result, rows: [broken] };
    });

    expect((await get(EXPORT_URL, admin)).status).toBe(500);
    expect((await exportRows()).length).toBe(0);
  });

  it('171-5: không ghi được nhật ký thì không trả tệp, lần sau vẫn xuất được', async () => {
    const { testApp, admin, get, exportRows } = await setup();
    vi.spyOn(testApp.app.get(AuditService), 'write').mockRejectedValueOnce(
      new Error('loi ghi nhat ky'),
    );

    const failed = await get(EXPORT_URL, admin);
    expect(failed.status).toBe(500);
    expect(failed.headers['content-type']).toContain('application/json');
    expect((await exportRows()).length).toBe(0);

    expect((await get(EXPORT_URL, admin)).status).toBe(200);
    expect((await exportRows()).length).toBe(1);
  });

  it('171-6: GET /audit che số dòng và bộ lọc với người không được xem giá, vẫn thấy có lần xuất', async () => {
    const { admin, coord, appAdmin, get } = await setup();
    expect((await get(`${EXPORT_URL}?contract_no=HD-A`, admin)).status).toBe(200);

    const read = async (user: { cookie: string }) => {
      const res = await get('/api/v1/audit?entity=equipment_export', user);
      expect(res.status).toBe(200);
      const body = res.body as {
        total: number;
        items: { user_id: number; field: string; old_value: null; new_value: string }[];
      };
      expect(body.total).toBe(1);
      const item = body.items[0]!;
      expect(item.user_id).toBe(admin.id);
      expect(item.field).toBe('PRICE_EXPORTED');
      expect(item.old_value).toBeNull();
      return item.new_value;
    };

    expectSafe((await read(coord)) === '***', 'COORD phải thấy giá trị đã che');
    expectSafe((await read(appAdmin)) === '***', 'phiên APP phải thấy giá trị đã che');
    const adminSees = isDeepStrictEqual(JSON.parse(await read(admin)), {
      rows: 1,
      filters: { contract_no: 'HD-A' },
    });
    expectSafe(adminSees, 'ADMIN phiên WEB phải thấy đủ số dòng và bộ lọc');
  });
});
