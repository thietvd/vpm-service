import type { APIResponse, Page as PwPage } from '@playwright/test';
import {
  type AuditLogDto,
  type ContactDto,
  EQUIPMENT_SENSITIVE_FIELDS,
  type EquipmentBiosPasswordDto,
  type EquipmentDetailDto,
  type EquipmentModuleNodeDto,
  type EquipmentSensitiveField,
  type Page,
  type SlaLevelDto,
} from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createContact as createContactRaw } from './audit.fixture';
import {
  createBranch,
  createCustomer,
  expectFieldError,
  expectForbidden,
  openDialogBy,
  readJson,
  saveAndClose,
} from './customers.fixture';
import {
  createEquipmentWith,
  expectFacts,
  getEquipmentViaApi,
  getModulesViaApi,
  importModuleFieldsViaApi,
  importPricesViaExcel,
  type ModuleFields,
  openEquipmentDetail,
  putBodyOfEquipment,
  putContactsViaApi,
  putEquipmentViaApi,
  readPanelFacts,
  readRowFacts,
} from './equipment-detail.fixture';
import {
  afterEquipmentList,
  createEquipmentViaApi,
  createReadyUser,
  importModulesViaApi,
  listParams,
  openEquipmentPage,
  readEquipmentRowIds,
  readSlaLevels,
  sameParams,
  setLocale,
  signInOnOpenPage,
  trackParams,
} from './equipment.fixture';
import { expect, fillSecret, type RealSession, test } from './fixture';
import {
  type ApiCallFn,
  createAndLoginRoleUser,
  createFourLevelStationTree,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectPath,
  expectState,
  expectText,
  fillField,
  fitsWidth,
  inViewportSafely,
  maybeCaptureScreenshot,
  pageKeepsText,
  pickOption,
  readErrorCode,
  readInputValue,
  safely,
  scrollSafely,
  setCheckedSafely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  trackGets,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

type PwLocator = ReturnType<PwPage['locator']>;

/** Đúng thứ tự trên màn. */
const PANELS = [
  'equipment-basic',
  'equipment-install',
  'equipment-contacts',
  'equipment-modules',
  'equipment-parts',
  'equipment-tickets',
  'equipment-log',
] as const;

const button = (scope: PwPage | PwLocator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const row = (page: PwPage, id: number) => page.getByTestId(`equipment-row-${id}`);
const idsOf = (items: readonly { id: number }[]) => items.map(({ id }) => id);
const heading = (page: PwPage) => page.getByRole('heading', { level: 1 });

/** Cách màn hiện ngày và giờ. API trả giờ `+07:00`, nên không phải đổi múi giờ. */
const vnDate = (ymd: string) => ymd.split('-').reverse().join('/');
const vnDateTime = (iso: string) => `${vnDate(iso.slice(0, 10))} ${iso.slice(11, 16)}`;

/** Hàm gốc đưa mã khách vào câu lỗi, nên bọc lại như `createCustomer`. */
const createContact = (
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  name: string,
): Promise<ContactDto> =>
  safely(() => createContactRaw(apiCall, session, customerId, name), 'Không dựng được liên hệ');

async function createSlaLevel(
  apiCall: ApiCallFn,
  session: RealSession,
  name: string,
): Promise<number> {
  const res = await apiCall(session, 'POST', '/sla/levels', { data: { name, active: true } });
  expect(res.status(), 'POST /sla/levels phải trả 201').toBe(201);
  return (await readJson<SlaLevelDto>(res, 'POST /sla/levels')).id;
}

async function setSlaLevelActive(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
  active: boolean,
): Promise<void> {
  const res = await apiCall(session, 'PUT', `/sla/levels/${id}`, { data: { active } });
  expect(res.status(), 'PUT /sla/levels/:id phải trả 200').toBe(200);
}

async function expectRejected(
  res: APIResponse,
  status: number,
  code: string,
  label: string,
): Promise<void> {
  expect(res.status(), label).toBe(status);
  const actual = await safely(() => readErrorCode(res), 'Không đọc được mã lỗi');
  expectSafe(actual === code, 'Sai mã lỗi khi bị từ chối');
}

/** Đủ bảy khối, đúng thứ tự. */
async function expectSevenPanels(page: PwPage): Promise<void> {
  await expectEventually(
    async () =>
      (
        await page
          .getByRole('main')
          .locator('[data-testid^="equipment-"]')
          .evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
      )
        .filter((id) => PANELS.some((panel) => panel === id))
        .join() === PANELS.join(),
    'Màn chi tiết phải đủ bảy khối, đúng thứ tự',
  );
}

const openEdit = (page: PwPage) => openDialogBy(page, button(page, 'Sửa thiết bị'), 'Sửa thiết bị');
const openContacts = (page: PwPage) =>
  openDialogBy(page, button(page, 'Gắn liên hệ'), 'Gắn liên hệ');

type Prices = Readonly<Record<EquipmentSensitiveField, string>>;
const PRICES_BEFORE: Prices = {
  list_price: '71234567.25',
  sales_price: '62345678.5',
  settlement_price: '53456789.75',
  cost_price: '44567890',
};
const PRICES_AFTER: Prices = {
  list_price: '81234567.25',
  sales_price: '72345678.5',
  settlement_price: '63456789.75',
  cost_price: '54567890',
};

const hasPrices = (dto: EquipmentDetailDto, prices: Prices): boolean =>
  EQUIPMENT_SENSITIVE_FIELDS.every((field) => dto[field] === Number(prices[field]));

/** Chữ của một vùng, gồm cả giá trị đang nằm trong ô nhập. */
async function readAllText(scope: PwLocator, label: string): Promise<string> {
  return safely(
    () =>
      scope.evaluate((el) =>
        [
          el.textContent ?? '',
          ...Array.from(el.querySelectorAll('input, textarea'), (item) =>
            item instanceof HTMLInputElement || item instanceof HTMLTextAreaElement
              ? item.value
              : '',
          ),
        ].join(' | '),
      ),
    `Không đọc được chữ: ${label}`,
  );
}

/** Không có chữ "giá" (trừ "giá trị"), tên trường giá hay con số nào của hai bộ giá. */
function mentionsPrice(text: string): boolean {
  const digits = text.replace(/[.,\s]/g, '');
  return (
    /(?<!\p{L})giá(?!\p{L}| trị)/iu.test(text) ||
    EQUIPMENT_SENSITIVE_FIELDS.some((field) => text.includes(field)) ||
    [PRICES_BEFORE, PRICES_AFTER].some((prices) =>
      Object.values(prices).some((price) => digits.includes(price.split('.')[0] ?? price)),
    )
  );
}

interface LogCells {
  field: string;
  before: string;
  after: string;
}

/** Các dòng giá trong khối nhật ký ở khổ máy tính. Chỉ so trong `expectSafe`. */
async function readPriceLog(page: PwPage): Promise<LogCells[]> {
  const cells = await safely(
    () =>
      page
        .getByTestId('equipment-log')
        .getByTestId('audit-log-row')
        .evaluateAll((items) =>
          items.map((item) => {
            const read = (col: string) =>
              item.querySelector(`[data-audit-col="${col}"]`)?.textContent ?? '';
            return { field: read('field'), before: read('old_value'), after: read('new_value') };
          }),
        ),
    'Không đọc được khối nhật ký',
  );
  return cells.filter(({ field }) => EQUIPMENT_SENSITIVE_FIELDS.some((item) => item === field));
}

async function readLogViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<AuditLogDto[]> {
  const res = await apiCall(session, 'GET', `/equipment/${id}/log?page=1&page_size=200`);
  expect(res.status(), 'GET /equipment/:id/log phải trả 200').toBe(200);
  return (await readJson<Page<AuditLogDto>>(res, 'GET /equipment/:id/log')).items;
}

/** Mỗi lần gọi máy chủ ghi thêm một dòng "đã xem". */
async function readBiosViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<string | null> {
  const res = await apiCall(session, 'GET', `/equipment/${id}/bios-password`);
  expect(res.status(), 'GET /equipment/:id/bios-password phải trả 200').toBe(200);
  return (await readJson<EquipmentBiosPasswordDto>(res, 'GET /equipment/:id/bios-password'))
    .bios_password;
}

/** Tự dựng, có khoảng trắng hai đầu và giữa. */
const newBios = () => `  ${uniqueSuffix()} ${uniqueSuffix()}  `;

const viewedCount = (log: readonly AuditLogDto[]) =>
  log.filter(({ field }) => field === 'BIOS_PASSWORD_VIEWED').length;

const openBios = (page: PwPage) =>
  openDialogBy(page, button(page, 'Xem mật khẩu BIOS'), 'Xem mật khẩu BIOS');

async function revealBios(dialog: PwLocator): Promise<string> {
  await clickSafely(button(dialog, 'Hiện mật khẩu'), 'Hiện mật khẩu');
  const value = dialog.getByTestId('bios-password');
  await expectState(value, 'visible', 'Mật khẩu BIOS');
  return safely(
    async () => (await value.textContent({ timeout: 5_000 })) ?? '',
    'Không đọc được mật khẩu BIOS',
  );
}

/** Mọi thứ của máy, trừ ghi chú và những gì tự đổi theo mỗi lần lưu. */
const withoutNote = (dto: EquipmentDetailDto): string =>
  JSON.stringify({ ...dto, note: null, version: 0, updated_at: null });

/** Sửa riêng ghi chú trên màn rồi lưu. */
async function saveNote(page: PwPage, note: string): Promise<void> {
  const dialog = await openEdit(page);
  await fillField(dialog, 'Ghi chú', note);
  await saveAndClose(dialog);
  await expectState(
    page.getByTestId('equipment-basic').getByText(note, { exact: true }),
    'visible',
    'Ghi chú mới ở khối cơ bản',
  );
}

const CONFLICT_TEXT =
  'Dữ liệu này vừa được thay đổi ở nơi khác, nên chưa lưu. Tải bản mới sẽ bỏ phần bạn đang sửa.';

/** Lưu thì gặp xung đột, chưa ghi gì. Tải bản mới xong mới sửa tiếp được. */
async function saveIntoConflict(dialog: PwLocator, label: string): Promise<void> {
  await clickSafely(button(dialog, 'Lưu'), `${label}: Lưu`);
  const alert = dialog.getByText(CONFLICT_TEXT, { exact: true });
  await expectState(alert, 'visible', `${label}: câu báo xung đột`);
  await expectState(button(dialog, 'Lưu'), 'disabled', `${label}: nút Lưu khi xung đột`);
  await clickSafely(button(dialog, 'Tải bản mới'), `${label}: Tải bản mới`);
  await expectCount(alert, 0, `${label}: câu báo sau khi tải bản mới`);
}

const addContact = (dialog: PwLocator, id: number) =>
  clickSafely(dialog.getByTestId(`contact-option-${id}`).getByRole('button'), 'Thêm liên hệ');

/** Mỗi tầng một module, tầng sau nằm trong tầng trước. Nhập Excel chỉ tạo được một tầng. */
function moduleChain(
  equipmentId: number,
  nodes: readonly Partial<EquipmentModuleNodeDto>[],
): EquipmentModuleNodeDto[] {
  return nodes.reduceRight<EquipmentModuleNodeDto[]>(
    (children, node, index) => [
      {
        id: index + 1,
        equipment_id: equipmentId,
        parent_id: index === 0 ? null : index,
        sparepart_code: `MAU-${index + 1}`,
        description: null,
        brand: null,
        model_type: null,
        serial_no: null,
        factory_serial_no: null,
        hardware_version: null,
        software_version: null,
        made_date: null,
        warranty_start: null,
        warranty_end: null,
        ticket_id: null,
        created_at: '2026-01-05T02:00:00.000Z',
        updated_at: '2026-01-05T02:00:00.000Z',
        children,
        ...node,
      },
    ],
    [],
  );
}

/** Máy chủ thật chưa có đường tạo module con, nên cây nhiều tầng phải trả thay ở trình duyệt. */
async function mockModules(
  page: PwPage,
  equipmentId: number,
  nodes: readonly Partial<EquipmentModuleNodeDto>[],
): Promise<void> {
  await page.route(`**/api/v1/equipment/${equipmentId}/modules`, (route) =>
    route.fulfill({ json: moduleChain(equipmentId, nodes) }),
  );
}

async function scrollInto(page: PwPage, locator: PwLocator, label: string): Promise<void> {
  await scrollSafely(locator, label);
  await inViewportSafely(page, locator, label);
}

/** Đưa phần tử lên ngay dưới thanh đầu trang, để ảnh thấy cả nó lẫn phần theo sau. */
async function frameFrom(page: PwPage, locator: PwLocator, label: string): Promise<void> {
  await safely(
    () =>
      locator.evaluate((el) => {
        const header = document.querySelector('[data-testid="app-header"]');
        const top = (header?.getBoundingClientRect().bottom ?? 0) + 24;
        window.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' });
      }),
    `Không cuộn tới được: ${label}`,
  );
}

/** Nhãn của các nút loại không bị cắt và nằm trong khung của nó. */
async function expectSegmentsFit(group: PwLocator, label: string): Promise<void> {
  const fits = await safely(
    () =>
      group.evaluate((root) => {
        const frame = root.getBoundingClientRect();
        const items = Array.from(root.querySelectorAll('label'));
        return (
          items.length > 0 &&
          items.every((item) => {
            const text = item.querySelector('.mantine-SegmentedControl-innerLabel') ?? item;
            const range = document.createRange();
            range.selectNodeContents(text);
            const box = item.getBoundingClientRect();
            const words = range.getBoundingClientRect();
            return (
              item.scrollWidth <= item.clientWidth &&
              text.scrollWidth <= text.clientWidth &&
              words.left >= box.left - 0.5 &&
              words.right <= box.right + 0.5 &&
              box.left >= frame.left - 0.5 &&
              box.right <= frame.right + 0.5
            );
          })
        );
      }),
    `Không đo được: ${label}`,
  );
  expectSafe(fits, 'Nhãn của nút chọn bị cắt hoặc tràn');
}

/** Đủ dài như số S/N thật và có dấu nối, là chỗ trình duyệt được phép bẻ dòng. */
const SAMPLE_SERIAL = '5700-MAU-0012345678';

/** Ô đầu của một dòng là số S/N. */
async function expectSerialOnOneLine(record: PwLocator, label: string): Promise<void> {
  const lines = await safely(
    () =>
      record
        .locator('td')
        .first()
        .evaluate((el) => {
          const range = document.createRange();
          // Chỉ đo chữ: khung của thẻ bọc có mép trên khác chữ.
          let text: Node = el;
          while (text.firstChild !== null) text = text.firstChild;
          range.selectNodeContents(text);
          return new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size;
        }),
    `Không đo được: ${label}`,
  );
  expectSafe(lines === 1, 'Số S/N trong bảng không được bẻ dòng');
}

const LAYOUT_TEXTS = {
  vi: {
    edit: 'Sửa thiết bị',
    manage: 'Gắn liên hệ',
    save: 'Lưu',
    cancel: 'Hủy',
    note: 'Ghi chú',
    biosGroup: 'Mật khẩu BIOS',
    biosModes: ['Đặt mới', 'Xóa'],
    biosView: 'Xem mật khẩu BIOS',
    reveal: 'Hiện mật khẩu',
    biosNone: 'Máy chưa đặt mật khẩu BIOS.',
    close: 'Đóng',
    conflict: CONFLICT_TEXT,
    loadLatest: 'Tải bản mới',
    code: 'Mã thiết bị',
    lookUp: 'Tra mã',
  },
  en: {
    edit: 'Edit machine',
    manage: 'Manage contacts',
    save: 'Save',
    cancel: 'Cancel',
    note: 'Note',
    biosGroup: 'BIOS password',
    biosModes: ['Set new', 'Clear'],
    biosView: 'View BIOS password',
    reveal: 'Reveal password',
    biosNone: 'No BIOS password is set.',
    close: 'Close',
    conflict:
      'This record was just changed elsewhere, so nothing was saved. Loading the latest version discards your edits.',
    loadLatest: 'Load latest version',
    code: 'Equipment code',
    lookUp: 'Look up',
  },
} as const;

test.describe('Real API E2E — EQ-02 Chi tiết, tạo, sửa thiết bị', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('13-E1: từ trang 2 có lọc và từ tra nhanh mở đúng máy, đủ bảy khối, Back về đúng trang và lọc', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const base = { customer_id: customer.id, station_id: tree.level1.id };
    const bySerial = new Map<number, string>();
    for (let index = 0; index < 51; index += 1) {
      const { id, serial_no } = await createEquipmentViaApi(apiCall, adminSession, {
        ...base,
        serial_no: `M${String(index).padStart(3, '0')}-${suffix}`,
      });
      bySerial.set(id, serial_no);
    }
    const looked = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: `TRA-${suffix}`,
      equipment_status: 'IN_USE',
      sla_level_id: sla.id,
    });

    const page = await adminSession.context.newPage();
    const sent = trackParams(page, '/equipment');
    await withLiveServers(() => openEquipmentPage(page));
    await pickOption(page, page, 'Có mức SLA', 'Chưa có mức SLA');
    const filter = { has_sla: 'false' };
    await expectText(page.getByTestId('equipment-total'), 'Tổng 51 thiết bị', 'Tổng khi lọc');
    await afterEquipmentList(page, filter, 2, () =>
      clickSafely(button(page, 'Trang 2'), 'Trang 2'),
    );
    await expectCount(page.locator('[data-testid^="equipment-row-"]'), 1, 'Số dòng của trang 2');
    const [last = 0] = await readEquipmentRowIds(page);

    const expectBack = async (label: string) => {
      const before = sent.length;
      await page.goBack();
      await expectPath(page, '/thiet-bi');
      await expectEventually(
        () => Promise.resolve(sent.length > before),
        `${label}: Back phải đọc danh sách`,
      );
      expectSafe(
        sameParams(sent[before], listParams(filter, 2)),
        'GET đầu tiên sau Back phải ở trang 2 và đủ lọc',
      );
      await expectCount(row(page, last), 1, `${label}: dòng của trang 2 sau Back`);
      expectExactIdSet(await readEquipmentRowIds(page), [last], `${label}: Back về đúng trang 2`);
      expectSafe(
        (await readInputValue(
          page.getByRole('combobox', { name: 'Có mức SLA', exact: true }),
          'Ô Có mức SLA',
        )) === 'Chưa có mức SLA',
        'Back về thì ô lọc phải còn giá trị',
      );
    };

    await clickSafely(row(page, last).getByRole('button'), 'Mở chi tiết ở trang 2');
    await expectPath(page, `/thiet-bi/${last}`);
    await expectText(heading(page), bySerial.get(last) ?? '', 'Tiêu đề màn chi tiết');
    await expectSevenPanels(page);
    await test.step('Back từ danh sách', () => expectBack('Từ danh sách'));

    await fillField(page, 'Mã thiết bị', looked.serial_no);
    await clickSafely(button(page, 'Tra mã'), 'Tra mã');
    const found = page.getByTestId(`lookup-item-${looked.id}`);
    await expectState(found, 'visible', 'Kết quả tra nhanh');
    await clickSafely(found.getByRole('button'), 'Mở chi tiết ở tra nhanh');
    await expectPath(page, `/thiet-bi/${looked.id}`);
    await expectText(heading(page), looked.serial_no, 'Tiêu đề màn chi tiết từ tra nhanh');
    await expectSevenPanels(page);
    await test.step('Back từ tra nhanh', () => expectBack('Từ tra nhanh'));
    await page.close();
  });

  test('13-E2 [Hồi quy]: người của trạm A có đủ quyền thì máy của trạm B trả 404 ở màn và mọi API', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const seed = { customer_id: customer.id, equipment_type: 'CM200' };
    const inside = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `A-${suffix}`,
      station_id: tree.level1.id,
    });
    const outside = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `B-${suffix}`,
      station_id: tree.otherRoot.id,
    });
    const user = await loginWithPermissions({
      permissions: [
        'equipment.view',
        'equipment.manage',
        'equipment.view_sensitive',
        'contact.manage',
        'customer.view',
        'sla.manage',
      ],
      stationIds: [tree.level1.id],
    });

    const calls = (dto: EquipmentDetailDto) =>
      [
        ['GET', ''],
        ['GET', '/modules'],
        ['GET', '/contacts'],
        ['GET', '/log'],
        ['GET', '/tickets'],
        ['GET', '/bios-password'],
        ['PUT', '', putBodyOfEquipment(dto)],
        ['PUT', '/contacts', { contact_ids: [], base_contact_ids: [] }],
      ] as const;
    for (const [method, path, data] of calls(outside)) {
      const label = `${method} /equipment/:id${path}`;
      const res = await apiCall(user, method, `/equipment/${outside.id}${path}`, { data });
      await expectRejected(res, 404, 'NOT_FOUND', `${label} của trạm khác`);
    }
    // Cùng lời gọi với máy trong phạm vi phải đạt, nếu không 404 ở trên không nói gì về phạm vi.
    for (const [method, path, data] of calls(inside)) {
      const label = `${method} /equipment/:id${path}`;
      const res = await apiCall(user, method, `/equipment/${inside.id}${path}`, { data });
      expect(res.status(), `${label} của trạm mình phải trả 200`).toBe(200);
    }
    const after = await getEquipmentViaApi(apiCall, adminSession, outside.id);
    expectSafe(after.version === outside.version, 'Máy của trạm khác không được đổi');

    const page = await user.context.newPage();
    await withLiveServers(() => page.goto(`/thiet-bi/${outside.id}`).then(() => undefined));
    await expectState(
      page.getByRole('main').getByText('Không tìm thấy dữ liệu yêu cầu.', { exact: true }),
      'visible',
      'Câu báo không tìm thấy',
    );
    for (const panel of PANELS) {
      await expectCount(page.getByTestId(panel), 0, `Khối ${panel} của máy ngoài phạm vi`);
    }
    await expectCount(page.getByText(outside.serial_no), 0, 'Số S/N của máy ngoài phạm vi');
    await page.close();
  });

  test('13-E3: tạo máy trên màn có mức SLA, sửa về chưa có mức SLA; trùng S/N báo tại ô', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const other = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `CU-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentPage(page));
    const create = await openDialogBy(page, button(page, 'Tạo thiết bị'), 'Tạo thiết bị');
    await fillField(create, 'Số S/N', other.serial_no);
    await pickOption(page, create, 'Loại máy', 'CM200');
    await pickOption(page, create, 'Khách hàng', customer.name);
    await pickOption(page, create, 'Trạm', tree.level1.name);
    await pickOption(page, create, 'Mức SLA', sla.name);
    await clickSafely(button(create, 'Lưu'), 'Lưu khi trùng S/N');
    await expectFieldError(create, 'Số S/N', 'Số S/N này đã có.');
    await expectPath(page, '/thiet-bi');

    const serial = `MOI-${suffix}`;
    await fillField(create, 'Số S/N', serial);
    await clickSafely(button(create, 'Lưu'), 'Lưu máy mới');
    await expectText(heading(page), serial, 'Tạo xong phải sang màn chi tiết');
    const id = Number(new URL(page.url()).pathname.split('/').at(-1));
    await expectPath(page, `/thiet-bi/${id}`);
    const created = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      created.serial_no === serial &&
        created.equipment_type === 'CM200' &&
        created.customer_id === customer.id &&
        created.station_id === tree.level1.id &&
        created.sla_level_id === sla.id,
      'Máy vừa tạo phải đúng các giá trị đã nhập',
    );

    const edit = await openEdit(page);
    await fillField(edit, 'Số S/N', other.serial_no);
    await clickSafely(button(edit, 'Lưu'), 'Lưu khi sửa trùng S/N');
    await expectFieldError(edit, 'Số S/N', 'Số S/N này đã có.');
    await fillField(edit, 'Số S/N', serial);
    await pickOption(page, edit, 'Mức SLA', 'Chưa có mức SLA');
    await saveAndClose(edit);
    await expectState(
      page.getByTestId('equipment-basic').getByText('Chưa có mức SLA', { exact: true }),
      'visible',
      'Mức SLA ở khối cơ bản',
    );
    const edited = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      edited.sla_level_id === null && edited.sla_level === null && edited.serial_no === serial,
      'Sửa xong mức SLA phải trống, số S/N giữ nguyên',
    );
    await page.close();
  });

  test('13-E4 [Hồi quy]: máy chủ từ chối trạm ngoài phạm vi, chi nhánh khác khách, mức ngừng dùng, đổi khách khi còn liên hệ', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách A ${suffix}`);
    const otherCustomer = await createCustomer(apiCall, adminSession, `Khách B ${suffix}`);
    const otherBranch = await createBranch(
      apiCall,
      adminSession,
      otherCustomer.id,
      `Nhánh ${suffix}`,
    );
    const contact = await createContact(apiCall, adminSession, customer.id, `Liên hệ ${suffix}`);
    const inactive = await createSlaLevel(apiCall, adminSession, `Mức ngừng ${suffix}`);
    await setSlaLevelActive(apiCall, adminSession, inactive, false);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    await putContactsViaApi(apiCall, adminSession, id, {
      contact_ids: [contact.id],
      base_contact_ids: [],
    });
    const machine = await getEquipmentViaApi(apiCall, adminSession, id);
    const user = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'customer.view', 'sla.manage'],
      stationIds: [tree.level1.id],
    });

    for (const [label, status, code, patch] of [
      ['Trạm ngoài phạm vi', 404, 'NOT_FOUND', { station_id: tree.otherRoot.id }],
      ['Chi nhánh khác khách', 422, 'BRANCH_NOT_OF_CUSTOMER', { branch_id: otherBranch.id }],
      ['Gán mới mức đã ngừng', 422, 'SLA_LEVEL_INVALID', { sla_level_id: inactive }],
      [
        'Đổi khách khi còn liên hệ',
        422,
        'EQUIPMENT_HAS_CONTACTS',
        { customer_id: otherCustomer.id },
      ],
    ] as const) {
      const res = await apiCall(user, 'PUT', `/equipment/${id}`, {
        data: putBodyOfEquipment(machine, patch),
      });
      await expectRejected(res, status, code, label);
    }

    const page = await user.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, id));
    const dialog = await openEdit(page);
    await pickOption(page, dialog, 'Khách hàng', otherCustomer.name);
    await clickSafely(button(dialog, 'Lưu'), 'Lưu khi đổi khách');
    const sentence = dialog.getByText('Hãy gỡ các liên hệ của máy trước khi đổi khách hàng.', {
      exact: true,
    });
    await expectState(sentence, 'visible', 'Câu báo còn liên hệ');
    const input = dialog.getByRole('combobox', { name: 'Khách hàng', exact: true });
    await expectEventually(async () => {
      const errorId = await sentence.getAttribute('id');
      const described = ((await input.getAttribute('aria-describedby')) ?? '').split(' ');
      return errorId !== null && described.includes(errorId);
    }, 'Lỗi phải gắn vào ô Khách hàng');
    const after = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      after.version === machine.version && after.customer_id === customer.id,
      'Bị từ chối thì máy phải giữ nguyên',
    );
    await page.close();
  });

  test('13-E5: COORD gắn hai liên hệ, gỡ một; không có nút sửa máy và PUT máy trả 403', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const first = await createContact(apiCall, adminSession, customer.id, `Liên hệ A ${suffix}`);
    const second = await createContact(apiCall, adminSession, customer.id, `Liên hệ B ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      full_name: `Điều Phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    try {
      const page = await coord.session.context.newPage();
      await withLiveServers(() => openEquipmentDetail(page, id));
      await expectCount(button(page, 'Sửa thiết bị'), 0, 'Nút sửa máy của COORD');
      const contactIds = async () =>
        idsOf((await getEquipmentViaApi(apiCall, coord.session, id)).contacts);

      let dialog = await openContacts(page);
      for (const contact of [first, second]) {
        await addContact(dialog, contact.id);
      }
      await saveAndClose(dialog);
      for (const contact of [first, second]) {
        await expectState(
          page.getByTestId(`equipment-contact-${contact.id}`),
          'visible',
          'Liên hệ vừa gắn',
        );
      }
      expectExactIdSet(await contactIds(), [first.id, second.id], 'Liên hệ sau khi gắn');

      await expectState(button(page, 'Gắn liên hệ'), 'enabled', 'Nút Gắn liên hệ');
      dialog = await openContacts(page);
      await clickSafely(
        dialog.getByTestId(`contact-selected-${first.id}`).getByRole('button'),
        'Gỡ liên hệ',
      );
      await saveAndClose(dialog);
      await expectCount(
        page.getByTestId(`equipment-contact-${first.id}`),
        0,
        'Liên hệ vừa gỡ ở khối liên hệ',
      );
      expectExactIdSet(await contactIds(), [second.id], 'Liên hệ sau khi gỡ');

      const machine = await getEquipmentViaApi(apiCall, coord.session, id);
      await expectForbidden(
        await apiCall(coord.session, 'PUT', `/equipment/${id}`, {
          data: putBodyOfEquipment(machine, { note: 'Không được lưu' }),
        }),
        'COORD sửa máy phải trả 403',
      );
      await page.close();
    } finally {
      await coord.close();
    }
  });

  test('13-E6: sửa máy trên màn giữ nguyên giá và BIOS, màn không hiện giá, chỉ nhật ký có giá theo quyền', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id, serial_no } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const bios = newBios();
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        bios_password: bios,
      }),
    );
    const importPrices = (prices: Prices) =>
      importPricesViaExcel(apiCall, adminSession, {
        serial_no,
        customer_name: customer.name,
        station_name: tree.level1.name,
        prices,
      });
    await importPrices(PRICES_BEFORE);
    expectSafe(
      hasPrices(await getEquipmentViaApi(apiCall, adminSession, id), PRICES_BEFORE),
      'Nhập Excel xong phải có đủ bốn giá',
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, id));
    const expectNoPrice = async (scope: PwLocator, label: string) =>
      expectSafe(!mentionsPrice(await readAllText(scope, label)), 'Vùng này không được có giá');
    await test.step('Khối cơ bản', () =>
      expectNoPrice(page.getByTestId('equipment-basic'), 'Khối cơ bản'));
    await test.step('Khối lắp đặt', () =>
      expectNoPrice(page.getByTestId('equipment-install'), 'Khối lắp đặt'));
    const dialog = await openEdit(page);
    await test.step('Hộp sửa', () => expectNoPrice(dialog, 'Hộp sửa'));
    const note = `Ghi chú ${suffix}`;
    await fillField(dialog, 'Ghi chú', note);
    await saveAndClose(dialog);
    await expectState(
      page.getByTestId('equipment-basic').getByText(note, { exact: true }),
      'visible',
      'Ghi chú mới ở khối cơ bản',
    );
    const edited = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(edited.note === note, 'Ghi chú mới phải được lưu');
    expectSafe(hasPrices(edited, PRICES_BEFORE), 'Sửa trên màn không được đổi giá');
    expectSafe(
      (await readBiosViaApi(apiCall, adminSession, id)) === bios,
      'Sửa trên màn không được đổi mật khẩu BIOS',
    );

    await importPrices(PRICES_AFTER);
    await withLiveServers(() => openEquipmentDetail(page, id));
    await expectEventually(async () => {
      const log = await readPriceLog(page);
      return EQUIPMENT_SENSITIVE_FIELDS.every((field) =>
        log.some(
          (item) =>
            item.field === field &&
            item.before === PRICES_BEFORE[field] &&
            item.after === PRICES_AFTER[field],
        ),
      );
    }, 'Nhật ký của người xem được giá phải có đủ giá cũ và giá mới');
    expectSafe(
      mentionsPrice(await readAllText(page.getByTestId('equipment-log'), 'Khối nhật ký')),
      'Phép tìm giá phải nhận ra giá ở khối nhật ký',
    );
    await test.step('Khối cơ bản sau khi đổi giá', () =>
      expectNoPrice(page.getByTestId('equipment-basic'), 'Khối cơ bản sau khi đổi giá'));
    await page.close();

    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      full_name: `Điều Phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    try {
      const coordPage = await coord.session.context.newPage();
      await withLiveServers(() => openEquipmentDetail(coordPage, id));
      await expectEventually(async () => {
        const log = await readPriceLog(coordPage);
        return EQUIPMENT_SENSITIVE_FIELDS.every((field) =>
          log.some((item) => item.field === field && item.before === '***' && item.after === '***'),
        );
      }, 'Nhật ký của COORD phải che cả giá cũ và giá mới');
      const digits = (await readAllText(coordPage.getByRole('main'), 'Màn của COORD')).replace(
        /[.,\s]/g,
        '',
      );
      expectSafe(
        [PRICES_BEFORE, PRICES_AFTER].every((prices) =>
          Object.values(prices).every((price) => !digits.includes(price.split('.')[0] ?? price)),
        ),
        'Màn của COORD không được có con số nào của giá',
      );
      await coordPage.close();
    } finally {
      await coord.close();
    }
  });

  test('13-E7: BIOS đặt có khoảng trắng thì xem đúng nguyên văn và ghi một dòng, sửa ô khác vẫn giữ, xóa có xác nhận', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const bios = newBios();
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, id));
    const biosState = (text: string) =>
      page.getByTestId('equipment-basic').getByText(text, { exact: true });
    const pickMode = (dialog: PwLocator, mode: string) =>
      clickSafely(
        dialog.getByRole('radiogroup').getByText(mode, { exact: true }),
        `Mật khẩu BIOS: ${mode}`,
      );
    await expectState(biosState('Chưa đặt'), 'visible', 'Máy chưa đặt BIOS');

    let dialog = await openEdit(page);
    await pickMode(dialog, 'Đặt mới');
    await fillSecret(
      dialog.getByLabel('Mật khẩu BIOS mới', { exact: true }),
      bios,
      'Mật khẩu BIOS mới',
    );
    await saveAndClose(dialog);
    await expectState(biosState('Đã đặt'), 'visible', 'Máy đã đặt BIOS');
    expectSafe(
      viewedCount(await readLogViaApi(apiCall, adminSession, id)) === 0,
      'Đặt mật khẩu chưa phải là xem',
    );

    dialog = await openBios(page);
    expectSafe((await revealBios(dialog)) === bios, 'Mật khẩu BIOS phải đúng nguyên văn');
    const log = await readLogViaApi(apiCall, adminSession, id);
    expectSafe(viewedCount(log) === 1, 'Một lần xem phải ghi đúng một dòng nhật ký');
    expectSafe(!JSON.stringify(log).includes(bios.trim()), 'Nhật ký không được chứa mật khẩu BIOS');
    await clickSafely(button(dialog, 'Đóng'), 'Đóng hộp BIOS');
    await expectState(dialog, 'hidden', 'Hộp BIOS');

    await expectState(button(page, 'Sửa thiết bị'), 'enabled', 'Nút Sửa thiết bị');
    await saveNote(page, `Ghi chú ${suffix}`);
    expectSafe(
      (await readBiosViaApi(apiCall, adminSession, id)) === bios,
      'Sửa ô khác thì mật khẩu BIOS phải giữ nguyên',
    );

    await expectState(button(page, 'Sửa thiết bị'), 'enabled', 'Nút Sửa thiết bị');
    dialog = await openEdit(page);
    await pickMode(dialog, 'Xóa');
    await clickSafely(button(dialog, 'Lưu'), 'Lưu khi chưa xác nhận xóa');
    await expectState(
      dialog.getByText('Đánh dấu xác nhận trước khi xóa.', { exact: true }),
      'visible',
      'Câu nhắc xác nhận',
    );
    const kept = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(kept.has_bios_password, 'Chưa xác nhận thì chưa được xóa');
    await setCheckedSafely(
      dialog.getByRole('checkbox', {
        name: 'Tôi muốn xóa mật khẩu BIOS của máy này',
        exact: true,
      }),
      true,
      'Xác nhận xóa',
    );
    await saveAndClose(dialog);
    await expectState(biosState('Chưa đặt'), 'visible', 'Máy đã xóa BIOS');
    expectSafe(
      (await readBiosViaApi(apiCall, adminSession, id)) === null,
      'Xóa có xác nhận thì máy không còn mật khẩu BIOS',
    );
    await page.close();
  });

  test('13-E8: đóng hộp BIOS rồi người khác đăng nhập trên cùng tab thì trang không còn mật khẩu', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const bios = newBios();
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        bios_password: bios,
      }),
    );
    const second = await createReadyUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.b.${suffix}`,
      full_name: `Điều Phối B ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    const first = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.view_sensitive'],
    });
    const page = await first.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, id));
    // Phần không có khoảng trắng hai đầu, để bắt cả bản đã bị cắt.
    const keepsBios = () => pageKeepsText(page, bios.trim());
    const dialog = await openBios(page);
    expectSafe((await revealBios(dialog)) === bios, 'Mật khẩu BIOS phải đúng nguyên văn');
    expectSafe(await keepsBios(), 'Phép tìm phải thấy mật khẩu khi hộp còn mở');
    await clickSafely(button(dialog, 'Đóng'), 'Đóng hộp BIOS');
    await expectState(dialog, 'hidden', 'Hộp BIOS');
    expectSafe(!(await keepsBios()), 'Đóng hộp thì trang không được còn mật khẩu');

    await clickSafely(
      page.locator('nav').getByRole('link', { name: 'Tài khoản', exact: true }),
      'Tài khoản',
    );
    await expectPath(page, '/tai-khoan');
    await clickSafely(
      page.getByRole('main').getByRole('button', { name: 'Đăng xuất', exact: true }),
      'Đăng xuất',
    );
    await expectPath(page, '/dang-nhap');
    expectSafe(!(await keepsBios()), 'Đăng xuất rồi thì trang không được còn mật khẩu');
    await signInOnOpenPage(page, second);
    await page.goBack();
    await expectPath(page, `/thiet-bi/${id}`);
    await expectState(page.getByTestId('equipment-basic'), 'visible', 'Khối cơ bản của người mới');
    await expectCount(button(page, 'Xem mật khẩu BIOS'), 0, 'Nút xem BIOS của người mới');
    await expectCount(page.getByRole('dialog'), 0, 'Hộp còn mở');
    expectSafe(!(await keepsBios()), 'Người mới không được thấy mật khẩu của người trước');
    await page.close();
  });

  test('13-E9 [Hồi quy]: COORD, WEB thiếu quyền nhạy cảm và APP không nhận giá, không đọc hay ghi được trường nhạy cảm', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    loginWithPermissions,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id, serial_no } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const bios = newBios();
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        bios_password: bios,
      }),
    );
    for (const prices of [PRICES_BEFORE, PRICES_AFTER]) {
      await importPricesViaExcel(apiCall, adminSession, {
        serial_no,
        customer_name: customer.name,
        station_name: tree.level1.name,
        prices,
      });
    }

    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      full_name: `Điều Phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    try {
      const sessions = [
        { label: 'COORD', session: coord.session, canWrite: false },
        {
          label: 'WEB thiếu quyền nhạy cảm',
          session: await loginWithPermissions({
            permissions: ['equipment.view', 'equipment.manage'],
            clientType: 'WEB',
          }),
          canWrite: true,
        },
        {
          label: 'APP có đủ quyền',
          session: await loginWithPermissions({
            permissions: ['equipment.view', 'equipment.manage', 'equipment.view_sensitive'],
            clientType: 'APP',
          }),
          canWrite: true,
        },
      ];
      for (const { label, session, canWrite } of sessions) {
        await test.step(label, async () => {
          const machine = await getEquipmentViaApi(apiCall, session, id);
          expectSafe(
            EQUIPMENT_SENSITIVE_FIELDS.every((field) => !Object.hasOwn(machine, field)) &&
              !Object.hasOwn(machine, 'bios_password'),
            'Chi tiết máy không được có khóa giá hay BIOS',
          );
          const log = await readLogViaApi(apiCall, session, id);
          const priceRows = log.filter(({ field }) =>
            EQUIPMENT_SENSITIVE_FIELDS.some((item) => item === field),
          );
          expectSafe(
            EQUIPMENT_SENSITIVE_FIELDS.every((field) =>
              priceRows.some(
                (item) =>
                  item.field === field && item.old_value === '***' && item.new_value === '***',
              ),
            ) &&
              priceRows.every(
                ({ old_value, new_value }) =>
                  (old_value === null || old_value === '***') && new_value === '***',
              ),
            'Nhật ký phải che cả giá cũ và giá mới',
          );
          await expectForbidden(
            await apiCall(session, 'GET', `/equipment/${id}/bios-password`),
            `${label}: đọc BIOS phải trả 403`,
          );
          if (!canWrite) {
            return;
          }
          for (const [name, patch] of [
            ['một giá null', { list_price: null }],
            ['BIOS mới', { bios_password: newBios() }],
            ['BIOS null', { bios_password: null }],
          ] as const) {
            await expectForbidden(
              await apiCall(session, 'PUT', `/equipment/${id}`, {
                data: putBodyOfEquipment(machine, patch),
              }),
              `${label}: gửi ${name} phải trả 403`,
            );
          }
          const note = `Ghi chú của ${label}`;
          const saved = await putEquipmentViaApi(
            apiCall,
            session,
            id,
            putBodyOfEquipment(machine, { note }),
          );
          expectSafe(
            saved.note === note &&
              EQUIPMENT_SENSITIVE_FIELDS.every((field) => !Object.hasOwn(saved, field)),
            'Ghi thường phải được, phản hồi không có khóa giá',
          );
          expectSafe(
            hasPrices(await getEquipmentViaApi(apiCall, adminSession, id), PRICES_AFTER),
            'Ghi thường không được đổi giá gốc',
          );
        });
      }
      expectSafe(
        (await readBiosViaApi(apiCall, adminSession, id)) === bios,
        'Mật khẩu BIOS gốc phải còn nguyên',
      );
    } finally {
      await coord.close();
    }
  });

  test('13-E10: thiếu customer.view hoặc sla.manage vẫn sửa được ghi chú, không đổi ô bị khóa, không gọi nguồn bị cấm', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const contact = await createContact(apiCall, adminSession, customer.id, `Liên hệ ${suffix}`);
    const level = await createSlaLevel(apiCall, adminSession, `Mức ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      branch_id: branch.id,
      station_id: tree.level1.id,
      sla_level_id: level,
    });
    await putContactsViaApi(apiCall, adminSession, id, {
      contact_ids: [contact.id],
      base_contact_ids: [],
    });

    const editAs = async (
      session: RealSession,
      lockedFields: readonly string[],
      deniedSource: '/customers' | '/sla',
      label: string,
    ) => {
      const before = await getEquipmentViaApi(apiCall, adminSession, id);
      const page = await session.context.newPage();
      const gets = trackGets(page);
      await withLiveServers(() => openEquipmentDetail(page, id));
      const dialog = await openEdit(page);
      for (const name of lockedFields) {
        await expectState(
          dialog.getByRole('combobox', { name, exact: true }),
          'disabled',
          `${label}: ô ${name}`,
        );
      }
      const note = `${label} ${suffix}`;
      await fillField(dialog, 'Ghi chú', note);
      await saveAndClose(dialog);
      await expectState(
        page.getByTestId('equipment-basic').getByText(note, { exact: true }),
        'visible',
        `${label}: ghi chú mới`,
      );
      expectSafe(gets(deniedSource) === 0, 'Không được gọi nguồn bị cấm');
      expectSafe(gets('/equipment') > 0, 'Phép đếm GET phải hoạt động');
      const after = await getEquipmentViaApi(apiCall, adminSession, id);
      expectSafe(
        after.note === note && after.version === before.version + 1,
        'Ghi chú phải được lưu đúng một lần',
      );
      expectSafe(
        withoutNote(after) === withoutNote(before),
        'Khách, chi nhánh, liên hệ, mức SLA và các ô khác phải giữ nguyên',
      );
      await page.close();
    };

    const noCustomer = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'sla.manage'],
    });
    await test.step('Thiếu customer.view', () =>
      editAs(noCustomer, ['Khách hàng', 'Chi nhánh'], '/customers', 'Thiếu customer.view'));
    const noSla = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
    });
    await test.step('Thiếu sla.manage', () =>
      editAs(noSla, ['Mức SLA'], '/sla', 'Thiếu sla.manage'));
    await setSlaLevelActive(apiCall, adminSession, level, false);
    await test.step('Thiếu sla.manage, mức đã ngừng', () =>
      editAs(noSla, ['Mức SLA'], '/sla', 'Thiếu sla.manage, mức đã ngừng'));
    const final = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      final.customer_id === customer.id &&
        final.branch_id === branch.id &&
        final.sla_level_id === level,
      'Khách, chi nhánh và mức SLA phải là giá trị dựng ban đầu',
    );
    expectExactIdSet(idsOf(final.contacts), [contact.id], 'Liên hệ của máy');
  });

  test('13-E11: hai người cùng sửa máy, cùng sửa liên hệ, sửa hai nơi khác nhau, đổi khách khi hộp liên hệ đang mở', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách A ${suffix}`);
    const otherCustomer = await createCustomer(apiCall, adminSession, `Khách B ${suffix}`);
    const contacts: ContactDto[] = [];
    for (const name of ['X', 'Y', 'Z']) {
      contacts.push(
        await createContact(apiCall, adminSession, customer.id, `Liên hệ ${name} ${suffix}`),
      );
    }
    const [x, y, z] = idsOf(contacts) as [number, number, number];
    const ofOther = await createContact(
      apiCall,
      adminSession,
      otherCustomer.id,
      `Liên hệ B ${suffix}`,
    );
    const seed = { customer_id: customer.id, station_id: tree.level1.id };
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `SN1-${suffix}`,
    });
    const moved = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `SN2-${suffix}`,
    });
    const second = await loginWithPermissions({
      permissions: [
        'equipment.view',
        'equipment.manage',
        'contact.manage',
        'customer.view',
        'sla.manage',
      ],
    });
    const pageA = await adminSession.context.newPage();
    const pageB = await second.context.newPage();
    const openBoth = (equipmentId: number) =>
      withLiveServers(async () => {
        await openEquipmentDetail(pageA, equipmentId);
        await openEquipmentDetail(pageB, equipmentId);
      });
    const read = () => getEquipmentViaApi(apiCall, adminSession, id);

    await test.step('cùng sửa một máy', async () => {
      await openBoth(id);
      const { version } = await read();
      const dialogA = await openEdit(pageA);
      const dialogB = await openEdit(pageB);
      await fillField(dialogA, 'Ghi chú', `A sửa ${suffix}`);
      await fillField(dialogA, 'Model', `Model của A ${suffix}`);
      await fillField(dialogB, 'Ghi chú', `B sửa ${suffix}`);
      await saveAndClose(dialogA);
      await saveIntoConflict(dialogB, 'Sửa máy');
      const afterConflict = await read();
      expectSafe(
        afterConflict.version === version + 1 && afterConflict.note === `A sửa ${suffix}`,
        'Xung đột thì phần của người trước phải còn nguyên',
      );
      expectSafe(
        (await readInputValue(
          dialogB.getByRole('textbox', { name: 'Ghi chú', exact: true }),
          'Ghi chú',
        )) === `A sửa ${suffix}`,
        'Tải bản mới thì ô nhập phải theo bản mới',
      );
      await fillField(dialogB, 'Ghi chú', `B sửa lại ${suffix}`);
      await saveAndClose(dialogB);
      const saved = await read();
      expectSafe(
        saved.version === version + 2 &&
          saved.note === `B sửa lại ${suffix}` &&
          saved.model === `Model của A ${suffix}`,
        'Tải bản mới rồi thì lưu được và giữ phần của người trước',
      );
    });

    await test.step('cùng sửa liên hệ', async () => {
      await openBoth(id);
      const dialogA = await openContacts(pageA);
      const dialogB = await openContacts(pageB);
      await addContact(dialogA, x);
      await addContact(dialogB, y);
      await saveAndClose(dialogA);
      await saveIntoConflict(dialogB, 'Gắn liên hệ');
      expectExactIdSet(idsOf((await read()).contacts), [x], 'Liên hệ khi người sau bị xung đột');
      await expectState(
        dialogB.getByTestId(`contact-selected-${x}`),
        'visible',
        'Liên hệ của người trước trong hộp',
      );
      await expectCount(
        dialogB.getByTestId(`contact-selected-${y}`),
        0,
        'Nháp cũ sau khi tải bản mới',
      );
      await addContact(dialogB, y);
      await saveAndClose(dialogB);
      expectExactIdSet(idsOf((await read()).contacts), [x, y], 'Liên hệ sau khi người sau lưu lại');
    });

    await test.step('một người sửa ghi chú, một người gắn liên hệ', async () => {
      await openBoth(id);
      const { version } = await read();
      const dialogA = await openEdit(pageA);
      const dialogB = await openContacts(pageB);
      await fillField(dialogA, 'Ghi chú', `Ghi chú chung ${suffix}`);
      await addContact(dialogB, z);
      await saveAndClose(dialogB);
      await saveAndClose(dialogA);
      const saved = await read();
      expectSafe(
        saved.note === `Ghi chú chung ${suffix}` && saved.version === version + 1,
        'Người sửa ghi chú phải lưu được, không bị xung đột',
      );
      expectExactIdSet(idsOf(saved.contacts), [x, y, z], 'Liên hệ sau khi hai người cùng lưu');
    });

    await test.step('đổi khách khi hộp liên hệ đang mở', async () => {
      await openBoth(moved.id);
      const dialogA = await openEdit(pageA);
      const dialogB = await openContacts(pageB);
      await addContact(dialogB, x);
      await pickOption(pageA, dialogA, 'Khách hàng', otherCustomer.name);
      await saveAndClose(dialogA);
      await saveIntoConflict(dialogB, 'Gắn liên hệ của khách cũ');
      await expectState(
        dialogB.getByTestId(`contact-option-${ofOther.id}`),
        'visible',
        'Liên hệ của khách mới',
      );
      await expectCount(
        dialogB.locator('[data-testid^="contact-option-"]'),
        1,
        'Hộp chỉ còn liên hệ của khách mới',
      );
      await expectCount(
        dialogB.locator('[data-testid^="contact-selected-"]'),
        0,
        'Liên hệ của khách cũ trong nháp',
      );
      await addContact(dialogB, ofOther.id);
      await saveAndClose(dialogB);
      const saved = await getEquipmentViaApi(apiCall, adminSession, moved.id);
      expectSafe(saved.customer_id === otherCustomer.id, 'Máy phải thuộc khách mới');
      expectExactIdSet(idsOf(saved.contacts), [ofOther.id], 'Liên hệ sau khi đổi khách');
    });
    await pageA.close();
    await pageB.close();
  });

  test('T376-111: khối cơ bản hiện đúng từng ô của bản ghi API, mỗi ô một giá trị khác nhau', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const slaName = `Mức SLA ${suffix}`;
    const slaId = await createSlaLevel(apiCall, adminSession, slaName);
    const sent = {
      serial_no: `SN-A-${suffix}`,
      terminal_no: `TM-A-${suffix}`,
      equipment_type: 'I60XL',
      customer_id: customer.id,
      branch_id: branch.id,
      station_id: tree.level2.id,
      equipment_status: 'SUSPENDED_SERVICE',
      service_status: 'IN_SERVICE',
      sla_level_id: slaId,
      contract_no: `HD-A-${suffix}`,
      model: 'Model máy A',
      manufacturer: 'Hãng sản xuất A',
      distributor: 'Nhà phân phối A',
      software_version: 'PM 1.1',
      firmware_version: 'FW 2.2',
      os: 'WIN_10',
      os_version: 'Bản 22H2',
      note: 'Ghi chú máy A',
    };
    const main = await createEquipmentWith(apiCall, adminSession, sent);
    // Máy thứ hai khác ở mọi ô, để hiện nhầm máy thì ca đỏ.
    const otherCustomer = await createCustomer(apiCall, adminSession, `Khách khác ${suffix}`);
    const other = await createEquipmentWith(apiCall, adminSession, {
      serial_no: `SN-B-${suffix}`,
      terminal_no: `TM-B-${suffix}`,
      equipment_type: 'CM200',
      customer_id: otherCustomer.id,
      station_id: tree.otherRoot.id,
      equipment_status: 'IN_USE',
      service_status: 'OUT_OF_SERVICE',
      sla_level_id: (await readSlaLevels(apiCall, adminSession))[0].id,
      contract_no: `HD-B-${suffix}`,
      model: 'Model máy B',
      manufacturer: 'Hãng sản xuất B',
      distributor: 'Nhà phân phối B',
      software_version: 'PM 3.3',
      firmware_version: 'FW 4.4',
      os: 'WIN_7',
      os_version: 'Bản SP1',
      note: 'Ghi chú máy B',
    });
    await importModulesViaApi(apiCall, adminSession, [
      main.serial_no,
      other.serial_no,
      main.serial_no,
      main.serial_no,
    ]);

    const dto = await getEquipmentViaApi(apiCall, adminSession, main.id);
    expectSafe(
      Object.entries(sent).every(([field, value]) => dto[field as keyof typeof sent] === value),
      'API phải trả đúng từng giá trị đã gửi',
    );
    expectSafe(
      dto.equipment_line === 'VTM' &&
        dto.customer.name === customer.name &&
        dto.branch?.name === branch.name &&
        dto.station.name === tree.level2.name &&
        dto.sla_level?.name === slaName &&
        dto.module_count === 3 &&
        !dto.has_bios_password,
      'API phải trả đúng tên khách, chi nhánh, trạm, mức SLA, dòng máy và số module',
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, main.id));
    await expectFacts(
      () => readPanelFacts(page.getByTestId('equipment-basic')),
      [
        ['Số S/N', dto.serial_no],
        ['Terminal No.', `TM-A-${suffix}`],
        ['Loại máy', 'I60XL'],
        ['Dòng máy', 'VTM'],
        ['Model', 'Model máy A'],
        ['Hãng sản xuất', 'Hãng sản xuất A'],
        ['Nhà phân phối', 'Nhà phân phối A'],
        ['Khách hàng', customer.name],
        ['Chi nhánh', branch.name],
        ['Trạm', tree.level2.name],
        ['Trạng thái thiết bị', 'Tạm ngừng dịch vụ'],
        ['Trạng thái dịch vụ', 'Đang phục vụ'],
        ['Mức SLA', slaName],
        ['Số hợp đồng', `HD-A-${suffix}`],
        ['Phiên bản phần mềm', 'PM 1.1'],
        ['Phiên bản firmware', 'FW 2.2'],
        ['Hệ điều hành', 'Windows 10'],
        ['Phiên bản hệ điều hành', 'Bản 22H2'],
        ['Số module', '3'],
        ['Ghi chú', 'Ghi chú máy A'],
        ['Cập nhật lúc', vnDateTime(dto.updated_at)],
        ['Mật khẩu BIOS', 'Chưa đặt'],
      ],
      'Khối cơ bản',
    );
    await page.close();
  });

  test('T376-112: khối lắp đặt hiện đúng năm ngày khác nhau và thời hạn bảo hành của bản ghi API', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const seed = { customer_id: customer.id, station_id: tree.level1.id, equipment_type: 'CM200' };
    // Ngày nào cũng quá 12, để đảo ngày với tháng thì ca đỏ.
    const sent = {
      manufacture_date: '2025-01-21',
      ship_date: '2025-02-22',
      install_date: '2025-03-23',
      service_date: '2025-04-24',
      relocation_date: '2025-05-25',
      warranty_start: '2025-06-26',
      warranty_end: '2027-07-27',
    };
    const main = await createEquipmentWith(apiCall, adminSession, {
      ...seed,
      ...sent,
      serial_no: `SN-A-${suffix}`,
    });
    await createEquipmentWith(apiCall, adminSession, {
      ...seed,
      serial_no: `SN-B-${suffix}`,
      manufacture_date: '2024-01-13',
      ship_date: '2024-02-14',
      install_date: '2024-03-15',
      service_date: '2024-04-16',
      relocation_date: '2024-05-17',
      warranty_start: '2024-06-18',
      warranty_end: '2026-07-19',
    });
    const dto = await getEquipmentViaApi(apiCall, adminSession, main.id);
    expectSafe(
      Object.entries(sent).every(([field, value]) => dto[field as keyof typeof sent] === value),
      'API phải trả đúng từng ngày đã gửi',
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, main.id));
    await expectFacts(
      () => readPanelFacts(page.getByTestId('equipment-install')),
      [
        ['Ngày lắp đặt', '23/03/2025'],
        ['Ngày bắt đầu dịch vụ', '24/04/2025'],
        ['Ngày di dời', '25/05/2025'],
        ['Ngày sản xuất', '21/01/2025'],
        ['Ngày xuất hàng', '22/02/2025'],
        ['Bảo hành', '26/06/2025 – 27/07/2027'],
      ],
      'Khối lắp đặt',
    );
    await page.close();
  });

  test('T376-114: khối liên hệ hiện đúng năm cột của từng người theo bản ghi API', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const inputs = [1, 2, 3].map((number) => ({
      name: `Liên hệ ${number} ${suffix}`,
      gender: 'MALE',
      title: `Chức danh ${number}`,
      duty: `Phụ trách ${number}`,
      mobile_phone: `09000007${number}1`,
      office_phone: `09000007${number}2`,
      home_phone: `09000007${number}3`,
      email: `lien.he.${number}@example.com`,
    }));
    const contacts: ContactDto[] = [];
    for (const data of inputs) {
      const res = await apiCall(adminSession, 'POST', `/customers/${customer.id}/contacts`, {
        data,
      });
      expect(res.status(), 'POST /customers/:id/contacts phải trả 201').toBe(201);
      contacts.push(await readJson<ContactDto>(res, 'POST /customers/:id/contacts'));
    }
    const [first, second, unlinked] = contacts as [ContactDto, ContactDto, ContactDto];
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    await putContactsViaApi(apiCall, adminSession, id, {
      contact_ids: [first.id, second.id],
      base_contact_ids: [],
    });
    const linked = (await getEquipmentViaApi(apiCall, adminSession, id)).contacts;
    expectExactIdSet(idsOf(linked), [first.id, second.id], 'Liên hệ của máy ở API');
    expectSafe(
      [first, second].every(({ id: contactId }, index) => {
        const saved = linked.find((item) => item.id === contactId);
        const input = inputs[index]!;
        return Object.entries(input).every(
          ([field, value]) => saved?.[field as keyof typeof input] === value,
        );
      }),
      'API phải trả đúng từng trường của hai liên hệ',
    );

    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openEquipmentDetail(page, id));
    const panel = page.getByTestId('equipment-contacts');
    await expectCount(panel.locator('[data-testid^="equipment-contact-"]'), 2, 'Dòng liên hệ');
    await expectCount(
      panel.getByTestId(`equipment-contact-${unlinked.id}`),
      0,
      'Liên hệ chưa gắn vào máy',
    );
    for (const [contact, number] of [
      [first, 1],
      [second, 2],
    ] as const) {
      await expectFacts(
        () => readRowFacts(panel, `equipment-contact-${contact.id}`),
        [
          ['Tên liên hệ', `Liên hệ ${number} ${suffix}`],
          ['Chức danh', `Chức danh ${number}`],
          ['Công việc phụ trách', `Phụ trách ${number}`],
          ['Di động', `09000007${number}1`],
          ['Điện thoại văn phòng', `09000007${number}2`],
          ['Email', `lien.he.${number}@example.com`],
        ],
        `Dòng liên hệ ${number}`,
      );
    }
    await page.close();
  });

  test('T376-115: cây module thật ba tầng hai nhánh hiện đúng cha con và từng trường của từng nút', async ({
    adminSession,
    apiCall,
    setModuleParents,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const seed = { customer_id: customer.id, station_id: tree.level1.id };
    const main = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `SN-A-${suffix}`,
    });
    const other = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `SN-B-${suffix}`,
    });
    const fieldsOf = (code: string, number: number): ModuleFields => ({
      sparepart_code: code,
      description: `Mô tả ${number}`,
      brand: `Hãng ${number}`,
      model_type: `Kiểu ${number}`,
      serial_no: `SN-MD-${number}`,
      factory_serial_no: `NM-MD-${number}`,
      hardware_version: `PC ${number}.1`,
      software_version: `PM ${number}.2`,
      made_date: `2025-0${number}-21`,
      warranty_start: `2025-0${number}-22`,
      warranty_end: `2027-0${number}-23`,
    });
    // Thứ tự dòng không theo tầng, để dựng cây theo thứ tự dòng thì ca đỏ.
    const codes = ['CON-1-1', 'NHANH-2', 'GOC-1', 'GOC-2', 'CON-2-1', 'NHANH-1'];
    const fieldsByCode = new Map(codes.map((code, index) => [code, fieldsOf(code, index + 1)]));
    await importModuleFieldsViaApi(apiCall, adminSession, [
      ...[...fieldsByCode.values()].map((fields) => ({
        equipment_serial_no: main.serial_no,
        fields,
      })),
      { equipment_serial_no: other.serial_no, fields: fieldsOf('MAY-KHAC', 7) },
    ]);
    const flat = await getModulesViaApi(apiCall, adminSession, main.id);
    const idOf = (code: string): number => {
      const found = flat.find(({ sparepart_code }) => sparepart_code === code);
      expectSafe(found !== undefined, 'Module vừa nhập phải có ở API');
      return found!.id;
    };
    await setModuleParents(
      [
        ['NHANH-1', 'GOC-1'],
        ['NHANH-2', 'GOC-1'],
        ['CON-1-1', 'NHANH-1'],
        ['CON-2-1', 'NHANH-2'],
      ].map(([child, parent]) => ({ id: idOf(child!), parent_id: idOf(parent!) })),
    );

    const roots = await getModulesViaApi(apiCall, adminSession, main.id);
    type Shape = [code: string, children: Shape[]];
    const shapeOf = (nodes: readonly EquipmentModuleNodeDto[]): Shape[] =>
      nodes.map(({ sparepart_code, children }) => [sparepart_code, shapeOf(children)]);
    const expectedShape: Shape[] = [
      [
        'GOC-1',
        [
          ['NHANH-2', [['CON-2-1', []]]],
          ['NHANH-1', [['CON-1-1', []]]],
        ],
      ],
      ['GOC-2', []],
    ];
    expectSafe(
      JSON.stringify(shapeOf(roots)) === JSON.stringify(expectedShape),
      'API phải trả đúng cây ba tầng hai nhánh',
    );
    const nodes: { node: EquipmentModuleNodeDto; parent: number | null }[] = [];
    const collect = (items: readonly EquipmentModuleNodeDto[], parent: number | null): void => {
      for (const node of items) {
        nodes.push({ node, parent });
        collect(node.children, node.id);
      }
    };
    collect(roots, null);
    expectSafe(
      nodes.every(
        ({ node, parent }) =>
          node.parent_id === parent &&
          Object.entries(fieldsByCode.get(node.sparepart_code) ?? { sparepart_code: '' }).every(
            ([field, value]) => node[field as keyof ModuleFields] === value,
          ),
      ),
      'API phải trả đúng cha và từng trường của từng module',
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, main.id));
    const panel = page.getByTestId('equipment-modules');
    const wanted = JSON.stringify(nodes.map(({ node, parent }) => [node.id, parent]));
    await expectEventually(async () => {
      const shown = await panel.locator('[data-module-id]').evaluateAll((items) =>
        items.map((item) => {
          const parent = item.parentElement?.closest('[data-module-id]');
          return [
            Number(item.getAttribute('data-module-id')),
            parent ? Number(parent.getAttribute('data-module-id')) : null,
          ];
        }),
      );
      return JSON.stringify(shown) === wanted;
    }, 'Cây module trên màn phải đúng cha con và thứ tự của API');
    for (const { node } of nodes) {
      const fields = fieldsByCode.get(node.sparepart_code)!;
      await expectFacts(
        () => readPanelFacts(panel.locator(`[data-module-id="${node.id}"]`)),
        [
          ['Mã linh kiện', fields.sparepart_code],
          ['Mô tả', fields.description],
          ['Hãng', fields.brand],
          ['Kiểu', fields.model_type],
          ['Số S/N', fields.serial_no],
          ['S/N nhà máy', fields.factory_serial_no],
          ['Phiên bản phần cứng', fields.hardware_version],
          ['Phiên bản phần mềm', fields.software_version],
          ['Ngày sản xuất', vnDate(fields.made_date)],
          ['Bảo hành', `${vnDate(fields.warranty_start)} – ${vnDate(fields.warranty_end)}`],
        ],
        `Module ${node.sparepart_code}`,
      );
    }
    await page.close();
  });

  test('13-E12 [Bố cục]: trang, hai hộp và hộp BIOS ở bốn khổ, vi và en, cây module năm tầng', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(
      apiCall,
      adminSession,
      `Ngân hàng tên rất dài ${suffix} ${'Mẫu '.repeat(30)}`.trim(),
    );
    const contacts: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const name = `Liên hệ ${index} ${suffix} ${'Q'.repeat(80)}`;
      contacts.push((await createContact(apiCall, adminSession, customer.id, name)).id);
    }
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      customer_id: customer.id,
      station_id: tree.level1.id,
      serial_no: `S${suffix}${'7'.repeat(80)}`,
      terminal_no: `T${suffix}${'8'.repeat(80)}`,
      contract_no: 'H'.repeat(90),
      equipment_status: 'IN_USE',
    });
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        note: 'G'.repeat(300),
      }),
    );
    await putContactsViaApi(apiCall, adminSession, id, {
      contact_ids: contacts.slice(0, 2),
      base_contact_ids: [],
    });
    // Ô nhập một dòng tự cuộn khi giá trị dài, phép đo tràn sẽ báo nhầm, nên hộp sửa dùng máy có giá
    // trị ngắn. Máy này có mật khẩu BIOS để hộp đủ ba lựa chọn; ca không xem và không chụp ảnh.
    const short = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const withBios = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `K-${suffix}`,
      customer_id: short.id,
      station_id: tree.level1.id,
    });
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      withBios.id,
      putBodyOfEquipment(withBios, { bios_password: newBios() }),
    );

    const page = await adminSession.context.newPage();
    await mockModules(
      page,
      id,
      Array.from({ length: 5 }, (_, index) => ({
        description: `Tầng ${index + 1} ${'M'.repeat(60)}`,
        serial_no: '9'.repeat(60),
        warranty_start: '2026-01-01',
        warranty_end: '2027-01-01',
      })),
    );
    const main = page.getByRole('main');
    for (const language of ['vi', 'en'] as const) {
      const text = LAYOUT_TEXTS[language];
      await setLocale(apiCall, adminSession, language);
      for (const { width, height, mobile } of VIEWPORTS) {
        const size = `${width}x${height} ${language}`;
        const checkDialog = async (dialog: PwLocator, label: string) => {
          await expectNoOverflowInPageAndDialogs(page);
          if (mobile) {
            await touchTargetsSafely(dialog, `${label} ${size}`);
            await expectMobileInputFont(dialog);
          }
        };
        await withLiveServers(() => openEquipmentDetail(page, id));
        await setViewportAndWaitLayout(page, width, height);
        await expectCount(page.locator('[data-module-id]'), 5, `Năm tầng module ${size}`);
        await expectState(
          page.getByTestId('equipment-log').getByTestId('audit-table-total'),
          'visible',
          `Nhật ký ${size}`,
        );
        await expectNoOverflowInPageAndDialogs(page);
        for (const panel of PANELS) {
          await scrollSafely(page.getByTestId(panel), `Khối ${panel} ${size}`);
          expectSafe(
            await fitsWidth(page.getByTestId(panel), `Khối ${panel}`),
            'Khối không được tràn ngang',
          );
        }
        await scrollInto(
          page,
          page.locator('[data-module-id="5"]').getByText('9'.repeat(60), { exact: true }),
          `Số S/N của module tầng năm ${size}`,
        );
        if (mobile) {
          await touchTargetsSafely(main, `EQ-02 ${size}`);
        }

        const manage = await openDialogBy(page, button(page, text.manage), text.manage);
        await expectCount(
          manage.locator('[data-testid^="contact-option-"]'),
          3,
          `Liên hệ của khách ${size}`,
        );
        await checkDialog(manage, 'Hộp gắn liên hệ');
        await scrollInto(
          page,
          manage.locator('[data-testid^="contact-option-"]').last(),
          `Liên hệ cuối ${size}`,
        );
        await scrollInto(page, button(manage, text.save), `Nút Lưu của hộp liên hệ ${size}`);
        await clickSafely(button(manage, text.cancel), text.cancel);
        await expectState(manage, 'hidden', 'Hộp gắn liên hệ');

        const bios = await openDialogBy(page, button(page, text.biosView), text.biosView);
        await checkDialog(bios, 'Hộp BIOS');
        await scrollInto(page, button(bios, text.reveal), `Nút hiện mật khẩu ${size}`);
        await clickSafely(button(bios, text.reveal), text.reveal);
        await expectState(
          bios.getByText(text.biosNone, { exact: true }),
          'visible',
          `Hộp BIOS của máy chưa đặt ${size}`,
        );
        await checkDialog(bios, 'Hộp BIOS chưa đặt');
        await scrollInto(page, button(bios, text.close), `Nút Đóng ${size}`);
        await clickSafely(button(bios, text.close), text.close);
        await expectState(bios, 'hidden', 'Hộp BIOS');

        await withLiveServers(() => openEquipmentDetail(page, withBios.id));
        const edit = await openDialogBy(page, button(page, text.edit), text.edit);
        await checkDialog(edit, 'Hộp sửa');
        const modes = edit.getByRole('radiogroup', { name: text.biosGroup, exact: true });
        await scrollInto(page, modes, `Lựa chọn BIOS ${size}`);
        await expectSegmentsFit(modes, `Lựa chọn BIOS ${size}`);
        for (const mode of text.biosModes) {
          await clickSafely(modes.getByText(mode, { exact: true }), `BIOS: ${mode}`);
          await checkDialog(edit, `Hộp sửa, BIOS ${mode}`);
        }
        await scrollInto(page, button(edit, text.save), `Nút Lưu của hộp sửa ${size}`);
        await clickSafely(button(edit, text.cancel), text.cancel);
        await expectState(edit, 'hidden', 'Hộp sửa');
      }
    }
    await page.close();
  });

  test('13-E12 [Bố cục]: người thiếu quyền nhạy cảm xem bảy khối, hộp sửa, hộp liên hệ, hộp xung đột, vi và en ở hai khổ', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const tree = await createFourLevelStationTree(apiCall, adminSession, uniqueSuffix());
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, 'Ngân hàng Mẫu A');
    const branch = await createBranch(apiCall, adminSession, customer.id, 'Chi nhánh Mẫu 1');
    const contacts: number[] = [];
    for (let index = 1; index <= 4; index += 1) {
      const name = `Liên hệ Mẫu ${index}`;
      contacts.push((await createContact(apiCall, adminSession, customer.id, name)).id);
    }
    const { id, serial_no } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: SAMPLE_SERIAL,
      terminal_no: 'MAU-0001',
      customer_id: customer.id,
      branch_id: branch.id,
      station_id: tree.level1.id,
      equipment_type: 'I60XL',
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      sla_level_id: sla.id,
      contract_no: 'HD-MAU-01',
    });
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(await getEquipmentViaApi(apiCall, adminSession, id), {
        model: 'Model mẫu',
        manufacturer: 'Hãng mẫu',
        install_date: '2026-01-05',
        service_date: '2026-01-10',
        warranty_start: '2026-01-05',
        warranty_end: '2028-01-04',
        note: 'Ghi chú mẫu',
      }),
    );
    await putContactsViaApi(apiCall, adminSession, id, {
      contact_ids: contacts.slice(0, 2),
      base_contact_ids: [],
    });
    const limited = await loginWithPermissions({
      permissions: [
        'equipment.view',
        'equipment.manage',
        'contact.manage',
        'customer.view',
        'sla.manage',
      ],
    });
    const page = await limited.context.newPage();
    await mockModules(page, id, [
      { sparepart_code: 'MAU-100', description: 'Đầu máy mẫu', brand: 'Hãng mẫu' },
      { sparepart_code: 'MAU-110', description: 'Khối nhả tiền mẫu', hardware_version: '1.2' },
      { sparepart_code: 'MAU-111', description: 'Hộp tiền mẫu', serial_no: 'MD-0001' },
    ]);
    for (const language of ['vi', 'en'] as const) {
      const text = LAYOUT_TEXTS[language];
      await setLocale(apiCall, limited, language);
      for (const { width, height, mobile } of [VIEWPORTS[0], VIEWPORTS[2]]) {
        const size = `${language}-${width}x${height}`;
        const shoot = async (name: string) => {
          await expectNoOverflowInPageAndDialogs(page);
          await maybeCaptureScreenshot(page, `eq02-${name}-${size}.png`);
        };
        await withLiveServers(() => openEquipmentDetail(page, id));
        await setViewportAndWaitLayout(page, width, height);
        await expectCount(page.locator('[data-module-id]'), 3, `Cây module ${size}`);
        await expectState(
          page.getByTestId('equipment-log').getByTestId('audit-table-total'),
          'visible',
          `Nhật ký ${size}`,
        );
        await expectCount(button(page, text.biosView), 0, `Nút xem BIOS ${size}`);
        await expectCount(
          page.getByTestId('equipment-basic').getByText(text.biosGroup, { exact: true }),
          0,
          `Nhãn BIOS ở khối cơ bản ${size}`,
        );
        await shoot('thieu-quyen-nhay-cam');
        for (const panel of PANELS) {
          await frameFrom(page, page.getByTestId(panel), panel);
          await shoot(panel.replace('equipment-', 'khoi-'));
        }

        const manage = await openDialogBy(page, button(page, text.manage), text.manage);
        await expectCount(
          manage.locator('[data-testid^="contact-option-"]'),
          4,
          `Liên hệ của khách ${size}`,
        );
        await shoot('hop-lien-he');
        await clickSafely(button(manage, text.cancel), text.cancel);
        await expectState(manage, 'hidden', 'Hộp gắn liên hệ');

        const edit = await openDialogBy(page, button(page, text.edit), text.edit);
        await expectCount(
          edit.getByRole('radiogroup', { name: text.biosGroup, exact: true }),
          0,
          `Phần BIOS của hộp sửa ${size}`,
        );
        await shoot('hop-sua');
        const machine = await getEquipmentViaApi(apiCall, adminSession, id);
        await putEquipmentViaApi(
          apiCall,
          adminSession,
          id,
          putBodyOfEquipment(machine, { note: `Ghi chú mẫu ${size}` }),
        );
        await fillField(edit, text.note, 'Ghi chú khác');
        await clickSafely(button(edit, text.save), text.save);
        const alert = edit.getByText(text.conflict, { exact: true });
        await expectState(alert, 'visible', `Câu báo xung đột ${size}`);
        await scrollInto(page, alert, `Câu báo xung đột ${size}`);
        await inViewportSafely(page, button(edit, text.loadLatest), `Nút tải bản mới ${size}`);
        await shoot('hop-xung-dot');
        await clickSafely(button(edit, text.cancel), text.cancel);
        await expectState(edit, 'hidden', 'Hộp sửa');

        await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
        await expectState(row(page, id), 'visible', `Dòng của EQ-01 ${size}`);
        await frameFrom(page, row(page, id), 'Danh sách EQ-01');
        await shoot('eq01-danh-sach');
        await fillField(page, text.code, serial_no);
        await clickSafely(button(page, text.lookUp), 'Tra mã');
        const found = page.getByTestId(`lookup-item-${id}`);
        await expectState(found, 'visible', `Kết quả tra nhanh ${size}`);
        await frameFrom(page, page.getByRole('radiogroup'), 'Khối tra nhanh');
        await shoot('eq01-tra-nhanh');
        if (!mobile) {
          await expectSerialOnOneLine(row(page, id), `Danh sách ${size}`);
          await expectSerialOnOneLine(found, `Tra nhanh ${size}`);
        }
      }
    }
    await page.close();
  });
});
