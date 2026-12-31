import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import * as excelExport from '../../src/common/excel/excel-export.js';
import { auditLog, userSessions, userStations } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  assignStationsToUser,
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
} from '../helpers/rbac.js';
import {
  errorOf,
  errorWithoutDetails,
  sendJson,
  type ApiSession,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { readWorkbookRows } from '../helpers/web-excel.js';
import { awaitSensitiveRequest, loginFresh } from '../helpers/writer-verification.js';

vi.mock('../../src/common/excel/excel-export.js', async (importOriginal) => {
  const actual = await importOriginal<typeof excelExport>();
  return { ...actual, writeSheet: vi.fn(actual.writeSheet) };
});

const EXPORT_PATH = '/equipment/export';
const SERIAL_HEADER = 'Số seri (S/N)';

function binaryParser(res: request.Response, callback: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('M3 Export recheck before returning the file (#376, e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    customerId = (await insertTestCustomer(testApp.db, { name: 'Export Recheck Bank' })).id;
  }, 30_000);

  afterEach(() => {
    vi.mocked(excelExport.writeSheet).mockReset();
  });

  afterAll(async () => {
    await testApp.close();
  });

  /** Hai trạm riêng cho mỗi ca: hai máy ở trạm thứ nhất, một máy ở trạm thứ hai. */
  async function createStations(tag: string) {
    const first = (await insertTestStation(testApp.db, { name: `HN ${tag}` })).id;
    const second = (await insertTestStation(testApp.db, { name: `HCM ${tag}` })).id;
    await insertMachine(first, `${tag}-HN-1`, 'HD-FIRST');
    await insertMachine(first, `${tag}-HN-2`, 'HD-FIRST');
    await insertMachine(second, `${tag}-HCM-1`, 'HD-SECOND');
    return { first, second };
  }

  async function insertMachine(stationId: number, serialNo: string, contractNo: string) {
    await testApp.db.insert(equipment).values({
      serial_no: serialNo,
      equipment_type: 'I60XL',
      customer_id: customerId,
      station_id: stationId,
      contract_no: contractNo,
      list_price: 910000,
    });
  }

  /** Chạy `change` sau khi máy chủ đã đọc danh sách máy, ngay trước khi dựng tệp kế tiếp. */
  async function changeDuringBuild(change: () => Promise<void>): Promise<() => number> {
    const actual = await vi.importActual<typeof excelExport>(
      '../../src/common/excel/excel-export.js',
    );
    let changeCount = 0;
    vi.mocked(excelExport.writeSheet).mockImplementationOnce(async (columns, rows) => {
      await change();
      changeCount += 1;
      return actual.writeSheet(columns, rows);
    });
    return () => changeCount;
  }

  async function exportSerials(session: ApiSession, query = ''): Promise<unknown[]> {
    const res = await awaitSensitiveRequest(
      'GET export',
      request(testApp.app.getHttpServer())
        .get(`/api/v1${EXPORT_PATH}${query}`)
        .set('Cookie', session.cookie)
        .buffer(true)
        .parse(binaryParser),
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const [headers, ...rows] = await readWorkbookRows(res.body as Buffer);
    const column = (headers ?? []).indexOf(SERIAL_HEADER);
    expectSafe(column >= 0, 'the exported file must have the serial number column');
    return rows.map((row) => row[column]);
  }

  const exportLogRows = () =>
    testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'equipment_export'))
      .orderBy(asc(auditLog.id));

  it.each([
    ['COORD', 'without prices'],
    ['ADMIN', 'with prices'],
  ])(
    'T376-67: a %s export %s whose session is revoked while the file is built returns 401 and no file',
    async (roleCode) => {
      const server = testApp.app.getHttpServer();
      const { first } = await createStations(`T67-${roleCode}`);
      const user = await createAndLoginUser(testApp.db, server, {
        username: `m3.recheck.${roleCode.toLowerCase()}`,
        roleCodes: [roleCode],
        stationIds: [first],
      });
      const session = await loginFresh(testApp.db, server, user.username, user.password);
      const isRevoked = async () => {
        const [row] = await testApp.db
          .select({ revoked_at: userSessions.revoked_at })
          .from(userSessions)
          .where(eq(userSessions.id, session.sessionId));
        expectSafe(row !== undefined, 'the exporting session must be stored');
        return row!.revoked_at !== null;
      };

      // Phiên này xuất được khi chưa bị thu hồi.
      expectSafeEqual(
        await exportSerials(session),
        [`T67-${roleCode}-HN-1`, `T67-${roleCode}-HN-2`],
        'the session must export both machines before it is revoked',
      );
      expect(await isRevoked()).toBe(false);
      const logBefore = await exportLogRows();

      // Đăng xuất đúng phiên đang xuất, trong lúc dựng tệp.
      const changeCount = await changeDuringBuild(async () => {
        const logout = await sendJson(server, session, 'post', '/auth/logout');
        expectSafe(logout.status < 300, 'the logout during the export must succeed');
      });
      const refused = await awaitSensitiveRequest(
        'GET export',
        request(server).get(`/api/v1${EXPORT_PATH}`).set('Cookie', session.cookie),
      );
      expect(changeCount()).toBe(1);
      expect(await isRevoked()).toBe(true);
      expect(refused.headers['content-type']).toContain('application/json');
      expect(refused.headers['content-disposition']).toBeUndefined();
      expectSafeEqual(
        errorOf({ status: refused.status, body: refused.body as unknown }),
        errorWithoutDetails(401, 'UNAUTHENTICATED'),
        'an export whose session was revoked must return 401 UNAUTHENTICATED',
      );
      expectSafeEqual(
        await exportLogRows(),
        logBefore,
        'an export whose session was revoked must not be logged as exported',
      );

      // Phiên khác của cùng người vẫn xuất được: lỗi trên chỉ do phiên bị thu hồi.
      expect((await exportSerials(user)).length).toBe(2);
    },
  );

  it('T376-68: a station and a machine added while the file is built do not enter the file', async () => {
    const { first, second } = await createStations('T68-ADD');
    const user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'm3.recheck.add',
      roleCodes: ['COORD'],
      stationIds: [first],
    });
    const changeCount = await changeDuringBuild(async () => {
      await assignStationsToUser(testApp.db, user.id, [second]);
      await insertMachine(first, 'T68-ADD-HN-3', 'HD-FIRST');
    });

    expectSafeEqual(
      await exportSerials(user),
      ['T68-ADD-HN-1', 'T68-ADD-HN-2'],
      'the file must hold exactly the machines read when the export started',
    );
    expect(changeCount()).toBe(1);

    // Đối chứng: thay đổi trên có thật, lần xuất sau thấy đủ.
    expectSafeEqual(
      [...(await exportSerials(user))].sort(),
      ['T68-ADD-HCM-1', 'T68-ADD-HN-1', 'T68-ADD-HN-2', 'T68-ADD-HN-3'],
      'the next export must see the added station and machine',
    );
  });

  it('T376-68: a station removed while a filtered file is built keeps every machine read at the start', async () => {
    const { first, second } = await createStations('T68-REMOVE');
    const user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'm3.recheck.remove',
      roleCodes: ['COORD'],
      stationIds: [first, second],
    });
    expect((await exportSerials(user)).length).toBe(3);
    const changeCount = await changeDuringBuild(async () => {
      await testApp.db.delete(userStations).where(eq(userStations.station_id, second));
    });

    expectSafeEqual(
      await exportSerials(user, '?contract_no=HD-FIRST'),
      ['T68-REMOVE-HN-1', 'T68-REMOVE-HN-2'],
      'the file must hold exactly the machines read when the export started',
    );
    expect(changeCount()).toBe(1);

    // Đối chứng: trạm đã bị gỡ thật, lần xuất không lọc chỉ còn hai máy.
    expectSafeEqual(
      await exportSerials(user),
      ['T68-REMOVE-HN-1', 'T68-REMOVE-HN-2'],
      'the next export must no longer see the removed station',
    );
  });
});
