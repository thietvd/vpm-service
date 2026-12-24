import type { APIResponse, Page as PwPage } from '@playwright/test';
import type { ContactDto, EquipmentDetailDto, SlaLevelDto } from '@vpm/shared';
import { expectExactIdSet, expectSafe } from '../helpers';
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
  getEquipmentViaApi,
  openEquipmentDetail,
  putBodyOfEquipment,
  putContactsViaApi,
} from './equipment-detail.fixture';
import {
  afterEquipmentList,
  createEquipmentViaApi,
  listParams,
  openEquipmentPage,
  readEquipmentRowIds,
  readSlaLevels,
  sameParams,
  trackParams,
} from './equipment.fixture';
import { expect, type RealSession, test } from './fixture';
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
  expectPath,
  expectState,
  expectText,
  fillField,
  pickOption,
  readErrorCode,
  readInputValue,
  safely,
  uniqueSuffix,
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
  expectSafe(actual === code, `${label}: sai mã lỗi`);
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
        `${label}: GET đầu tiên sau Back phải ở trang 2 và đủ lọc`,
      );
      await expectCount(row(page, last), 1, `${label}: dòng của trang 2 sau Back`);
      expectExactIdSet(await readEquipmentRowIds(page), [last], `${label}: Back về đúng trang 2`);
      expectSafe(
        (await readInputValue(
          page.getByRole('combobox', { name: 'Có mức SLA', exact: true }),
          'Ô Có mức SLA',
        )) === 'Chưa có mức SLA',
        `${label}: ô lọc phải còn giá trị`,
      );
    };

    await clickSafely(row(page, last).getByRole('button'), 'Mở chi tiết ở trang 2');
    await expectPath(page, `/thiet-bi/${last}`);
    await expectText(heading(page), bySerial.get(last) ?? '', 'Tiêu đề màn chi tiết');
    await expectSevenPanels(page);
    await expectBack('Từ danh sách');

    await fillField(page, 'Mã thiết bị', looked.serial_no);
    await clickSafely(button(page, 'Tra mã'), 'Tra mã');
    const found = page.getByTestId(`lookup-item-${looked.id}`);
    await expectState(found, 'visible', 'Kết quả tra nhanh');
    await clickSafely(found.getByRole('button'), 'Mở chi tiết ở tra nhanh');
    await expectPath(page, `/thiet-bi/${looked.id}`);
    await expectText(heading(page), looked.serial_no, 'Tiêu đề màn chi tiết từ tra nhanh');
    await expectSevenPanels(page);
    await expectBack('Từ tra nhanh');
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
        await clickSafely(
          dialog.getByTestId(`contact-option-${contact.id}`).getByRole('button'),
          'Thêm liên hệ',
        );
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
});
