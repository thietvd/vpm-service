import type { Page as PwPage } from '@playwright/test';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createCustomer } from './customers.fixture';
import { captureDownload } from './download.fixture';
import {
  afterEquipmentList,
  createEquipmentViaApi,
  openEquipmentPage,
  setLocale,
} from './equipment.fixture';
import {
  getEquipmentViaApi,
  putBodyOfEquipment,
  putEquipmentViaApi,
} from './equipment-detail.fixture';
import { type ExcelCell, expect, test } from './fixture';
import { createAndLoginRoleUser, createFourLevelStationTree } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectState,
  expectText,
  inViewportSafely,
  maybeCaptureScreenshot,
  pickOption,
  readErrorCode,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

const EXPORT_PATH = '/equipment/export';
const EXPORT_FILE_NAME = 'vpm-equipment-export.xlsx';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SERIAL_HEADER = 'Số seri (S/N)';
const BIOS_HEADER = 'Mật khẩu BIOS';
/** Tiêu đề cột giá và giá tự dựng, mỗi cột một số khác nhau để bắt việc đổi chỗ cột. */
const PRICES = {
  list_price: { header: 'Giá niêm yết', amount: 71_234_567.25 },
  sales_price: { header: 'Giá bán', amount: 62_345_678.5 },
  settlement_price: { header: 'Giá quyết toán', amount: 53_456_789.75 },
  cost_price: { header: 'Giá vốn', amount: 44_567_890 },
} as const;
const PRICE_COLUMNS = Object.values(PRICES);

const button = (page: PwPage, name: string) => page.getByRole('button', { name, exact: true });
const exportOnPage = (page: PwPage) =>
  captureDownload(page, EXPORT_PATH, () => clickSafely(button(page, 'Xuất Excel'), 'Xuất Excel'));

/** Giá trị của một cột, không gồm tiêu đề. */
function columnOf(rows: ExcelCell[][], header: string): ExcelCell[] {
  const at = rows[0]?.indexOf(header) ?? -1;
  expectSafe(at >= 0, 'Tệp thiếu cột cần kiểm');
  return rows.slice(1).map((cells) => cells[at] ?? null);
}

const sameCell = (actual: ExcelCell | undefined, wanted: ExcelCell): boolean =>
  actual instanceof Date && wanted instanceof Date
    ? actual.getTime() === wanted.getTime()
    : actual === wanted;

const sameRows = (actual: ExcelCell[][], wanted: ExcelCell[][]): boolean =>
  actual.length === wanted.length &&
  wanted.every(
    (cells, row) =>
      actual[row]?.length === cells.length &&
      cells.every((cell, column) => sameCell(actual[row]?.[column], cell)),
  );

