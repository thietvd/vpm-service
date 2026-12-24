import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page as PwPage } from '@playwright/test';
import type { EquipmentDetailDto, EquipmentLookupResult, UserPreferenceDto } from '@vpm/shared';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
  expectUiIdsMatchApi,
} from '../helpers';
import { createBranch, createCustomer, openDialogBy, readJson } from './customers.fixture';
import {
  afterEquipmentList,
  createEquipmentViaApi,
  createReadyUser,
  EQUIPMENT_PAGE_SIZE,
  type EquipmentFilter,
  importModulesViaApi,
  listEquipmentViaApi,
  listParams,
  lookupViaApi,
  openEquipmentPage,
  readEquipmentRowIds,
  readEquipmentTotal,
  readLookupIds,
  readSlaLevels,
  sameParams,
  setLocale,
  signInOnOpenPage,
  trackParams,
} from './equipment.fixture';
import { expect, type RealSession, test } from './fixture';
import {
  type ApiCallFn,
  createAndLoginRoleUser,
  createFourLevelStationTree,
  createStationViaApi,
  createUserViaApi,
  type FourLevelStationTree,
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
  pickOption,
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

const PRICE_KEYS = ['list_price', 'sales_price', 'settlement_price', 'cost_price'] as const;
const BIOS_KEYS = ['bios_password', 'has_bios_password'] as const;

const button = (page: PwPage, name: string) => page.getByRole('button', { name, exact: true });
const combobox = (page: PwPage, name: string) => page.getByRole('combobox', { name, exact: true });
const textbox = (page: PwPage, name: string) => page.getByRole('textbox', { name, exact: true });
const row = (page: PwPage, id: number) => page.getByTestId(`equipment-row-${id}`);
const rows = (page: PwPage) => page.locator('[data-testid^="equipment-row-"]');
const idsOf = (items: readonly { id: number }[]) => items.map(({ id }) => id);

function sameIds(actual: readonly number[], expected: readonly number[]): boolean {
  return actual.length === expected.length && expected.every((id) => actual.includes(id));
}

/** Danh sách nằm gọn trong một trang: dòng và tổng trên màn đúng bằng tập dựng sẵn. */
async function expectList(page: PwPage, ids: readonly number[], label: string): Promise<void> {
  await expectEventually(
    async () =>
      (await readEquipmentTotal(page)) === ids.length &&
      sameIds(await readEquipmentRowIds(page), ids),
    `${label}: sai tập máy hoặc sai tổng`,
  );
}

/** Xem hết các trang: ID trên màn bằng tập dựng sẵn và bằng API, tổng khớp. Bắt đầu từ trang 1. */
async function expectAllPages(
  page: PwPage,
  apiCall: ApiCallFn,
  session: RealSession,
  filter: EquipmentFilter,
  ids: readonly number[],
  label: string,
): Promise<void> {
  const shownIds: number[] = [];
  let shown = 1;
  await expectUiIdsMatchApi(
    (number) => listEquipmentViaApi(apiCall, session, filter, number),
    async (number) => {
      if (number !== shown) {
        await afterEquipmentList(page, filter, number, () =>
          clickSafely(button(page, `Trang ${number}`), `Trang ${number}`),
        );
        shown = number;
      }
      const expectedRows = Math.min(
        EQUIPMENT_PAGE_SIZE,
        ids.length - (number - 1) * EQUIPMENT_PAGE_SIZE,
      );
      await expectEventually(
        async () => (await readEquipmentTotal(page)) === ids.length,
        `${label}: sai tổng`,
      );
      await expectCount(rows(page), expectedRows, `${label}, số dòng của trang`);
      const items = await readEquipmentRowIds(page);
      shownIds.push(...items);
      return { total: await readEquipmentTotal(page), items };
    },
    label,
    { ordered: true, pageSize: EQUIPMENT_PAGE_SIZE, uiPageSize: EQUIPMENT_PAGE_SIZE },
  );
  expectExactIdSet(shownIds, ids, `${label}, so với tập dựng sẵn`);
}

/** 1 máy ở A, 51 ở A1, 1 ở A2, 2 ở B. */
async function seedStationFleet(
  apiCall: ApiCallFn,
  session: RealSession,
  suffix: string,
): Promise<{
  tree: FourLevelStationTree;
  parent: number[];
  child: number[];
  grandchild: number[];
  outside: number[];
}> {
  const tree = await createFourLevelStationTree(apiCall, session, suffix);
  const customer = await createCustomer(apiCall, session, `Khách ${suffix}`);
  const seed = async (stationId: number, prefix: string, count: number): Promise<number[]> => {
    const ids: number[] = [];
    for (let index = 0; index < count; index += 1) {
      const created = await createEquipmentViaApi(apiCall, session, {
        serial_no: `${prefix}${String(index).padStart(3, '0')}-${suffix}`,
        customer_id: customer.id,
        station_id: stationId,
      });
      ids.push(created.id);
    }
    return ids;
  };
  return {
    tree,
    parent: await seed(tree.level1.id, 'P', 1),
    child: await seed(tree.level2.id, 'C', 51),
    grandchild: await seed(tree.level3.id, 'G', 1),
    outside: await seed(tree.otherRoot.id, 'B', 2),
  };
}

async function lookUp(
  page: PwPage,
  code: string,
  { type, submit = 'click' }: { type?: 'S/N' | 'Terminal No.'; submit?: 'click' | 'enter' } = {},
): Promise<void> {
  if (type !== undefined) {
    await clickSafely(
      page.getByRole('radiogroup').getByText(type, { exact: true }),
      `Loại mã ${type}`,
    );
  }
  await fillField(page, 'Mã thiết bị', code);
  if (submit === 'enter') {
    await safely(() => textbox(page, 'Mã thiết bị').press('Enter'), 'Không gửi được bằng Enter');
  } else {
    await clickSafely(button(page, 'Tra mã'), 'Tra mã');
  }
}

async function expectLookup(
  page: PwPage,
  result: EquipmentLookupResult,
  sentence: string,
  ids: readonly number[],
  label: string,
): Promise<void> {
  const block = page.getByTestId('lookup-result');
  await expectEventually(
    async () =>
      (await block.getAttribute('data-result', { timeout: 5_000 })) === result &&
      sameIds(await readLookupIds(page), ids),
    `${label}: sai kết quả hoặc sai tập máy`,
  );
  await expectState(block.getByText(sentence, { exact: true }), 'visible', `${label}, câu báo`);
}

/** Nền của nút loại mã trượt 200 ms sau khi bấm: chờ nền phủ đúng nhãn đang chọn rồi mới chụp. */
async function expectCodeTypeSettled(page: PwPage, type: string): Promise<void> {
  await expectEventually(
    () =>
      page.getByRole('radiogroup').evaluate((root) => {
        const label = root.querySelector('label[data-active]')?.getBoundingClientRect();
        const indicator = root
          .querySelector('.mantine-SegmentedControl-indicator')
          ?.getBoundingClientRect();
        return (
          label !== undefined &&
          indicator !== undefined &&
          Math.abs(indicator.left - label.left) <= 1 &&
          Math.abs(indicator.right - label.right) <= 1
        );
      }),
    `Nền của nút đang chọn phải phủ đúng nhãn: ${type}`,
  );
}

/** Đưa phần tử lên ngay dưới thanh đầu trang, để ảnh thấy cả nó lẫn phần theo sau. */
async function frameFrom(page: PwPage, locator: PwLocator, label: string): Promise<void> {
  await safely(
    () =>
      locator.evaluate((el) => {
        const header = document.querySelector('[data-testid="app-header"]');
        const top = (header?.getBoundingClientRect().bottom ?? 0) + 48;
        window.scrollBy({ top: el.getBoundingClientRect().top - top, behavior: 'instant' });
      }),
    `Không cuộn tới được: ${label}`,
  );
  await inViewportSafely(page, locator, label);
}

const FOUND = 'Đã tìm thấy máy đang sử dụng.';
const NOT_FOUND = 'Không tìm thấy máy có mã này trong phạm vi trạm của bạn.';
const MANY_FOUND = 'Có nhiều máy cùng mã này.';

test.describe('Real API E2E — EQ-01 Danh sách, bộ lọc, tra nhanh thiết bị', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('12-1: thiếu equipment.view thì vào thẳng địa chỉ cũng không gọi danh sách', async ({
    loginWithPermissions,
    withLiveServers,
  }) => {
    const { context } = await loginWithPermissions({ permissions: ['customer.view'] });
    const page = await context.newPage();
    const gets = trackGets(page);
    await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
    await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
    expectSafe(gets('/equipment') === 0, 'Thiếu quyền thì không được gọi GET /equipment');
    await page.close();
  });

  test('12-E1 [Hồi quy]: người của trạm cha thấy đủ máy của trạm con, cháu qua hai trang', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const fleet = await seedStationFleet(apiCall, adminSession, suffix);
    const inScope = [...fleet.parent, ...fleet.child, ...fleet.grandchild];
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.a.${suffix}`,
      full_name: `Điều Phối A ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [fleet.tree.level1.id],
      all_stations: false,
    });
    try {
      const page = await coord.session.context.newPage();
      await withLiveServers(() => openEquipmentPage(page));
      await expectText(page.getByTestId('equipment-total'), 'Tổng 53 thiết bị', 'Tổng số thiết bị');
      await expectAllPages(page, apiCall, coord.session, {}, inScope, 'Máy của A, A1, A2');
      await expectPath(page, '/thiet-bi');
      await page.close();
    } finally {
      await coord.close();
    }
  });

  test('12-E10 [Hồi quy]: lọc một trạm gồm cả máy của trạm con, cháu', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const { tree, parent, child, grandchild, outside } = await seedStationFleet(
      apiCall,
      adminSession,
      suffix,
    );
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentPage(page));
    // ADMIN thấy mọi trạm, nên bộ lọc bị bỏ thì tổng là 55, không phải 53.
    await expectText(page.getByTestId('equipment-total'), 'Tổng 55 thiết bị', 'Tổng số thiết bị');
    for (const { station, ids, label } of [
      { station: tree.level1, ids: [...parent, ...child, ...grandchild], label: 'Lọc trạm A' },
      { station: tree.level2, ids: [...child, ...grandchild], label: 'Lọc trạm A1' },
      { station: tree.level3, ids: grandchild, label: 'Lọc trạm A2' },
    ]) {
      const filter = { station_id: String(station.id) };
      await afterEquipmentList(page, filter, 1, () => pickOption(page, page, 'Trạm', station.name));
      await expectAllPages(page, apiCall, adminSession, filter, ids, label);
      expectSafe(!ids.some((id) => outside.includes(id)), 'Tập dựng sẵn không được có máy ở B');
    }
    await page.close();

    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.a1.${suffix}`,
      full_name: `Điều Phối A1 ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level2.id],
      all_stations: false,
    });
    try {
      const coordPage = await coord.session.context.newPage();
      await withLiveServers(() => openEquipmentPage(coordPage));
      const filter = { station_id: String(tree.level2.id) };
      await afterEquipmentList(coordPage, filter, 1, () =>
        pickOption(coordPage, coordPage, 'Trạm', tree.level2.name),
      );
      await expectAllPages(
        coordPage,
        apiCall,
        coord.session,
        filter,
        [...child, ...grandchild],
        'Điều phối A1 lọc A1',
      );
      await coordPage.close();
    } finally {
      await coord.close();
    }
  });

  test('12-E2: từng lọc, tổ hợp VTM với chưa có SLA và ca rỗng ra đúng tập máy', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [slaA, slaB] = await readSlaLevels(apiCall, adminSession);
    const one = await createCustomer(apiCall, adminSession, `Khách Một ${suffix}`);
    const two = await createCustomer(apiCall, adminSession, `Khách Hai ${suffix}`);
    const branchOne = await createBranch(apiCall, adminSession, one.id, `Nhánh Một ${suffix}`);
    const branchTwo = await createBranch(apiCall, adminSession, two.id, `Nhánh Hai ${suffix}`);
    // Máy 3 không trạng thái, không SLA. Máy 2 và 4 không chi nhánh. Hậu tố là số hệ 16, không có S, T, H.
    const machines: EquipmentDetailDto[] = [];
    for (const seed of [
      {
        serial_no: `S00101-${suffix}`,
        terminal_no: `T00101-${suffix}`,
        contract_no: `HDA-${suffix}`,
        equipment_type: 'I60XL',
        customer_id: one.id,
        branch_id: branchOne.id,
        station_id: tree.level1.id,
        equipment_status: 'IN_USE',
        service_status: 'IN_SERVICE',
        sla_level_id: slaA.id,
      },
      {
        serial_no: `S00102-${suffix}`,
        terminal_no: `T00102-${suffix}`,
        contract_no: `HDA-${suffix}`,
        equipment_type: 'H68VL',
        customer_id: one.id,
        branch_id: branchOne.id,
        station_id: tree.level2.id,
        equipment_status: 'IN_USE',
        service_status: 'OUT_OF_SERVICE',
      },
      {
        serial_no: `S00203-${suffix}`,
        terminal_no: `T00203-${suffix}`,
        contract_no: `HDB-${suffix}`,
        equipment_type: 'CDMP5500',
        customer_id: one.id,
        station_id: tree.otherRoot.id,
        equipment_status: 'SUSPENDED_SERVICE',
        service_status: 'IN_SERVICE',
        sla_level_id: slaB.id,
      },
      {
        serial_no: `S00204-${suffix}`,
        equipment_type: 'CM200',
        customer_id: two.id,
        branch_id: branchTwo.id,
        station_id: tree.otherRoot.id,
      },
      {
        serial_no: `S00301-${suffix}`,
        equipment_type: 'I60XL',
        customer_id: two.id,
        station_id: tree.level3.id,
        service_status: 'IN_SERVICE',
        sla_level_id: slaA.id,
      },
    ]) {
      machines.push(await createEquipmentViaApi(apiCall, adminSession, seed));
    }
    await importModulesViaApi(apiCall, adminSession, [
      machines[0]!.serial_no,
      machines[3]!.serial_no,
    ]);
    const all = idsOf(machines);
    const at = (...indexes: number[]) => indexes.map((index) => machines[index]!.id);

    const page = await adminSession.context.newPage();
    const sent = trackParams(page, '/equipment');
    await withLiveServers(() => openEquipmentPage(page));
    await expectList(page, all, 'Không lọc');

    const pick = (label: string, option: string) => () => pickOption(page, page, label, option);
    const typeText = (label: string, value: string) => async () => {
      await fillField(page, label, value);
      await clickSafely(
        page
          .locator('form')
          .filter({ has: textbox(page, label) })
          .getByRole('button'),
        'Tìm',
      );
    };
    const cases: {
      label: string;
      apply: (() => Promise<void>)[];
      filter: EquipmentFilter;
      ids: number[];
    }[] = [
      {
        label: 'Số S/N',
        apply: [typeText('Số S/N', ' S0010 ')],
        filter: { serial_no: 'S0010' },
        ids: at(0, 1),
      },
      {
        label: 'Terminal No.',
        apply: [typeText('Terminal No.', 'T0010')],
        filter: { terminal_no: 'T0010' },
        ids: at(0, 1),
      },
      {
        label: 'Số hợp đồng',
        apply: [typeText('Số hợp đồng', 'HDB')],
        filter: { contract_no: 'HDB' },
        ids: at(2),
      },
      {
        label: 'Loại máy',
        apply: [pick('Loại máy', 'I60XL')],
        filter: { equipment_type: 'I60XL' },
        ids: at(0, 4),
      },
      {
        label: 'Dòng máy',
        apply: [pick('Dòng máy', 'VTM')],
        filter: { equipment_line: 'VTM' },
        ids: at(0, 1, 4),
      },
      {
        label: 'Trạm',
        apply: [pick('Trạm', tree.level2.name)],
        filter: { station_id: String(tree.level2.id) },
        ids: at(1, 4),
      },
      {
        label: 'Khách hàng',
        apply: [pick('Khách hàng', two.name)],
        filter: { customer_id: String(two.id) },
        ids: at(3, 4),
      },
      {
        label: 'Chi nhánh',
        apply: [pick('Khách hàng', one.name), pick('Chi nhánh', branchOne.name)],
        filter: { customer_id: String(one.id), branch_id: String(branchOne.id) },
        ids: at(0, 1),
      },
      {
        label: 'Trạng thái thiết bị',
        apply: [pick('Trạng thái thiết bị', 'Đang sử dụng')],
        filter: { equipment_status: 'IN_USE' },
        ids: at(0, 1),
      },
      {
        label: 'Trạng thái dịch vụ',
        apply: [pick('Trạng thái dịch vụ', 'Đang phục vụ')],
        filter: { service_status: 'IN_SERVICE' },
        ids: at(0, 2, 4),
      },
      {
        label: 'Mức SLA',
        apply: [pick('Mức SLA', slaA.name)],
        filter: { sla_level_id: String(slaA.id) },
        ids: at(0, 4),
      },
      {
        label: 'Đã có mức SLA',
        apply: [pick('Có mức SLA', 'Đã có mức SLA')],
        filter: { has_sla: 'true' },
        ids: at(0, 2, 4),
      },
      {
        label: 'Chưa có mức SLA',
        apply: [pick('Có mức SLA', 'Chưa có mức SLA')],
        filter: { has_sla: 'false' },
        ids: at(1, 3),
      },
      {
        label: 'Đã có cấu hình module',
        apply: [pick('Cấu hình module', 'Đã có cấu hình module')],
        filter: { has_modules: 'true' },
        ids: at(0, 3),
      },
      {
        label: 'Chưa có cấu hình module',
        apply: [pick('Cấu hình module', 'Chưa có cấu hình module')],
        filter: { has_modules: 'false' },
        ids: at(1, 2, 4),
      },
      {
        label: 'VTM chưa có SLA',
        apply: [pick('Dòng máy', 'VTM'), pick('Có mức SLA', 'Chưa có mức SLA')],
        filter: { equipment_line: 'VTM', has_sla: 'false' },
        ids: at(1),
      },
      {
        label: 'Không máy nào khớp',
        apply: [pick('Trạng thái thiết bị', 'DEMO')],
        filter: { equipment_status: 'DEMO' },
        ids: [],
      },
    ];
    for (const { label, apply, filter, ids } of cases) {
      for (const step of apply) {
        await step();
      }
      await expectList(page, ids, label);
      expectSafe(sameParams(sent.at(-1), listParams(filter, 1)), 'Màn gửi sai bộ lọc');
      const fromApi = await listEquipmentViaApi(apiCall, adminSession, filter, 1);
      expectExactIdSet(idsOf(fromApi.items), ids, `${label} (API)`);
      expectSafe(fromApi.total === ids.length, 'API trả sai tổng khi lọc');
      if (ids.length === 0) {
        await expectState(
          page.getByText('Không có thiết bị nào khớp với bộ lọc.', { exact: true }),
          'visible',
          'Câu báo rỗng',
        );
      }
      await clickSafely(button(page, 'Xóa bộ lọc').first(), 'Xóa bộ lọc');
      await expectList(page, all, `Bỏ lọc sau ${label}`);
    }
    await page.close();
  });

  test('12-E3: Back về đúng trang và lọc; người khác đăng nhập rồi Back thì lọc mặc định', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const codes = { serial: `SN-${suffix}`, terminal: `TM-${suffix}`, contract: `HD-${suffix}` };
    const matching: EquipmentDetailDto[] = [];
    for (let index = 0; index < 51; index += 1) {
      const order = String(index).padStart(3, '0');
      matching.push(
        await createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `${codes.serial}-${order}`,
          terminal_no: `${codes.terminal}-${order}`,
          contract_no: codes.contract,
          equipment_type: 'I60XL',
          customer_id: customer.id,
          branch_id: branch.id,
          station_id: tree.level1.id,
          equipment_status: 'IN_USE',
          service_status: 'IN_SERVICE',
          sla_level_id: sla.id,
        }),
      );
    }
    await importModulesViaApi(
      apiCall,
      adminSession,
      matching.map(({ serial_no }) => serial_no),
    );
    const outside = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `NGOAI-${suffix}`,
      customer_id: customer.id,
      station_id: tree.otherRoot.id,
    });

    const first = await loginWithPermissions({
      permissions: ['equipment.view', 'customer.view', 'sla.manage'],
    });
    const page = await first.context.newPage();
    const sent = trackParams(page, '/equipment');
    await withLiveServers(() => openEquipmentPage(page));
    await fillField(page, 'Số S/N', codes.serial);
    await fillField(page, 'Terminal No.', codes.terminal);
    await fillField(page, 'Số hợp đồng', codes.contract);
    await clickSafely(
      page
        .locator('form')
        .filter({ has: textbox(page, 'Số S/N') })
        .getByRole('button'),
      'Tìm',
    );
    for (const [label, option] of [
      ['Loại máy', 'I60XL'],
      ['Dòng máy', 'VTM'],
      ['Trạng thái thiết bị', 'Đang sử dụng'],
      ['Trạng thái dịch vụ', 'Đang phục vụ'],
      ['Trạm', tree.level1.name],
      ['Khách hàng', customer.name],
      ['Chi nhánh', branch.name],
      ['Mức SLA', sla.name],
      ['Có mức SLA', 'Đã có mức SLA'],
      ['Cấu hình module', 'Đã có cấu hình module'],
    ] as const) {
      await pickOption(page, page, label, option);
    }
    const filter = {
      serial_no: codes.serial,
      terminal_no: codes.terminal,
      contract_no: codes.contract,
      equipment_type: 'I60XL',
      equipment_line: 'VTM',
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      station_id: String(tree.level1.id),
      customer_id: String(customer.id),
      branch_id: String(branch.id),
      sla_level_id: String(sla.id),
      has_sla: 'true',
      has_modules: 'true',
    };
    await expectText(page.getByTestId('equipment-total'), 'Tổng 51 thiết bị', 'Tổng khi đủ lọc');
    await afterEquipmentList(page, filter, 2, () =>
      clickSafely(button(page, 'Trang 2'), 'Trang 2'),
    );
    await expectCount(rows(page), 1, 'Số dòng của trang 2');
    const onPageTwo = await readEquipmentRowIds(page);
    await expectPath(page, '/thiet-bi');
    const state = await page.evaluate(() => JSON.stringify(window.history.state) ?? '');
    expectSafe(
      Object.values(codes).every((code) => !state.includes(code)),
      'Lịch sử không được chứa mã đang tìm',
    );

    const toAccount = async () => {
      await clickSafely(
        page.locator('nav').getByRole('link', { name: 'Tài khoản', exact: true }),
        'Tài khoản',
      );
      await expectPath(page, '/tai-khoan');
      await expectCount(rows(page), 0, 'Danh sách sau khi rời màn');
    };
    await toAccount();
    const beforeBack = sent.length;
    await page.goBack();
    await expectPath(page, '/thiet-bi');
    await expectEventually(
      () => Promise.resolve(sent.length > beforeBack),
      'Quay lại phải đọc danh sách',
    );
    expectSafe(
      sameParams(sent[beforeBack], listParams(filter, 2)),
      'GET đầu tiên sau Back phải ở trang 2 và đủ lọc',
    );
    await expectCount(rows(page), 1, 'Số dòng của trang 2 sau Back');
    expectExactIdSet(await readEquipmentRowIds(page), onPageTwo, 'Back về đúng trang 2');
    const readTexts = async () => {
      const values: string[] = [];
      for (const label of ['Số S/N', 'Terminal No.', 'Số hợp đồng']) {
        values.push(await readInputValue(textbox(page, label), label));
      }
      return values.join('|');
    };
    expectSafe(
      (await readTexts()) === `${codes.serial}|${codes.terminal}|${codes.contract}`,
      'Back về phải còn nội dung ba ô chữ',
    );

    const second = await createReadyUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.b.${suffix}`,
      full_name: `Điều Phối B ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.otherRoot.id],
      all_stations: false,
    });
    await toAccount();
    await clickSafely(
      page.getByRole('main').getByRole('button', { name: 'Đăng xuất', exact: true }),
      'Đăng xuất',
    );
    await expectPath(page, '/dang-nhap');
    await signInOnOpenPage(page, second);
    const beforeSecond = sent.length;
    await page.goBack();
    await expectPath(page, '/thiet-bi');
    await expectList(page, [outside.id], 'Danh sách của người mới');
    const ofSecond = sent.slice(beforeSecond);
    expectSafe(
      ofSecond.length > 0 && ofSecond.every((params) => sameParams(params, listParams({}, 1))),
      'Người mới phải bắt đầu ở trang 1 với bộ lọc mặc định',
    );
    expectSafe(
      (await readTexts()) === '||',
      'Người mới không được thấy nội dung cũ trong ba ô chữ',
    );
    await page.close();
  });

  test('12-E4: chỉ có equipment.view thì khóa ba ô, không gọi nguồn của ba ô, vi và en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const base = { customer_id: customer.id, branch_id: branch.id, station_id: tree.level1.id };
    const withSla = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: `CO-${suffix}`,
      sla_level_id: sla.id,
    });
    const withoutSla = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: `THIEU-${suffix}`,
    });

    const limited = await loginWithPermissions({ permissions: ['equipment.view'] });
    const page = await limited.context.newPage();
    const gets = trackGets(page);
    const texts = {
      vi: {
        locked: ['Khách hàng', 'Chi nhánh', 'Mức SLA'],
        needsCustomer: 'Thiếu quyền Xem khách hàng. Liên hệ quản trị viên để được cấp thêm.',
        needsSla:
          'Thiếu quyền Quản lý SLA và lịch làm việc. Liên hệ quản trị viên để được cấp thêm.',
        hasSla: ['Có mức SLA', 'Chưa có mức SLA'],
      },
      en: {
        locked: ['Customer', 'Branch', 'SLA level'],
        needsCustomer:
          'Missing permission View customers. Contact an administrator to request access.',
        needsSla:
          'Missing permission Manage SLA and working calendars. Contact an administrator to request access.',
        hasSla: ['SLA assigned', 'No SLA level'],
      },
    } as const;
    for (const language of ['vi', 'en'] as const) {
      const text = texts[language];
      await setLocale(apiCall, limited, language);
      await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
      await expectList(page, [withSla.id, withoutSla.id], `Danh sách (${language})`);
      for (const label of text.locked) {
        await expectState(combobox(page, label), 'disabled', `${label} (${language})`);
      }
      const main = page.getByRole('main');
      await expectCount(
        main.getByText(text.needsCustomer, { exact: true }),
        2,
        `Câu thiếu quyền xem khách hàng (${language})`,
      );
      await expectCount(
        main.getByText(text.needsSla, { exact: true }),
        1,
        `Câu thiếu quyền SLA (${language})`,
      );
      for (const name of [customer.name, branch.name, sla.name]) {
        await expectState(
          row(page, withSla.id).getByText(name, { exact: true }),
          'visible',
          `Tên trong dòng (${language})`,
        );
      }
      await pickOption(page, page, text.hasSla[0], text.hasSla[1]);
      await expectList(page, [withoutSla.id], `Lọc chưa có mức SLA (${language})`);
    }
    expectSafe(gets('/customers') === 0, 'Thiếu quyền thì không được gọi GET /customers');
    expectSafe(gets('/sla/levels') === 0, 'Thiếu quyền thì không được gọi GET /sla/levels');
    await page.close();
  });

  test('12-E5: lưu cột và lọc thì tải lại chỉ còn sáu lọc được phép lưu', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const seed = {
      customer_id: customer.id,
      station_id: tree.level1.id,
      equipment_type: 'I60XL',
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
    };
    const found = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `TIM-${suffix}`,
    });
    const alsoSaved = await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `KHAC-${suffix}`,
    });
    await createEquipmentViaApi(apiCall, adminSession, {
      ...seed,
      serial_no: `NGOAI-${suffix}`,
      equipment_status: 'SCRAPPED',
    });
    await importModulesViaApi(apiCall, adminSession, [found.serial_no, alsoSaved.serial_no]);

    const page = await adminSession.context.newPage();
    const sent = trackParams(page, '/equipment');
    await withLiveServers(() => openEquipmentPage(page));
    await fillField(page, 'Số S/N', `TIM-${suffix}`);
    await safely(() => textbox(page, 'Số S/N').press('Enter'), 'Không gửi được ô Số S/N');
    for (const [label, option] of [
      ['Trạm', tree.level1.name],
      ['Khách hàng', customer.name],
      ['Loại máy', 'I60XL'],
      ['Dòng máy', 'VTM'],
      ['Trạng thái thiết bị', 'Đang sử dụng'],
      ['Trạng thái dịch vụ', 'Đang phục vụ'],
      ['Có mức SLA', 'Chưa có mức SLA'],
      ['Cấu hình module', 'Đã có cấu hình module'],
    ] as const) {
      await pickOption(page, page, label, option);
    }
    await expectList(page, [found.id], 'Đủ lọc trước khi lưu');
    const dialog = await openDialogBy(page, button(page, 'Cột hiển thị'), 'Cột hiển thị');
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: 'Số hợp đồng', exact: true }),
      false,
      'Cột Số hợp đồng',
    );
    await clickSafely(dialog.getByRole('button', { name: 'Lưu tùy chọn', exact: true }), 'Lưu');
    await expectState(dialog, 'hidden', 'Hộp cột');

    const res = await apiCall(adminSession, 'GET', '/me/preferences?screen_code=EQ-01');
    expect(res.status()).toBe(200);
    const stored = await readJson<UserPreferenceDto>(res, 'GET /me/preferences');
    expectExactIdSet(
      stored.columns_json ?? [],
      [
        'terminal_no',
        'equipment_type',
        'equipment_line',
        'model',
        'customer',
        'branch',
        'station',
        'equipment_status',
        'service_status',
        'sla_level',
        'module_count',
        'warranty_end',
        'updated_at',
      ],
      'Cột đã lưu',
    );
    const filters = stored.filters_json ?? {};
    const expectedFilters: Record<string, unknown> = {
      equipment_type: 'I60XL',
      equipment_line: 'VTM',
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      has_sla: false,
      has_modules: true,
    };
    expectSafe(
      Object.keys(filters).length === 6 &&
        Object.keys(expectedFilters).every((key) => filters[key] === expectedFilters[key]),
      'Chỉ được lưu đúng sáu lọc, không có mã đang tìm hay ID',
    );

    const beforeReload = sent.length;
    await withLiveServers(() => page.reload());
    await expectList(page, [found.id, alsoSaved.id], 'Danh sách sau khi tải lại');
    expectSafe(
      sameParams(
        sent[beforeReload],
        listParams(
          {
            equipment_type: 'I60XL',
            equipment_line: 'VTM',
            equipment_status: 'IN_USE',
            service_status: 'IN_SERVICE',
            has_sla: 'false',
            has_modules: 'true',
          },
          1,
        ),
      ),
      'GET đầu tiên sau khi tải lại chỉ được có sáu lọc đã lưu',
    );
    expectSafe(
      (await readInputValue(textbox(page, 'Số S/N'), 'Số S/N')) === '',
      'Mã đang tìm không được lưu',
    );
    const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
    await expectCount(header('Terminal No.'), 1, 'Cột còn hiện');
    await expectCount(header('Số hợp đồng'), 0, 'Cột đã ẩn');
    await page.close();
  });

  test('12-E6 [Hồi quy]: chỉ phiên WEB có quyền xem giá nhận khóa giá, tra mã thì không ai nhận', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `GIA-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
      equipment_status: 'IN_USE',
      list_price: 1000,
    });
    const sessions = [
      {
        label: 'WEB có quyền xem giá',
        session: await loginWithPermissions({
          permissions: ['equipment.view', 'equipment.view_sensitive'],
          clientType: 'WEB',
        }),
        seesPrice: true,
      },
      {
        label: 'WEB thiếu quyền xem giá',
        session: await loginWithPermissions({ permissions: ['equipment.view'], clientType: 'WEB' }),
        seesPrice: false,
      },
      {
        label: 'APP có quyền xem giá',
        session: await loginWithPermissions({
          permissions: ['equipment.view', 'equipment.view_sensitive'],
          clientType: 'APP',
        }),
        seesPrice: false,
      },
    ];
    for (const { label, session, seesPrice } of sessions) {
      const { items } = await listEquipmentViaApi(apiCall, session, {}, 1);
      expectExactIdSet(idsOf(items), [machine.id], `${label}: danh sách`);
      const listed = items[0]!;
      expectSafe(
        PRICE_KEYS.every((key) => Object.hasOwn(listed, key) === seesPrice),
        'Danh sách sai khóa giá theo quyền và loại ứng dụng',
      );
      expectSafe(!Object.hasOwn(listed, 'bios_password'), 'Danh sách lộ mật khẩu BIOS');

      const lookup = await lookupViaApi(apiCall, session, 1, machine.serial_no);
      expectExactIdSet(
        lookup.items.map(({ equipment_id }) => equipment_id),
        [machine.id],
        `${label}: tra mã`,
      );
      expectSafe(
        [...PRICE_KEYS, ...BIOS_KEYS].every((key) => !Object.hasOwn(lookup.items[0]!, key)),
        'Tra mã không được có khóa giá hay BIOS',
      );
    }
  });

  test('12-E7: tra đúng một mã, gửi bằng nút và phím Enter, đủ bốn kết quả, theo phạm vi trạm', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const one = await createCustomer(apiCall, adminSession, `Khách Một ${suffix}`);
    const two = await createCustomer(apiCall, adminSession, `Khách Hai ${suffix}`);
    const inA = { customer_id: one.id, station_id: tree.level1.id, equipment_status: 'IN_USE' };
    const inB = { customer_id: two.id, station_id: tree.otherRoot.id, equipment_status: 'IN_USE' };
    const create = (seed: Parameters<typeof createEquipmentViaApi>[2]) =>
      createEquipmentViaApi(apiCall, adminSession, seed);
    const padded = await create({ ...inA, serial_no: `00123${suffix}` });
    const plain = await create({ ...inA, serial_no: `123${suffix}` });
    const stopped = await create({
      ...inA,
      serial_no: `NGUNG-${suffix}`,
      equipment_status: 'SUSPENDED_SERVICE',
    });
    const sameTerminal = `CHUNG-${suffix}`;
    const twins = [
      await create({ ...inA, serial_no: `DOI1-${suffix}`, terminal_no: sameTerminal }),
      await create({
        ...inA,
        serial_no: `DOI2-${suffix}`,
        terminal_no: sameTerminal,
        customer_id: two.id,
      }),
    ];
    const crossTerminal = `CHEO-${suffix}`;
    const crossA = await create({
      ...inA,
      serial_no: `CHEOA-${suffix}`,
      terminal_no: crossTerminal,
    });
    const crossB = await create({
      ...inB,
      serial_no: `CHEOB-${suffix}`,
      terminal_no: crossTerminal,
    });

    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `dieuphoi.tra.${suffix}`,
      full_name: `Điều Phối Tra ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level1.id],
      all_stations: false,
    });
    try {
      const page = await coord.session.context.newPage();
      const lookups = trackParams(page, '/equipment/lookup');
      const lists = trackParams(page, '/equipment');
      await withLiveServers(() => openEquipmentPage(page));

      await lookUp(page, padded.serial_no);
      await expectLookup(page, 'TIM_THAY', FOUND, [padded.id], 'Mã có số 0 đầu');
      expectSafe(lookups.length === 1, 'Bấm nút một lần chỉ được gửi một GET');

      const listsBefore = lists.length;
      expectSafe(listsBefore > 0, 'Màn phải đã đọc danh sách trước khi bấm Enter');
      await lookUp(page, plain.serial_no, { submit: 'enter' });
      await expectLookup(page, 'TIM_THAY', FOUND, [plain.id], 'Mã không có số 0 đầu, phím Enter');
      expectSafe(lookups.length === 2, 'Bấm Enter một lần chỉ được gửi một GET');
      expectSafe(lists.length === listsBefore, 'Bấm Enter ở ô mã không được đọc lại danh sách');
      expectSafe(
        lookups[0]?.['code'] === padded.serial_no && lookups[1]?.['code'] === plain.serial_no,
        'Mã phải được gửi nguyên văn',
      );
      await expectPath(page, '/thiet-bi');

      await lookUp(page, `  ${padded.serial_no}  `, { submit: 'enter' });
      await expectLookup(page, 'TIM_THAY', FOUND, [padded.id], 'Mã có khoảng trắng biên');

      await lookUp(page, stopped.serial_no);
      await expectLookup(
        page,
        'KHONG_CON_SU_DUNG',
        'Máy này không ở trạng thái đang sử dụng: Tạm ngừng dịch vụ.',
        [stopped.id],
        'Máy tạm ngừng',
      );

      await lookUp(page, crossB.serial_no);
      await expectLookup(page, 'KHONG_TIM_THAY', NOT_FOUND, [], 'Máy ở trạm ngoài phạm vi');

      await lookUp(page, sameTerminal, { type: 'Terminal No.' });
      await expectLookup(page, 'NHIEU_KET_QUA', MANY_FOUND, idsOf(twins), 'Hai máy cùng mã');
      expectSafe(lookups.at(-1)?.['no_type'] === '2', 'Phải tra theo Terminal No.');

      await lookUp(page, crossTerminal);
      await expectLookup(page, 'TIM_THAY', FOUND, [crossA.id], 'Mã trùng với máy ngoài phạm vi');
      await page.close();
    } finally {
      await coord.close();
    }

    // Đối chiếu: cùng mã đó, người thấy mọi trạm phải ra hai máy.
    const everywhere = await lookupViaApi(apiCall, adminSession, 2, crossTerminal);
    expectSafe(everywhere.result === 'NHIEU_KET_QUA', 'ADMIN phải thấy hai máy cùng mã');
    expectExactIdSet(
      everywhere.items.map(({ equipment_id }) => equipment_id),
      [crossA.id, crossB.id],
      'ADMIN tra mã trùng',
    );
  });

  test('12-E8 [Bố cục]: trang, hộp cột, từng kết quả tra và danh sách tên dài ở bốn khổ', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const createStation = (name: string) =>
      createStationViaApi(apiCall, adminSession, {
        parent_id: null,
        name,
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      });
    const longStation = await createStation(`Tram${suffix}${'T'.repeat(40)}`);
    const station = await createStation(`Trạm ${suffix}`);
    const long = await createCustomer(apiCall, adminSession, `Dai${suffix}${'N'.repeat(150)}`);
    const branch = await createBranch(apiCall, adminSession, long.id, 'M'.repeat(150));
    const regular = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const sharedTerminal = `T${suffix}${'8'.repeat(70)}`;
    // Danh sách xếp theo S/N, nên tiền tố A đưa hai máy tên dài lên đầu trang 1.
    const longSeed = {
      customer_id: long.id,
      branch_id: branch.id,
      station_id: longStation.id,
      terminal_no: sharedTerminal,
      contract_no: 'H'.repeat(90),
    };
    const inUse = await createEquipmentViaApi(apiCall, adminSession, {
      ...longSeed,
      serial_no: `A1${suffix}${'7'.repeat(80)}`,
      equipment_status: 'IN_USE',
    });
    const noStatus = await createEquipmentViaApi(apiCall, adminSession, {
      ...longSeed,
      serial_no: `A2${suffix}${'7'.repeat(80)}`,
    });
    for (let index = 0; index < 50; index += 1) {
      await createEquipmentViaApi(apiCall, adminSession, {
        serial_no: `M${String(index).padStart(3, '0')}-${suffix}`,
        customer_id: regular.id,
        station_id: station.id,
      });
    }

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentPage(page));
    const main = page.getByRole('main');
    const scrollInto = async (locator: PwLocator, label: string) => {
      await scrollSafely(locator, label);
      await inViewportSafely(page, locator, label);
    };
    /** Ô bảng cuối trên máy tính; trên điện thoại là giá trị dưới nhãn của trường cuối trong thẻ. */
    const scrollToLastValue = async (
      record: PwLocator,
      lastOnMobile: { field: string; value: string } | null,
      label: string,
    ) => {
      if (lastOnMobile === null) {
        await scrollInto(record.locator('td').last(), label);
        return;
      }
      const value = record
        .getByText(lastOnMobile.field, { exact: true })
        .locator('xpath=following-sibling::*[1]');
      await expectText(value, lastOnMobile.value, label);
      await scrollInto(value, label);
    };

    for (const { width, height, mobile } of VIEWPORTS) {
      const size = `${width}x${height}`;
      await setViewportAndWaitLayout(page, width, height);
      await openEquipmentPage(page);
      await expectState(row(page, inUse.id), 'visible', `Dòng tên dài ${size}`);
      await expectNoOverflowInPageAndDialogs(page);
      await scrollToLastValue(
        rows(page).last(),
        mobile ? { field: 'Hết bảo hành', value: '—' } : null,
        `Ô cuối của danh sách ${size}`,
      );
      await scrollInto(button(page, 'Trang 2'), `Nút Trang 2 ${size}`);
      await expectNoOverflowInPageAndDialogs(page);
      if (mobile) {
        expectSafe(
          await fitsWidth(row(page, inUse.id), 'Dòng tên dài'),
          'Tên dài phải xuống dòng trong thẻ',
        );
        await touchTargetsSafely(main, `EQ-01 ${size}`);
        await expectMobileInputFont(main);
      }

      const dialog = await openDialogBy(page, button(page, 'Cột hiển thị'), 'Cột hiển thị');
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(dialog.getByText('Cập nhật lúc', { exact: true }), `Cột cuối ${size}`);
      await scrollInto(
        dialog.getByRole('button', { name: 'Lưu tùy chọn', exact: true }),
        `Nút Lưu tùy chọn ${size}`,
      );
      if (mobile) {
        await touchTargetsSafely(dialog, `Hộp cột ${size}`);
      }
      await clickSafely(dialog.getByRole('button', { name: 'Đóng', exact: true }), 'Đóng');
      await expectState(dialog, 'hidden', 'Hộp cột');

      for (const { code, type, result, sentence, ids } of [
        {
          code: inUse.serial_no,
          type: 'S/N',
          result: 'TIM_THAY',
          sentence: FOUND,
          ids: [inUse.id],
        },
        {
          code: noStatus.serial_no,
          type: 'S/N',
          result: 'KHONG_CON_SU_DUNG',
          sentence: 'Máy này không ở trạng thái đang sử dụng: chưa khai trạng thái.',
          ids: [noStatus.id],
        },
        {
          code: sharedTerminal,
          type: 'Terminal No.',
          result: 'NHIEU_KET_QUA',
          sentence: MANY_FOUND,
          ids: [inUse.id, noStatus.id],
        },
        {
          code: `KHONGCO${suffix}`,
          type: 'S/N',
          result: 'KHONG_TIM_THAY',
          sentence: NOT_FOUND,
          ids: [],
        },
      ] as const) {
        const label = `${result} ${size}`;
        await lookUp(page, code, { type });
        await expectLookup(page, result, sentence, ids, label);
        await expectNoOverflowInPageAndDialogs(page);
        const items = page.locator('[data-testid^="lookup-item-"]');
        if (ids.length === 0) {
          await scrollInto(
            page.getByTestId('lookup-result').getByText(sentence, { exact: true }),
            `Câu báo của ${label}`,
          );
        } else {
          await scrollToLastValue(
            items.last(),
            mobile ? { field: 'Mức SLA', value: 'Chưa có mức SLA' } : null,
            `Ô cuối của ${label}`,
          );
        }
        if (mobile) {
          for (const id of ids) {
            expectSafe(
              await fitsWidth(page.getByTestId(`lookup-item-${id}`), 'Thẻ kết quả'),
              'Tên dài phải xuống dòng trong thẻ kết quả tra',
            );
          }
          await touchTargetsSafely(main, label);
        }
      }
    }
    await page.close();
  });

  test('12-E8 [Bố cục]: vi và en ở hai khổ, bộ lọc đang lọc, thiếu mức SLA, bốn kết quả, ô bị khóa', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const [sla] = await readSlaLevels(apiCall, adminSession);
    const one = await createCustomer(apiCall, adminSession, 'Ngân hàng Mẫu A');
    const two = await createCustomer(apiCall, adminSession, 'Ngân hàng Mẫu B');
    const branch = await createBranch(apiCall, adminSession, one.id, 'Chi nhánh Mẫu 1');
    const base = {
      customer_id: one.id,
      branch_id: branch.id,
      station_id: tree.level1.id,
      equipment_type: 'I60XL',
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
    };
    const withSla = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: '00012345',
      terminal_no: 'MAU-0001',
      sla_level_id: sla.id,
      contract_no: 'HD-MAU-01',
    });
    const withoutSla = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: '00012346',
      terminal_no: 'MAU-0002',
      equipment_type: 'H68VL',
    });
    const stopped = await createEquipmentViaApi(apiCall, adminSession, {
      ...base,
      serial_no: '00012347',
      terminal_no: 'MAU-0002',
      customer_id: two.id,
      branch_id: null,
      equipment_status: 'SUSPENDED_SERVICE',
      equipment_type: 'CDMP5500',
    });
    const limited = await loginWithPermissions({ permissions: ['equipment.view'] });
    const texts = {
      vi: {
        line: 'Dòng máy',
        hasSla: ['Có mức SLA', 'Chưa có mức SLA'],
        code: 'Mã thiết bị',
        submit: 'Tra mã',
        noSla: 'Chưa có mức SLA',
        locked: 'Mức SLA',
        found: FOUND,
        notInUse: 'Máy này không ở trạng thái đang sử dụng: Tạm ngừng dịch vụ.',
        many: MANY_FOUND,
        notFound: NOT_FOUND,
      },
      en: {
        line: 'Machine line',
        hasSla: ['SLA assigned', 'No SLA level'],
        code: 'Equipment code',
        submit: 'Look up',
        noSla: 'No SLA level',
        locked: 'SLA level',
        found: 'Found a machine in use.',
        notInUse: 'This machine is not in use: Suspended Service.',
        many: 'Several machines share this code.',
        notFound: 'No machine with this code was found within your stations.',
      },
    } as const;
    const page = await adminSession.context.newPage();
    const limitedPage = await limited.context.newPage();
    for (const language of ['vi', 'en'] as const) {
      const text = texts[language];
      await setLocale(apiCall, adminSession, language);
      await setLocale(apiCall, limited, language);
      for (const { width, height, mobile } of [VIEWPORTS[0], VIEWPORTS[2]]) {
        const shoot = async (target: PwPage, name: string) => {
          await expectNoOverflowInPageAndDialogs(target);
          await maybeCaptureScreenshot(target, `${name}-${language}-${width}x${height}.png`);
        };
        await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
        await setViewportAndWaitLayout(page, width, height);
        await expectList(page, [withSla.id, withoutSla.id, stopped.id], 'Danh sách mẫu');
        const missing = row(page, withoutSla.id).getByText(text.noSla, { exact: true });
        await scrollSafely(missing, 'Ô chưa có mức SLA');
        await inViewportSafely(page, missing, 'Ô chưa có mức SLA');
        await shoot(page, 'eq01-thieu-muc-sla');

        await pickOption(page, page, text.line, 'VTM');
        await pickOption(page, page, text.hasSla[0], text.hasSla[1]);
        await expectList(page, [withoutSla.id], 'Danh sách có lọc');
        // Điện thoại xếp ô lọc một cột, nên bắt đầu từ ô "Có mức SLA" mới thấy cả lọc lẫn kết quả.
        const slaFilter = combobox(page, text.hasSla[0]);
        await frameFrom(page, mobile ? slaFilter : combobox(page, text.line), 'Bộ lọc');
        expectSafe(
          (await readInputValue(slaFilter, 'Ô Có mức SLA')) === text.hasSla[1],
          'Ô Có mức SLA phải hiện giá trị đang lọc',
        );
        await inViewportSafely(page, slaFilter, 'Ô Có mức SLA đang lọc');
        await inViewportSafely(page, page.getByTestId('equipment-total'), 'Tổng sau khi lọc');
        await inViewportSafely(
          page,
          row(page, withoutSla.id).getByText(withoutSla.serial_no, { exact: true }),
          'Máy khớp bộ lọc',
        );
        await shoot(page, 'eq01-bo-loc');

        for (const { name, code, type, result, sentence, ids } of [
          {
            name: 'tim-thay',
            code: withSla.serial_no,
            type: 'S/N',
            result: 'TIM_THAY',
            sentence: text.found,
            ids: [withSla.id],
          },
          {
            name: 'khong-con-su-dung',
            code: stopped.serial_no,
            type: 'S/N',
            result: 'KHONG_CON_SU_DUNG',
            sentence: text.notInUse,
            ids: [stopped.id],
          },
          {
            name: 'nhieu-ket-qua',
            code: 'MAU-0002',
            type: 'Terminal No.',
            result: 'NHIEU_KET_QUA',
            sentence: text.many,
            ids: [withoutSla.id, stopped.id],
          },
          {
            name: 'khong-tim-thay',
            code: 'KHONG-CO',
            type: 'S/N',
            result: 'KHONG_TIM_THAY',
            sentence: text.notFound,
            ids: [],
          },
        ] as const) {
          await clickSafely(
            page.getByRole('radiogroup').getByText(type, { exact: true }),
            `Loại mã ${type}`,
          );
          await fillField(page, text.code, code);
          await clickSafely(button(page, text.submit), 'Tra mã');
          await expectLookup(page, result, sentence, ids, `${result} (${language})`);
          await frameFrom(page, page.getByRole('radiogroup'), 'Khối tra nhanh');
          await inViewportSafely(
            page,
            page.getByTestId('lookup-result').getByText(sentence, { exact: true }),
            'Câu báo kết quả tra',
          );
          await expectCodeTypeSettled(page, type);
          await shoot(page, `eq01-tra-${name}`);
        }

        await withLiveServers(() => limitedPage.goto('/thiet-bi').then(() => undefined));
        await setViewportAndWaitLayout(limitedPage, width, height);
        await expectCount(rows(limitedPage), 3, 'Danh sách của người thiếu quyền');
        const locked = combobox(limitedPage, text.locked);
        await expectState(locked, 'disabled', 'Ô Mức SLA');
        await scrollSafely(locked, 'Ô Mức SLA');
        if (mobile) {
          await touchTargetsSafely(limitedPage.getByRole('main'), 'EQ-01 thiếu quyền');
        }
        await shoot(limitedPage, 'eq01-thieu-quyen');
      }
    }
    await page.close();
    await limitedPage.close();
  });

  test('B-01: thân JSON hỏng thì lỗi của trợ giúp chỉ có câu cố định, không lộ nội dung', async ({
    adminSession,
    loginSession,
    request,
  }) => {
    const canary = 'BIMATGIA';
    const server = createServer((req, res) => {
      res.writeHead(Number(req.url?.slice(1)), { 'Content-Type': 'application/json' });
      res.end(`${canary}{"temp_password":"${canary}"`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const broken = (status: number) => request.get(`http://127.0.0.1:${port}/${status}`);
    /** Mọi thứ báo cáo có thể in ra từ lỗi. */
    const errorOf = async (action: () => Promise<unknown>) => {
      try {
        await action();
      } catch (err) {
        return err as Error;
      }
      throw new Error('Thân JSON hỏng thì phải báo lỗi');
    };
    try {
      const raw = await errorOf(async () => (await broken(200)).json());
      expectSafe(
        raw.message.includes(canary),
        'Lỗi gốc phải kèm nội dung thô, nếu không ca vô nghĩa',
      );

      const user = {
        username: 'b01',
        full_name: 'B-01',
        role_codes: [],
        station_ids: [],
        all_stations: true,
      };
      // Đứng thay cho context, để phản hồi hỏng đi đúng qua fixture đăng nhập thật.
      const context = { request: { fetch: () => broken(200) } } as unknown as BrowserContext;
      for (const [action, label] of [
        [async () => readJson(await broken(200), 'GET /me'), 'GET /me'],
        [() => createUserViaApi(() => broken(201), adminSession, user), 'POST /users'],
        [
          () => loginSession(context, { username: 'b01', password: 'khong-dung' }),
          'POST /auth/login',
        ],
      ] as const) {
        const error = await errorOf(action);
        expectSafe(
          error.message === `Không đọc được phản hồi: ${label}`,
          'Thông báo của trợ giúp phải là câu cố định',
        );
        expectSafe(
          error.cause === undefined && !(error.stack ?? '').includes(canary),
          'Lỗi của trợ giúp không được giữ lỗi gốc hay nội dung thô',
        );
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
