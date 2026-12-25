import type { Page as PwPage } from '@playwright/test';
import type { ImportKind } from '@vpm/api-client';
import {
  type AuditLogDto,
  type ContactDto,
  EQUIPMENT_SENSITIVE_FIELDS,
  type EquipmentDetailDto,
  type Page,
  type SlaLevelDto,
} from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createContact as createContactRaw } from './audit.fixture';
import {
  createCustomer,
  expectForbidden,
  listBranches,
  openDialogBy,
  saveAndClose,
} from './customers.fixture';
import { captureDownload } from './download.fixture';
import {
  createEquipmentViaApi,
  listEquipmentViaApi,
  openEquipmentPage,
  setLocale,
} from './equipment.fixture';
import {
  getEquipmentViaApi,
  openEquipmentDetail,
  putBodyOfEquipment,
  putContactsViaApi,
  putEquipmentViaApi,
} from './equipment-detail.fixture';
import {
  checkButton,
  chooseKind,
  chooseMode,
  commitButton,
  confirmImport,
  EXCEL_TEXTS,
  expectCountsChanged,
  expectImportPage,
  expectIssues,
  expectStat,
  importViaApi,
  listModulesViaApi,
  openImportConfirm,
  openImportPage,
  readDetailedCounts,
  resultPanel,
  runCheck,
  sendCheck,
  uploadWorkbook,
} from './excel.fixture';
import { type ExcelCell, expect, readJson, type RealSession, test } from './fixture';
import {
  type ApiCallFn,
  createFourLevelStationTree,
  type FourLevelStationTree,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectEventually,
  expectState,
  expectText,
  fillField,
  inViewportSafely,
  maybeCaptureScreenshot,
  readErrorCode,
  safely,
  scrollSafely,
  setCheckedSafely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

type PwLocator = ReturnType<PwPage['locator']>;

const KINDS: readonly ImportKind[] = ['equipment', 'modules', 'contacts'];
const TEMPLATE_PATH = '/equipment/import/template';
const EXPORT_PATH = '/equipment/export';
const COLUMNS = EXCEL_TEXTS.vi.columns;
const EQ = COLUMNS.equipment;
const MOD = COLUMNS.modules;
const CON = COLUMNS.contacts;
const SENSITIVE_HEADERS: readonly string[] = [
  EQ.bios_password,
  EQ.list_price,
  EQ.sales_price,
  EQ.settlement_price,
  EQ.cost_price,
];
/** Giá tự dựng, mỗi cột một số khác nhau để bắt việc đổi chỗ cột. */
const PRICES = {
  list_price: 71_234_567.25,
  sales_price: 62_345_678.5,
  settlement_price: 53_456_789.75,
  cost_price: 44_567_890,
} as const;
const EQUIPMENT_TYPE = 'CM200';

const TEXT_CELL_REASON = 'Ô dữ liệu phải ở định dạng văn bản (Text).';
const NOT_FOUND_REASON = 'Không tìm thấy bản ghi tham chiếu.';
const INVALID_REASON = 'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.';
const MISMATCH_REASON =
  'Giá trị khác với dòng trước của cùng chi nhánh trong tệp. Hệ thống dùng giá trị đầu tiên.';
const SKIPPED_REASON = 'Thiết bị bị bỏ qua vì có dòng dữ liệu khác bị lỗi.';

const button = (scope: PwPage | PwLocator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const idsOf = (items: readonly { id: number }[]) => items.map(({ id }) => id);

/** Hàm gốc đưa mã khách vào câu lỗi, nên bọc lại như `createCustomer`. */
const createContact = (
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  name: string,
): Promise<ContactDto> =>
  safely(() => createContactRaw(apiCall, session, customerId, name), 'Không dựng được liên hệ');

/** Trạm và khách dùng chung của một ca. */
async function seedBase(apiCall: ApiCallFn, session: RealSession) {
  const suffix = uniqueSuffix();
  const tree = await createFourLevelStationTree(apiCall, session, suffix);
  const customer = await createCustomer(apiCall, session, `Khách ${suffix}`);
  return { suffix, tree, customer };
}

const createMachine = (
  apiCall: ApiCallFn,
  session: RealSession,
  { suffix, tree, customer }: Awaited<ReturnType<typeof seedBase>>,
  prefix: string,
  stationId = tree.level1.id,
): Promise<EquipmentDetailDto> =>
  createEquipmentViaApi(apiCall, session, {
    serial_no: `${prefix}-${suffix}`,
    customer_id: customer.id,
    station_id: stationId,
  });

const hasPrices = (dto: EquipmentDetailDto, prices: typeof PRICES): boolean =>
  EQUIPMENT_SENSITIVE_FIELDS.every((field) => dto[field] === prices[field]);

/** Đếm các POST nhập mà màn đã gửi. */
function trackImportPosts(page: PwPage): () => number {
  let count = 0;
  page.on('request', (req) => {
    if (
      req.method() === 'POST' &&
      new URL(req.url()).pathname.startsWith('/api/v1/equipment/import')
    ) {
      count += 1;
    }
  });
  return () => count;
}

const expectFailure = (page: PwPage, text: string) =>
  expectText(page.getByTestId('import-failure'), text, 'Khối lỗi của lượt chạy');

test.describe('Real API E2E — nhập Excel ở EQ-03', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('14-E1 [Hồi quy]: tải mẫu ba loại đúng tên, đúng tiêu đề, thiếu quyền thì mẫu không có giá và BIOS', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    readWorkbook,
    withLiveServers,
  }) => {
    const before = await readDetailedCounts(apiCall, adminSession);
    const limited = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage'],
    });

    for (const { session, isAdmin } of [
      { session: adminSession, isAdmin: true },
      { session: limited, isAdmin: false },
    ]) {
      const page = await session.context.newPage();
      await withLiveServers(() => openImportPage(page));
      for (const kind of KINDS) {
        await chooseKind(page, kind);
        const { fileName, file } = await captureDownload(page, TEMPLATE_PATH, () =>
          clickSafely(button(page, 'Tải tệp mẫu'), 'Tải tệp mẫu'),
        );
        expectSafe(fileName === `vpm-${kind}-template.xlsx`, 'Tệp mẫu phải có đúng tên');
        const [headers = []] = await readWorkbook(file);
        const wanted = Object.values(COLUMNS[kind]).filter(
          (header) => isAdmin || kind !== 'equipment' || !SENSITIVE_HEADERS.includes(header),
        );
        expect(headers, `Tiêu đề của mẫu ${kind}`).toEqual(wanted);
      }
      await expectState(page.getByTestId('import-template-error'), 'hidden', 'Lỗi tải mẫu');
      await page.close();
    }
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Tải mẫu');
  });

  test('14-E2: tệp giả, tệp quá 20.000 dòng, tệp 11 MB đều bị từ chối, không ghi gì', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const before = await readDetailedCounts(apiCall, adminSession);
    const page = await adminSession.context.newPage();
    const posts = trackImportPosts(page);
    await withLiveServers(() => openImportPage(page));

    const tooMany = await makeWorkbook([
      [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.equipment_type],
      ...Array.from({ length: 20_001 }, (_, index): ExcelCell[] => [
        `N${index}-${suffix}`,
        customer.name,
        tree.level1.name,
        EQUIPMENT_TYPE,
      ]),
    ]);
    for (const [name, file] of [
      ['van-ban.xlsx', Buffer.from('Đây là tệp văn bản đổi tên.', 'utf8')],
      ['qua-nhieu-dong.xlsx', tooMany],
    ] as const) {
      await uploadWorkbook(page, name, file);
      expect(await sendCheck(page), 'Chạy thử tệp hỏng phải bị 400').toBe(400);
      await expectFailure(page, EXCEL_TEXTS.vi.errors.unreadable);
      await expectState(page.getByTestId('import-result'), 'hidden', 'Khối kết quả');
      await expectState(commitButton(page), 'hidden', 'Nút nhập thật');
    }
    expect(posts(), 'Hai tệp hỏng phải gửi đúng hai POST').toBe(2);

    const oversized = Buffer.alloc(11 * 1024 * 1024);
    await uploadWorkbook(page, 'qua-lon.xlsx', oversized);
    await expectState(
      page.getByText(EXCEL_TEXTS.vi.file.problem.size, { exact: true }),
      'visible',
      'Câu báo tệp quá lớn',
    );
    await expectState(checkButton(page), 'disabled', 'Nút Chạy thử');
    expect(posts(), 'Tệp quá lớn không được gửi đi').toBe(2);
    await page.close();

    for (const dryRun of ['true', 'false']) {
      const res = await importViaApi(apiCall, adminSession, 'equipment', oversized, {
        mode: 'ALL_OR_NOTHING',
        dry_run: dryRun,
      });
      expect(res.status(), 'Tệp 11 MB gọi thẳng API phải bị 413').toBe(413);
      expect(await readErrorCode(res), 'Mã lỗi của tệp quá lớn').toBe('PAYLOAD_TOO_LARGE');
    }
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Tệp bị từ chối');
  });

  test('14-E3: S/N là ô số bị báo đúng dòng, chế độ dừng thì khóa, chế độ bỏ dòng lỗi tạo đúng hai máy', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const before = await readDetailedCounts(apiCall, adminSession);
    const zeros = '000123456';
    const plain = `SN-${suffix}`;
    const file = await makeWorkbook([
      [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.equipment_type],
      [zeros, customer.name, tree.level1.name, EQUIPMENT_TYPE],
      [123_457, customer.name, tree.level1.name, EQUIPMENT_TYPE],
      [plain, customer.name, tree.level1.name, EQUIPMENT_TYPE],
    ]);
    const issues = [`Dòng 3, cột Số seri (S/N): ${TEXT_CELL_REASON}`];

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await uploadWorkbook(page, 'thiet-bi.xlsx', file);
    await runCheck(page);
    await expectIssues(page, 'errors', issues);
    await expectStat(page, 'total_rows', 3);
    await expectStat(page, 'valid_rows', 2);
    await expectState(commitButton(page), 'disabled', 'Nút nhập thật khi còn dòng lỗi');
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Chế độ dừng');

    await chooseMode(page, 'VALID_ONLY');
    await expectState(page.getByTestId('import-result'), 'hidden', 'Kết quả của chế độ cũ');
    await runCheck(page);
    await expectIssues(page, 'errors', issues);
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Chạy thử');
    await confirmImport(page);
    await expectStat(page, 'imported_rows', 2);
    await expectStat(page, 'created', 2);
    await page.close();

    await expectCountsChanged(apiCall, adminSession, before, { equipment: 2 }, 'Nhập thật');
    const { items } = await listEquipmentViaApi(apiCall, adminSession, {}, 1);
    expectExactIdSet(
      items.map((item) => item.serial_no),
      [zeros, plain],
      'S/N đã tạo, còn nguyên số 0 ở đầu',
    );
  });

  test('14-E4: hai dòng cùng chi nhánh mới chỉ tạo một chi nhánh, lấy địa chỉ của dòng đầu', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const before = await readDetailedCounts(apiCall, adminSession);
    const branchName = `Chi nhánh ${suffix}`;
    const firstAddress = `Số 1 đường Mẫu ${suffix}`;
    const file = await makeWorkbook([
      [
        EQ.serial_no,
        EQ.customer_name,
        EQ.station_name,
        EQ.equipment_type,
        EQ.branch_name,
        EQ.branch_address,
      ],
      ...[firstAddress, `Số 2 đường Mẫu ${suffix}`].map((address, index): ExcelCell[] => [
        `CN${index}-${suffix}`,
        customer.name,
        tree.level1.name,
        EQUIPMENT_TYPE,
        branchName,
        address,
      ]),
    ]);

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await uploadWorkbook(page, 'chi-nhanh.xlsx', file);
    await runCheck(page);
    await expectIssues(page, 'errors', [
      `Dòng 2, cột Chi nhánh: ${NOT_FOUND_REASON}`,
      `Dòng 3, cột Chi nhánh: ${NOT_FOUND_REASON}`,
    ]);
    await expectState(page.getByTestId('import-branches'), 'hidden', 'Chi nhánh khi tắt tạo');

    await setCheckedSafely(
      page.getByRole('checkbox', { name: 'Tạo chi nhánh chưa có', exact: true }),
      true,
      'Tạo chi nhánh chưa có',
    );
    await runCheck(page);
    await expectState(page.getByTestId('import-errors'), 'hidden', 'Danh sách lỗi khi bật tạo');
    await expectIssues(page, 'warnings', [`Dòng 3, cột Địa chỉ chi nhánh: ${MISMATCH_REASON}`]);
    const branches = page.getByTestId('import-branches');
    await expectText(branches.getByRole('heading'), 'Chi nhánh sẽ tạo (1)', 'Tiêu đề chi nhánh');
    await expectCount(branches.getByRole('listitem'), 1, 'Chi nhánh sẽ tạo');
    for (const field of ['imported_rows', 'created', 'updated'] as const) {
      await expectStat(page, field, 0);
    }
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Chạy thử');

    await confirmImport(page);
    await expectText(branches.getByRole('heading'), 'Chi nhánh đã tạo (1)', 'Tiêu đề chi nhánh');
    await page.close();
    await expectCountsChanged(
      apiCall,
      adminSession,
      before,
      { equipment: 2, branches: 1 },
      'Nhập thật',
    );
    const [branch] = await listBranches(apiCall, adminSession, customer.id);
    expectSafe(
      branch?.name === branchName && branch.address === firstAddress,
      'Chi nhánh mới phải lấy địa chỉ của dòng đầu',
    );
    const { items } = await listEquipmentViaApi(apiCall, adminSession, {}, 1);
    expectSafe(
      items.length === 2 && items.every((item) => item.branch_id === branch?.id),
      'Hai máy phải cùng gắn chi nhánh mới',
    );
  });

  test('14-E5 [Hồi quy]: máy có một dòng module lỗi thì giữ nguyên, máy kia thay toàn bộ module', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    const base = await seedBase(apiCall, adminSession);
    const kept = await createMachine(apiCall, adminSession, base, 'M1');
    const replaced = await createMachine(apiCall, adminSession, base, 'M2');
    const headers = [MOD.equipment_serial_no, MOD.sparepart_code, MOD.description];
    const seeded = await importViaApi(
      apiCall,
      adminSession,
      'modules',
      await makeWorkbook([
        headers,
        ...[kept, replaced].flatMap(({ serial_no: serial }) => [
          [serial, 'CU-1', 'Module cũ'],
          [serial, 'CU-2', 'Module cũ'],
        ]),
      ]),
      { mode: 'ALL_OR_NOTHING', dry_run: 'false' },
    );
    expect(seeded.status(), 'Dựng module ban đầu phải trả 200').toBe(200);
    const before = await readDetailedCounts(apiCall, adminSession);
    expect(before.modules, 'Hai máy phải có sẵn bốn module').toBe(4);
    const keptIds = idsOf(await listModulesViaApi(apiCall, adminSession, kept.id));

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await chooseKind(page, 'modules');
    await chooseMode(page, 'VALID_ONLY');
    await uploadWorkbook(
      page,
      'module.xlsx',
      await makeWorkbook([
        headers,
        [kept.serial_no, null, 'Thiếu mã linh kiện'],
        [kept.serial_no, 'MOI-1', 'Module mới'],
        [replaced.serial_no, 'MOI-2', 'Module mới'],
        [replaced.serial_no, 'MOI-3', 'Module mới'],
        [replaced.serial_no, 'MOI-4', 'Module mới'],
      ]),
    );
    await runCheck(page);
    const issues = [`Dòng 2, cột Mã linh kiện: ${INVALID_REASON}`, `Dòng 3: ${SKIPPED_REASON}`];
    await expectIssues(page, 'errors', issues);
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Chạy thử');
    await confirmImport(page);
    await expectIssues(page, 'errors', issues);
    await expectStat(page, 'imported_rows', 3);
    await page.close();

    await expectCountsChanged(apiCall, adminSession, before, { modules: 1 }, 'Nhập thật');
    expectExactIdSet(
      idsOf(await listModulesViaApi(apiCall, adminSession, kept.id)),
      keptIds,
      'Module của máy có dòng lỗi phải còn nguyên',
    );
    expectExactIdSet(
      (await listModulesViaApi(apiCall, adminSession, replaced.id)).map(
        (item) => item.sparepart_code,
      ),
      ['MOI-2', 'MOI-3', 'MOI-4'],
      'Máy kia chỉ còn module trong tệp',
    );
  });

  test('14-E9: giá nhập bằng Excel còn nguyên sau khi sửa máy trên màn, xuất ra đúng, ô giá trống không xóa giá', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    readWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const before = await readDetailedCounts(apiCall, adminSession);
    const serial = `GIA-${suffix}`;
    const headers = [
      EQ.serial_no,
      EQ.customer_name,
      EQ.station_name,
      EQ.equipment_type,
      EQ.contract_no,
      ...EQUIPMENT_SENSITIVE_FIELDS.map((field) => EQ[field]),
    ];
    const row = (contract: string, prices: ExcelCell[]): ExcelCell[] => [
      serial,
      customer.name,
      tree.level1.name,
      EQUIPMENT_TYPE,
      contract,
      ...prices,
    ];

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await uploadWorkbook(
      page,
      'gia.xlsx',
      await makeWorkbook([
        headers,
        row(
          'HD-1',
          EQUIPMENT_SENSITIVE_FIELDS.map((field) => PRICES[field]),
        ),
      ]),
    );
    await runCheck(page);
    await confirmImport(page);
    const [created] = (await listEquipmentViaApi(apiCall, adminSession, {}, 1)).items;
    expectSafe(created !== undefined, 'Nhập thật phải tạo máy');
    const id = created!.id;

    const note = `Ghi chú mới ${suffix}`;
    await withLiveServers(() => openEquipmentDetail(page, id));
    const dialog = await openDialogBy(page, button(page, 'Sửa thiết bị'), 'Sửa thiết bị');
    await fillField(dialog, 'Ghi chú', note);
    await saveAndClose(dialog);

    await withLiveServers(() => openEquipmentPage(page));
    const { file } = await captureDownload(page, EXPORT_PATH, () =>
      clickSafely(button(page, 'Xuất Excel'), 'Xuất Excel'),
    );
    const rows = await readWorkbook(file);
    expectSafe(rows.length === 2, 'Tệp xuất phải có tiêu đề và đúng một máy');
    const cellOf = (header: string) => rows[1]?.[rows[0]?.indexOf(header) ?? -1] ?? null;
    expectSafe(cellOf(EQ.note) === note, 'Ghi chú trong tệp xuất phải là bản mới');
    for (const field of EQUIPMENT_SENSITIVE_FIELDS) {
      const cell = cellOf(EQ[field]);
      expectSafe(
        cell !== null && cell !== '' && Number(cell) === PRICES[field],
        'Giá trong tệp xuất phải bằng giá đã nhập, đúng cột',
      );
    }

    await withLiveServers(() => openImportPage(page));
    await uploadWorkbook(
      page,
      'gia-trong.xlsx',
      await makeWorkbook([headers, row('HD-2', [null, null, null, null])]),
    );
    await runCheck(page);
    await confirmImport(page);
    await expectStat(page, 'updated', 1);
    await page.close();
    const after = await getEquipmentViaApi(apiCall, adminSession, id);
    // Hợp đồng đổi thì chắc chắn lượt nhập thứ hai đã ghi vào máy.
    expectSafe(after.contract_no === 'HD-2', 'Lượt nhập thứ hai phải ghi hợp đồng mới');
    expectSafe(hasPrices(after, PRICES), 'Ô giá trống phải giữ giá đang có');
    expectSafe(after.note === note, 'Cột không có trong tệp phải giữ giá trị đang có');
    await expectCountsChanged(apiCall, adminSession, before, { equipment: 1 }, 'Hai lượt nhập');
  });

  test('14-E10 [Hồi quy]: nhập liên hệ giữ liên kết cũ, nhập lại không tạo thêm, máy ngoài phạm vi báo như máy không có', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    makeWorkbook,
    withLiveServers,
  }) => {
    const base = await seedBase(apiCall, adminSession);
    const { suffix, tree, customer } = base;
    const machine = await createMachine(apiCall, adminSession, base, 'TRONG');
    const outside = await createMachine(
      apiCall,
      adminSession,
      base,
      'NGOAI',
      base.tree.otherRoot.id,
    );
    const linked = await createContact(apiCall, adminSession, customer.id, `Đã Gắn ${suffix}`);
    await putContactsViaApi(apiCall, adminSession, machine.id, {
      contact_ids: [linked.id],
      base_contact_ids: [],
    });
    const before = await readDetailedCounts(apiCall, adminSession);
    const session = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage'],
      stationIds: [tree.level1.id],
    });
    const file = await makeWorkbook([
      [CON.equipment_serial_no, CON.name, CON.gender, CON.mobile_phone],
      [machine.serial_no, linked.name, 'Male', linked.mobile_phone],
      [machine.serial_no, `Người Mới ${suffix}`, 'Female', '0900000222'],
      [outside.serial_no, `Người Ngoài ${suffix}`, 'Male', '0900000333'],
      [`KHONG-CO-${suffix}`, `Người Khác ${suffix}`, 'Male', '0900000444'],
    ]);

    const page = await session.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await chooseKind(page, 'contacts');
    await chooseMode(page, 'VALID_ONLY');
    await uploadWorkbook(page, 'lien-he.xlsx', file);
    let linkedIds: number[] = [];
    for (const run of [1, 2]) {
      await runCheck(page);
      await expectIssues(page, 'errors', [
        `Dòng 4, cột Số seri thiết bị: ${NOT_FOUND_REASON}`,
        `Dòng 5, cột Số seri thiết bị: ${NOT_FOUND_REASON}`,
      ]);
      await confirmImport(page);
      await expectStat(page, 'created', run === 1 ? 1 : 0);
      await expectCountsChanged(apiCall, adminSession, before, { contacts: 1 }, `Lượt ${run}`);
      const ids = idsOf((await getEquipmentViaApi(apiCall, adminSession, machine.id)).contacts);
      if (run === 1) {
        expectSafe(
          ids.length === 2 && ids.includes(linked.id),
          'Máy phải có cả liên kết cũ và liên kết mới',
        );
        linkedIds = ids;
      } else {
        expectExactIdSet(ids, linkedIds, 'Nhập lại phải giữ đúng các liên kết');
      }
    }
    await page.close();
    expectSafe(
      (await getEquipmentViaApi(apiCall, adminSession, outside.id)).contacts.length === 0,
      'Máy ngoài phạm vi không được gắn liên hệ',
    );
  });

  test('14-E11: thiếu quyền thì chạy thử và nhập thật đều 403, trên màn có câu riêng và giữ nguyên các ô', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const before = await readDetailedCounts(apiCall, adminSession);
    const headers = [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.equipment_type];
    const row = [`Q-${suffix}`, customer.name, tree.level1.name, EQUIPMENT_TYPE];
    const plain = await makeWorkbook([headers, row]);
    const withPrice = await makeWorkbook([
      [...headers, EQ.list_price],
      [...row, null],
    ]);
    const withBios = await makeWorkbook([
      [...headers, EQ.bios_password],
      [...row, null],
    ]);
    const noBranchRight = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'equipment.view_sensitive'],
    });
    const noSensitive = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'customer.manage'],
    });

    for (const dryRun of ['true', 'false']) {
      const form = { mode: 'ALL_OR_NOTHING', dry_run: dryRun };
      await expectForbidden(
        await importViaApi(apiCall, noBranchRight, 'equipment', plain, {
          ...form,
          create_missing_branches: 'true',
        }),
        `Thiếu quyền tạo chi nhánh, dry_run=${dryRun}`,
      );
      await expectForbidden(
        await importViaApi(apiCall, noSensitive, 'equipment', withPrice, form),
        `Có cột giá, dry_run=${dryRun}`,
      );
      await expectForbidden(
        await importViaApi(apiCall, noSensitive, 'equipment', withBios, form),
        `Có cột BIOS, dry_run=${dryRun}`,
      );
    }
    // Cùng dòng đó mà bỏ cột nhạy cảm, tắt tạo chi nhánh thì được: 403 ở trên đúng là do quyền.
    for (const session of [noBranchRight, noSensitive]) {
      const res = await importViaApi(apiCall, session, 'equipment', plain, {
        mode: 'ALL_OR_NOTHING',
        dry_run: 'true',
      });
      expect(res.status(), 'Tệp thường phải chạy thử được').toBe(200);
    }

    const page = await noSensitive.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await chooseMode(page, 'VALID_ONLY');
    await uploadWorkbook(page, 'co-cot-gia.xlsx', withPrice);
    const meReloaded = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/v1/me' && res.request().method() === 'GET',
      { timeout: 15_000 },
    );
    meReloaded.catch(() => undefined);
    expect(await sendCheck(page), 'Chạy thử trên màn phải bị 403').toBe(403);
    // 403 làm màn đọc lại quyền. Đọc xong mà quyền không đổi thì mọi ô vẫn phải còn.
    await safely(() => meReloaded, 'Màn phải đọc lại quyền sau 403');
    await expectFailure(page, EXCEL_TEXTS.vi.errors.forbiddenEquipment);
    await expectState(page.getByText('co-cot-gia.xlsx', { exact: true }), 'visible', 'Tên tệp');
    await expectState(
      page.locator('input[type="radio"][value="VALID_ONLY"]'),
      'checked',
      'Chế độ đã chọn',
    );
    await expectState(checkButton(page), 'enabled', 'Nút Chạy thử');
    await page.close();
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Lượt bị 403');
  });

  test('14-E12: khách hàng và máy đã mở trước đó, nhập xong mở lại thấy ngay dữ liệu mới, không tải lại trang', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const base = await seedBase(apiCall, adminSession);
    const { suffix, tree, customer } = base;
    const machine = await createMachine(apiCall, adminSession, base, 'CACHE');
    const before = await readDetailedCounts(apiCall, adminSession);
    const branchName = `Chi nhánh ${suffix}`;
    const contactName = `Người Mới ${suffix}`;
    const partCode = `PART-${suffix}`;

    const page = await adminSession.context.newPage();
    let documents = 0;
    page.on('request', (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        documents += 1;
      }
    });
    const viaMenu = (name: string) =>
      clickSafely(page.locator('nav').getByRole('link', { name, exact: true }), `Menu ${name}`);
    const openCustomer = async () => {
      await viaMenu('Khách hàng');
      await clickSafely(
        page.getByTestId(`customer-row-${customer.id}`).getByRole('button').first(),
        'Mở khách hàng',
      );
      await expectState(page.getByTestId('customer-branches'), 'visible', 'Khối chi nhánh');
    };
    const openMachine = async () => {
      await viaMenu('Thiết bị');
      await clickSafely(
        page.getByTestId(`equipment-row-${machine.id}`).getByRole('button').first(),
        'Mở thiết bị',
      );
      await expectState(page.getByTestId('equipment-modules'), 'visible', 'Khối module');
    };
    const importFile = async (kind: ImportKind, rows: ExcelCell[][]) => {
      await chooseKind(page, kind);
      if (kind === 'equipment') {
        await setCheckedSafely(
          page.getByRole('checkbox', { name: 'Tạo chi nhánh chưa có', exact: true }),
          true,
          'Tạo chi nhánh chưa có',
        );
      }
      await uploadWorkbook(page, `${kind}.xlsx`, await makeWorkbook(rows));
      await runCheck(page);
      await confirmImport(page);
    };

    await withLiveServers(() => page.goto('/khach-hang').then(() => undefined));
    await openCustomer();
    await expectState(
      page.getByTestId('customer-branches').getByText('Tổng 0 chi nhánh', { exact: true }),
      'visible',
      'Chưa có chi nhánh',
    );
    await expectText(page.getByTestId('contacts-total'), 'Tổng 0 liên hệ', 'Chưa có liên hệ');
    await openMachine();
    await expectState(
      page
        .getByTestId('equipment-modules')
        .getByText('Máy chưa có dữ liệu module.', { exact: true }),
      'visible',
      'Chưa có module',
    );

    await viaMenu('Nhập thiết bị');
    await expectImportPage(page);
    await importFile('equipment', [
      [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.branch_name],
      [machine.serial_no, customer.name, tree.level1.name, branchName],
    ]);
    await importFile('contacts', [
      [CON.equipment_serial_no, CON.name, CON.gender, CON.mobile_phone],
      [machine.serial_no, contactName, 'Male', '0900000222'],
    ]);
    await importFile('modules', [
      [MOD.equipment_serial_no, MOD.sparepart_code],
      [machine.serial_no, partCode],
    ]);

    await openCustomer();
    await expectState(
      page.getByTestId('customer-branches').getByText(branchName, { exact: true }),
      'visible',
      'Chi nhánh mới ở khách hàng',
    );
    await expectState(
      page.getByTestId('customer-contacts').getByText(contactName, { exact: true }),
      'visible',
      'Liên hệ mới ở khách hàng',
    );
    await openMachine();
    await expectState(
      page.getByTestId('equipment-modules').getByText(partCode, { exact: true }),
      'visible',
      'Module mới ở máy',
    );
    await expectState(
      page.getByTestId('equipment-contacts').getByText(contactName, { exact: true }),
      'visible',
      'Liên hệ mới ở máy',
    );
    await expectState(
      page.getByTestId('equipment-basic').getByText(branchName, { exact: true }),
      'visible',
      'Chi nhánh mới ở máy',
    );
    expect(documents, 'Cả ca chỉ được tải trang một lần').toBe(1);
    await page.close();
    await expectCountsChanged(
      apiCall,
      adminSession,
      before,
      { branches: 1, contacts: 1, modules: 1 },
      'Ba lượt nhập',
    );
  });

  test('14-E14 [Hồi quy]: máy đang gắn mức SLA đã ngừng vẫn nhập được khi ô mức trống hoặc ghi đúng tên mức đó', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const levelName = `Mức ${suffix}`;
    const levelRes = await apiCall(adminSession, 'POST', '/sla/levels', {
      data: { name: levelName, active: true },
    });
    expect(levelRes.status(), 'POST /sla/levels phải trả 201').toBe(201);
    const level = await readJson<SlaLevelDto>(levelRes, 'POST /sla/levels');
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SLA-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
      sla_level_id: level.id,
    });
    const stopped = await apiCall(adminSession, 'PUT', `/sla/levels/${level.id}`, {
      data: { active: false },
    });
    expect(stopped.status(), 'PUT /sla/levels/:id phải trả 200').toBe(200);
    expectSafe(
      !(await readJson<SlaLevelDto>(stopped, 'PUT /sla/levels/:id')).active,
      'Mức SLA phải ngừng trước khi nhập',
    );
    const before = await readDetailedCounts(apiCall, adminSession);

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    for (const { slaCell, price } of [
      { slaCell: null, price: 81_234_567.25 },
      { slaCell: levelName, price: 82_345_678.5 },
    ]) {
      await uploadWorkbook(
        page,
        'muc-sla.xlsx',
        await makeWorkbook([
          [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.sla_level_name, EQ.list_price],
          [machine.serial_no, customer.name, tree.level1.name, slaCell, price],
        ]),
      );
      await runCheck(page);
      await expectState(page.getByTestId('import-errors'), 'hidden', 'Danh sách lỗi');
      await confirmImport(page);
      await expectStat(page, 'updated', 1);
      const after = await getEquipmentViaApi(apiCall, adminSession, machine.id);
      expectSafe(after.sla_level_id === level.id, 'Mức SLA phải giữ nguyên');
      expectSafe(after.list_price === price, 'Giá phải là giá của lượt vừa nhập');
    }
    await page.close();
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Hai lượt cập nhật');
  });

  test('14-E15 [Hồi quy]: người khác sửa máy sau khi chạy thử thì ô có giá trị ghi đè, ô trống giữ phần vừa sửa', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `DE-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
      contract_no: 'HD-GOC',
    });
    const before = await readDetailedCounts(apiCall, adminSession);
    const other = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage'],
    });
    const fileNote = `Ghi chú trong tệp ${suffix}`;
    const otherNote = `Ghi chú người kia ${suffix}`;

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openImportPage(page));
    await uploadWorkbook(
      page,
      'ghi-de.xlsx',
      await makeWorkbook([
        [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.contract_no, EQ.note],
        [machine.serial_no, customer.name, tree.level1.name, null, fileNote],
      ]),
    );
    await runCheck(page);

    await putEquipmentViaApi(
      apiCall,
      other,
      machine.id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, other, machine.id), {
        contract_no: 'HD-NGUOI-KIA',
        note: otherNote,
      }),
    );
    const edited = await getEquipmentViaApi(apiCall, adminSession, machine.id);
    expectSafe(
      edited.note === otherNote && edited.contract_no === 'HD-NGUOI-KIA',
      'Trước khi nhập thật, máy phải đang có bản của người kia',
    );

    await confirmImport(page);
    await page.close();
    const after = await getEquipmentViaApi(apiCall, adminSession, machine.id);
    expectSafe(after.note === fileNote, 'Ghi chú phải theo tệp');
    expectSafe(after.contract_no === 'HD-NGUOI-KIA', 'Ô trống phải giữ phần người kia vừa sửa');
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Lượt cập nhật');

    const logRes = await apiCall(
      adminSession,
      'GET',
      `/equipment/${machine.id}/log?page=1&page_size=200`,
    );
    expect(logRes.status(), 'GET /equipment/:id/log phải trả 200').toBe(200);
    const notes = (await readJson<Page<AuditLogDto>>(logRes, 'GET /equipment/:id/log')).items
      .filter(({ field, new_value: value }) => field === 'note' && value !== null)
      .sort((a, b) => a.id - b.id);
    expectSafe(
      notes.length === 2 &&
        notes[0]?.user_id === other.me.id &&
        notes[0].new_value === otherNote &&
        notes[1]?.user_id === adminSession.me.id &&
        notes[1].old_value === otherNote &&
        notes[1].new_value === fileNote,
      'Nhật ký ghi chú phải có đủ hai người, đúng thứ tự',
    );
  });

  test('14-U1: trên điện thoại, chạy thử xong, gặp 429, nhập xong đều thấy ngay kết quả hoặc lỗi', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    const { suffix, tree, customer } = await seedBase(apiCall, adminSession);
    const page = await adminSession.context.newPage();
    for (const { width, height } of VIEWPORTS.filter(({ mobile }) => mobile)) {
      const label = `${width}x${height}`;
      await withLiveServers(() => openImportPage(page));
      await setViewportAndWaitLayout(page, width, height);
      await chooseMode(page, 'VALID_ONLY');
      // 40 dòng lỗi, để nút nhập thật nằm cách xa đầu khối kết quả.
      await uploadWorkbook(
        page,
        'thiet-bi.xlsx',
        await makeWorkbook([
          [EQ.serial_no, EQ.customer_name, EQ.station_name, EQ.equipment_type],
          [`U${width}-${suffix}`, customer.name, tree.level1.name, EQUIPMENT_TYPE],
          ...Array.from({ length: 40 }, (_, index): ExcelCell[] => [
            index + 1,
            customer.name,
            tree.level1.name,
            EQUIPMENT_TYPE,
          ]),
        ]),
      );
      const check = resultPanel(page, 'check');
      await runCheck(page);
      await inViewportSafely(page, check.getByRole('heading').first(), `Kết quả chạy thử ${label}`);

      // Máy chủ thật khó dựng 429 đúng lúc nên trả giả đúng một lần.
      await page.route(
        '**/api/v1/equipment/import',
        (route) =>
          route.fulfill({
            status: 429,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'x' } }),
          }),
        { times: 1 },
      );
      const dialog = await openImportConfirm(page);
      await clickSafely(dialog.locator('button[type="submit"]'), 'Nhập thật trong hộp');
      await expectState(dialog, 'hidden', 'Hộp xác nhận');
      await inViewportSafely(page, page.getByTestId('import-failure'), `Khối lỗi ${label}`);

      await confirmImport(page);
      await inViewportSafely(
        page,
        resultPanel(page, 'commit').getByTestId('import-stat-imported_rows'),
        `Kết quả nhập thật ${label}`,
      );
    }
    await page.close();
  });

  test('14-E13 [Bố cục]: ba loại, danh sách lỗi và cảnh báo dài, ba hộp xác nhận ở bốn khổ', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const base = await seedBase(apiCall, adminSession);
    const { suffix, tree, customer } = base;
    const machine = await createMachine(apiCall, adminSession, base, 'BC');
    const before = await readDetailedCounts(apiCall, adminSession);
    // Không có dấu cách, để bắt việc chữ dài không xuống dòng.
    const longName = `${'ChiNhanhTenRatDai'.repeat(10)}${suffix}`;
    const longFile = `${'TepTenRatDai'.repeat(12)}.xlsx`;
    const many = <T>(make: (index: number) => T): T[] =>
      Array.from({ length: 60 }, (_, index) => make(index));
    const files: Readonly<Record<ImportKind, Buffer>> = {
      equipment: await makeWorkbook([
        [
          EQ.serial_no,
          EQ.customer_name,
          EQ.station_name,
          EQ.equipment_type,
          EQ.branch_name,
          EQ.branch_address,
        ],
        ...many((index): ExcelCell[] => [
          `W${index}-${suffix}`,
          customer.name,
          tree.level1.name,
          EQUIPMENT_TYPE,
          longName,
          `Số ${index}`,
        ]),
        ...many((index): ExcelCell[] => [
          index + 1,
          customer.name,
          tree.level1.name,
          EQUIPMENT_TYPE,
          longName,
          null,
        ]),
      ]),
      modules: await makeWorkbook([
        [MOD.equipment_serial_no, MOD.sparepart_code],
        [machine.serial_no, 'PART-1'],
        ...many((index): ExcelCell[] => [`KHONG-CO-${index}`, 'PART-1']),
      ]),
      contacts: await makeWorkbook([
        [CON.equipment_serial_no, CON.name, CON.gender, CON.mobile_phone],
        [machine.serial_no, `Người Mới ${suffix}`, 'Male', '0900000222'],
        ...many((index): ExcelCell[] => [`KHONG-CO-${index}`, 'Người Khác', 'Male', '0900000333']),
      ]),
    };

    const page = await adminSession.context.newPage();
    const main = page.getByRole('main');
    for (const language of ['vi', 'en'] as const) {
      await setLocale(apiCall, adminSession, language);
      await withLiveServers(() => openImportPage(page));
      for (const kind of KINDS) {
        await chooseKind(page, kind);
        if (kind === 'equipment') {
          await setCheckedSafely(main.getByRole('checkbox'), true, 'Tạo chi nhánh chưa có');
        }
        await chooseMode(page, 'VALID_ONLY');
        await uploadWorkbook(page, longFile, files[kind]);
        await runCheck(page);
        await expectCount(
          page.getByTestId('import-errors').getByRole('listitem'),
          50,
          'Dòng lỗi của trang 1',
        );
        if (kind === 'equipment') {
          await expectCount(
            page.getByTestId('import-warnings').getByRole('listitem'),
            50,
            'Cảnh báo của trang 1',
          );
        }

        for (const { width, height, mobile } of VIEWPORTS) {
          const label = `${kind} ${language} ${width}x${height}`;
          await setViewportAndWaitLayout(page, width, height);
          await expectNoOverflowInPageAndDialogs(page);
          if (mobile) {
            await touchTargetsSafely(main, `Màn nhập ${label}`);
            await expectMobileFont(main, label);
          }
          await scrollSafely(commitButton(page), 'Nút nhập thật');
          await inViewportSafely(page, commitButton(page), `Nút nhập thật ${label}`);

          const dialog = await openImportConfirm(page);
          await expectNoOverflowInPageAndDialogs(page);
          if (mobile) {
            await touchTargetsSafely(dialog, `Hộp xác nhận ${label}`);
          }
          const submit = dialog.locator('button[type="submit"]');
          await scrollSafely(submit, 'Nút gửi của hộp');
          await inViewportSafely(page, submit, `Nút gửi của hộp ${label}`);
          await safely(
            () => submit.click({ trial: true, timeout: 5_000 }),
            `Nút gửi của hộp phải bấm được: ${label}`,
          );
          await clickSafely(
            button(dialog, EXCEL_TEXTS[language].confirm.cancel),
            'Quay lại của hộp',
          );
          await expectState(dialog, 'hidden', 'Hộp xác nhận');
        }
      }
    }
    await page.close();
    await expectCountsChanged(apiCall, adminSession, before, {}, 'Chỉ chạy thử');
  });

  test('Ảnh 14B [Bố cục]: ba loại, chạy thử có lỗi và cảnh báo, xác nhận thay module, kết quả ở hai khổ, vi và en', async ({
    adminSession,
    apiCall,
    makeWorkbook,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const tree: FourLevelStationTree = await createFourLevelStationTree(
      apiCall,
      adminSession,
      suffix,
    );
    const customer = await createCustomer(apiCall, adminSession, 'Ngân hàng Mẫu A');
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: '00012345',
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    // Mỗi lượt một bộ máy, chi nhánh riêng, để lượt sau vẫn là tạo mới.
    const makeEquipmentFile = (run: number) =>
      makeWorkbook([
        [
          EQ.serial_no,
          EQ.customer_name,
          EQ.station_name,
          EQ.equipment_type,
          EQ.branch_name,
          EQ.branch_address,
        ],
        ...[
          [`000${run}2346`, `Chi nhánh Mẫu ${run}1`, 'Số 1 đường Mẫu'],
          [`000${run}2347`, `Chi nhánh Mẫu ${run}1`, 'Số 2 đường Mẫu'],
          [12_348, `Chi nhánh Mẫu ${run}1`, null],
          [`000${run}2349`, `Chi nhánh Mẫu ${run}2`, 'Số 9 đường Mẫu'],
        ].map(([serial = null, branch = null, address = null]): ExcelCell[] => [
          serial,
          customer.name,
          tree.level1.name,
          EQUIPMENT_TYPE,
          branch,
          address,
        ]),
      ]);
    const modulesFile = await makeWorkbook([
      [MOD.equipment_serial_no, MOD.sparepart_code, MOD.description],
      [machine.serial_no, 'PART-1', 'Module mẫu'],
      [machine.serial_no, 'PART-2', 'Module mẫu'],
    ]);

    const page = await adminSession.context.newPage();
    const main = page.getByRole('main');
    const sizes = VIEWPORTS.filter(({ width }) => width === 1440 || width === 390);
    let run = 0;
    for (const language of ['vi', 'en'] as const) {
      await setLocale(apiCall, adminSession, language);
      for (const { width, height } of sizes) {
        run += 1;
        const shot = async (name: string, target: PwLocator) => {
          await scrollSafely(target, name);
          await waitAnimations(page);
          await expectNoOverflowInPageAndDialogs(page);
          await maybeCaptureScreenshot(page, `eq03-${name}-${language}-${width}x${height}.png`);
        };
        await withLiveServers(() => openImportPage(page));
        await setViewportAndWaitLayout(page, width, height);
        const heading = page.getByRole('heading', { level: 1 });
        for (const kind of KINDS) {
          await chooseKind(page, kind);
          await shot(`loai-${kind}`, heading);
        }

        await chooseKind(page, 'modules');
        await uploadWorkbook(page, 'module-mau.xlsx', modulesFile);
        await runCheck(page);
        const dialog = await openImportConfirm(page);
        await shot('xac-nhan-module', dialog.getByRole('heading').first());
        await clickSafely(button(dialog, EXCEL_TEXTS[language].confirm.cancel), 'Quay lại');
        await expectState(dialog, 'hidden', 'Hộp xác nhận');

        await chooseKind(page, 'equipment');
        await setCheckedSafely(main.getByRole('checkbox'), true, 'Tạo chi nhánh chưa có');
        await chooseMode(page, 'VALID_ONLY');
        await uploadWorkbook(page, 'thiet-bi-mau.xlsx', await makeEquipmentFile(run));
        await shot('tuy-chon', checkButton(page));
        await runCheck(page);
        await shot('chay-thu', commitButton(page));

        await confirmImport(page);
        await shot('ket-qua', resultPanel(page, 'commit'));
      }
    }
    await page.close();
  });
});

/** Chờ hiệu ứng chuyển của ô chọn xong, để ảnh không dừng giữa chừng. */
async function waitAnimations(page: PwPage): Promise<void> {
  await expectEventually(
    () =>
      page.evaluate(() => document.getAnimations().every((item) => item.playState !== 'running')),
    'Hiệu ứng trên trang phải chạy xong',
  );
}

/** Ô tệp của Mantine là một nút, nên đo riêng cùng nhãn các ô chọn. */
async function expectMobileFont(main: PwLocator, label: string): Promise<void> {
  const sizes = await safely(
    () =>
      main
        .locator('.mantine-FileInput-input, .mantine-Radio-label, .mantine-Checkbox-label')
        .evaluateAll((items) =>
          items.map((item) => Number.parseFloat(window.getComputedStyle(item).fontSize)),
        ),
    'Không đo được cỡ chữ',
  );
  expect(sizes.length, `Phải đo được ô tệp và các ô chọn: ${label}`).toBeGreaterThanOrEqual(3);
  expect(
    sizes.every((size) => size >= 16),
    `Cỡ chữ ô nhập trên điện thoại phải từ 16px: ${label}`,
  ).toBe(true);
}