test.describe('Real API E2E — xuất Excel từ EQ-01', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('14-E6: dựng rồi đọc sổ Excel giữ nguyên kiểu từng ô, hai lượt liền đúng thứ tự', async ({
    makeWorkbook,
    readWorkbook,
  }) => {
    const first: ExcelCell[][] = [
      ['Mã', 'Số', 'Cờ', 'Ngày', 'Trống', 'Cuối'],
      ['00123', 12.5, true, new Date(Date.UTC(2026, 11, 25)), null, 'cuối'],
    ];
    const second: ExcelCell[][] = [['00456', 7, false, null, 'cuối']];

    const files = await Promise.all([makeWorkbook(first), makeWorkbook(second)]);
    expectSafe(
      files.every((file) => Buffer.isBuffer(file)),
      'Tệp dựng xong phải là Buffer',
    );
    const [firstRows, secondRows] = await Promise.all([
      readWorkbook(files[0]),
      readWorkbook(files[1]),
    ]);

    expectSafe(typeof firstRows[1]?.[0] === 'string', 'Mã có số 0 ở đầu phải còn là chuỗi');
    expectSafe(firstRows[1]?.[3] instanceof Date, 'Ngày phải còn là ngày');
    expectSafe(sameRows(firstRows, first), 'Lượt một phải giữ nguyên mọi ô');
    expectSafe(sameRows(secondRows, second), 'Lượt hai phải giữ nguyên mọi ô');
  });

  test('14-E7 [Hồi quy]: COORD xuất đúng các máy đang lọc trong phạm vi, không có giá và BIOS', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    makeWorkbook,
    readWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const seed = async (
      prefix: string,
      stationId: number,
      count: number,
      status: string,
    ): Promise<string[]> => {
      const serials: string[] = [];
      for (let index = 0; index < count; index += 1) {
        const created = await createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `${prefix}${String(index).padStart(3, '0')}-${suffix}`,
          customer_id: customer.id,
          station_id: stationId,
          equipment_status: status,
          list_price: PRICES.list_price.amount,
        });
        serials.push(created.serial_no);
      }
      return serials;
    };
    // Trong phạm vi: 51 máy đang sử dụng ở ba tầng trạm và 2 máy DEMO. Hai máy ngoài phạm vi cũng
    // đang sử dụng, nên bộ lọc không che được lỗi phạm vi.
    const wanted = [
      ...(await seed('P', tree.level1.id, 1, 'IN_USE')),
      ...(await seed('C', tree.level2.id, 49, 'IN_USE')),
      ...(await seed('G', tree.level3.id, 1, 'IN_USE')),
    ];
    await seed('D', tree.level2.id, 2, 'DEMO');
    await seed('B', tree.otherRoot.id, 2, 'IN_USE');

    const login = (role: 'COORD' | 'TEAM_LEAD' | 'ENG') =>
      createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
        username: `${role.toLowerCase()}.${suffix}`,
        full_name: `Người dùng ${suffix}`,
        role_codes: [role],
        station_ids: [tree.level1.id],
        all_stations: false,
      });

    const coord = await login('COORD');
    try {
      const page = await coord.session.context.newPage();
      await withLiveServers(() => openEquipmentPage(page));
      await expectText(page.getByTestId('equipment-total'), 'Tổng 53 thiết bị', 'Tổng số thiết bị');
      const filter = { equipment_status: 'IN_USE' };
      await afterEquipmentList(page, filter, 1, () =>
        pickOption(page, page, 'Trạng thái thiết bị', 'Đang sử dụng'),
      );
      await expectText(page.getByTestId('equipment-total'), 'Tổng 51 thiết bị', 'Tổng sau khi lọc');
      await afterEquipmentList(page, filter, 2, () =>
        clickSafely(button(page, 'Trang 2'), 'Trang 2'),
      );
      await expectCount(page.locator('[data-testid^="equipment-row-"]'), 1, 'Số dòng của trang 2');

      const { fileName, file } = await exportOnPage(page);
      expectSafe(fileName === EXPORT_FILE_NAME, 'Tệp xuất phải có đúng tên');
      const rows = await readWorkbook(file);
      expectExactIdSet(columnOf(rows, SERIAL_HEADER).map(String), wanted, 'S/N trong tệp xuất');
      const headers = rows[0] ?? [];
      expectSafe(
        PRICE_COLUMNS.every(({ header }) => !headers.includes(header)),
        'COORD không được có cột giá',
      );
      expectSafe(!headers.includes(BIOS_HEADER), 'Tệp xuất không được có cột BIOS');
      await expectState(page.getByTestId('equipment-export-error'), 'hidden', 'Khối lỗi xuất');
      await page.close();

      const template = await apiCall(
        coord.session,
        'GET',
        '/equipment/import/template?kind=equipment',
      );
      expect(template.status(), 'COORD tải tệp mẫu phải bị 403').toBe(403);
      expect(await readErrorCode(template), 'Mã lỗi tải tệp mẫu').toBe('FORBIDDEN');
      const upload = await makeWorkbook([[SERIAL_HEADER], [`X-${suffix}`]]);
      for (const path of ['import', 'import-modules', 'import-contacts']) {
        const res = await apiCall(coord.session, 'POST', `/equipment/${path}`, {
          multipart: {
            file: { name: 'mau.xlsx', mimeType: XLSX_MIME, buffer: upload },
            mode: 'ALL_OR_NOTHING',
            dry_run: 'true',
          },
        });
        expect(res.status(), `COORD gọi ${path} phải bị 403`).toBe(403);
        expect(await readErrorCode(res), `Mã lỗi của ${path}`).toBe('FORBIDDEN');
      }
    } finally {
      await coord.close();
    }

    for (const role of ['TEAM_LEAD', 'ENG'] as const) {
      const user = await login(role);
      try {
        const res = await apiCall(user.session, 'GET', EXPORT_PATH);
        expect(res.status(), `${role} gọi thẳng lệnh xuất phải bị 403`).toBe(403);
        expect(await readErrorCode(res), `Mã lỗi xuất của ${role}`).toBe('FORBIDDEN');
      } finally {
        await user.close();
      }
    }
  });

  test('14-E8 [Hồi quy]: ADMIN xuất có đủ bốn giá đã nhập, không có BIOS, S/N giữ số 0 ở đầu', async ({
    adminSession,
    apiCall,
    readWorkbook,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id, serial_no: serial } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: '0012345678',
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const bios = `BIOS ${suffix}`;
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        list_price: PRICES.list_price.amount,
        sales_price: PRICES.sales_price.amount,
        settlement_price: PRICES.settlement_price.amount,
        cost_price: PRICES.cost_price.amount,
        bios_password: bios,
      }),
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentPage(page));
    const { fileName, file } = await exportOnPage(page);
    await page.close();

    expectSafe(fileName === EXPORT_FILE_NAME, 'Tệp xuất phải có đúng tên');
    const rows = await readWorkbook(file);
    expectSafe(rows.length === 2, 'Tệp phải có tiêu đề và đúng một máy');
    expectSafe(
      columnOf(rows, SERIAL_HEADER)[0] === serial,
      'S/N phải là chuỗi, còn nguyên số 0 ở đầu',
    );
    for (const { header, amount } of PRICE_COLUMNS) {
      const [cell] = columnOf(rows, header);
      expectSafe(
        cell !== null && cell !== '' && Number(cell) === amount,
        'Giá trong tệp phải đúng giá đã nhập, đúng cột',
      );
    }
    expectSafe(!(rows[0] ?? []).includes(BIOS_HEADER), 'Tệp xuất không được có cột BIOS');
    expectSafe(
      !rows.flat().some((cell) => typeof cell === 'string' && cell.includes(bios)),
      'Tệp xuất không được có mật khẩu BIOS',
    );
  });

  test('Ảnh 14A [Bố cục]: nút xuất của ADMIN, COORD và khối lỗi xuất ở bốn khổ, vi và en', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, 'Ngân hàng Mẫu A');
    await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: '00012345',
      customer_id: customer.id,
      station_id: tree.level1.id,
      equipment_status: 'IN_USE',
    });
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.${suffix}`,
      full_name: 'Điều Phối Mẫu',
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    const texts = {
      vi: {
        button: 'Xuất Excel',
        busy: 'Hệ thống đang xuất tệp cho người khác. Thử lại sau giây lát.',
      },
      en: {
        button: 'Export to Excel',
        busy: 'The system is exporting files for other users. Try again shortly.',
      },
    } as const;
    try {
      for (const { name, session } of [
        { name: 'admin', session: adminSession },
        { name: 'coord', session: coord.session },
      ]) {
        const page = await session.context.newPage();
        // Chỉ dựng hình khối lỗi, nên trả lỗi bận tại chỗ thay vì làm máy chủ bận thật.
        await page.route(`**/api/v1${EXPORT_PATH}*`, (route) =>
          route.fulfill({ status: 429, json: { code: 'RATE_LIMITED', message: 'e2e' } }),
        );
        for (const language of ['vi', 'en'] as const) {
          const text = texts[language];
          await setLocale(apiCall, session, language);
          for (const { width, height, mobile } of VIEWPORTS) {
            const size = `${width}x${height}`;
            const isShot = width === 1440 || width === 390;
            await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
            await setViewportAndWaitLayout(page, width, height);
            await expectState(page.getByTestId('equipment-total'), 'visible', 'Tổng số thiết bị');
            const exportButton = button(page, text.button);
            await inViewportSafely(page, exportButton, `Nút xuất ${size}`);
            await expectNoOverflowInPageAndDialogs(page);
            if (isShot) {
              await maybeCaptureScreenshot(page, `eq01-xuat-${name}-${language}-${size}.png`);
            }

            await clickSafely(exportButton, 'Nút xuất');
            const error = page.getByTestId('equipment-export-error');
            await expectText(error, text.busy, `Khối lỗi xuất ${size}`);
            await inViewportSafely(page, error, `Khối lỗi xuất ${size}`);
            await expectNoOverflowInPageAndDialogs(page);
            if (mobile) {
              await touchTargetsSafely(page.getByRole('main'), `EQ-01 có lỗi xuất ${size}`);
            }
            if (isShot && name === 'admin') {
              await maybeCaptureScreenshot(page, `eq01-xuat-loi-${language}-${size}.png`);
            }
          }
        }
        await page.close();
      }
    } finally {
      await coord.close();
    }
  });
});
