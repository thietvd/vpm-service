import type { Permission } from '@vpm/shared';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  cell,
  control,
  currentPage,
  describedBy,
  equipmentSession,
  FIRST_PAGE,
  LIST_KEY,
  makeEquipment,
  many,
  ME_ID,
  mockEquipmentApi,
  NOT_HANDLED,
  openPage,
  optionLabels,
  pageShows,
  pick,
  queryIs,
  range,
  refetchInBackground,
  renderEquipment,
  rowIds,
  settle,
  setupEquipmentTests,
  submitText,
  typeText,
  waitForRows,
} from '../../../test/helpers/equipment';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';

const TEXT_LABELS = ['Số S/N', 'Terminal No.', 'Số hợp đồng'];
const textValues = () => TEXT_LABELS.map((label) => control(label).value).join('|');

/** Đặt đủ 13 lọc bằng thao tác trên màn. Máy mặc định khớp mọi lọc khi `hasSla` là "Đã có mức SLA". */
async function applyAllFilters(hasSla: 'Đã có mức SLA' | 'Chưa có mức SLA'): Promise<void> {
  typeText('Số S/N', 'SN');
  typeText('Terminal No.', '00101');
  typeText('Số hợp đồng', 'HD-0101');
  submitText();
  await pick('Loại máy', 'Máy I60XL');
  await pick('Dòng máy', 'Dòng VTM');
  await pick('Trạng thái thiết bị', 'Đang sử dụng');
  await pick('Trạng thái dịch vụ', 'Đang phục vụ');
  await pick('Trạm', 'Trạm Cha');
  await pick('Khách hàng', 'Khách Hai Mươi');
  await pick('Chi nhánh', 'Nhánh Một');
  await pick('Mức SLA', 'Mức Bốn');
  await pick('Có mức SLA', hasSla);
  await pick('Cấu hình module', 'Đã có cấu hình module');
}
const ALL_FILTERS = {
  serial_no: 'SN',
  terminal_no: '00101',
  contract_no: 'HD-0101',
  equipment_type: 'I60XL',
  equipment_line: 'VTM',
  equipment_status: 'IN_USE',
  service_status: 'IN_SERVICE',
  station_id: 1,
  customer_id: 20,
  branch_id: 31,
  sla_level_id: 4,
  has_modules: true,
};

describe('EQ-01 EquipmentListPage', () => {
  setupEquipmentTests();

  it.each([
    ['có equipment.view', ['equipment.view'] as Permission[], true],
    ['thiếu equipment.view', ['customer.view', 'sla.manage'] as Permission[], false],
  ] as const)('12-1: người %s vào /thiet-bi và thấy menu đúng quyền', (_label, permissions, ok) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expect(canEnter('/thiet-bi', me, managementRoutes)).toBe(ok);
    const item = buildManagementNavItems(managementRoutes).find(
      (candidate) => candidate.path === '/thiet-bi',
    );
    expectSafe(
      item !== undefined && item.order === 20 && hasRouteAccess(me, item.access) === ok,
      'Mục menu phải ở thứ tự 20 và theo quyền vào trang',
    );
  });

  const typeAndSearch = (label: string) => () => {
    typeText(label, '00099');
    submitText();
    return Promise.resolve();
  };
  it.each([
    ['serial_no', '00099', typeAndSearch('Số S/N')],
    ['terminal_no', '00099', typeAndSearch('Terminal No.')],
    ['contract_no', '00099', typeAndSearch('Số hợp đồng')],
    ['equipment_type', 'I60XL', () => pick('Loại máy', 'Máy I60XL')],
    ['equipment_line', 'VTM', () => pick('Dòng máy', 'Dòng VTM')],
    ['equipment_status', 'IN_USE', () => pick('Trạng thái thiết bị', 'Đang sử dụng')],
    ['service_status', 'IN_SERVICE', () => pick('Trạng thái dịch vụ', 'Đang phục vụ')],
    ['station_id', 1, () => pick('Trạm', 'Trạm Cha')],
    ['customer_id', 20, () => pick('Khách hàng', 'Khách Hai Mươi')],
    ['sla_level_id', 4, () => pick('Mức SLA', 'Mức Bốn')],
    ['has_sla', false, () => pick('Có mức SLA', 'Chưa có mức SLA')],
    ['has_modules', false, () => pick('Cấu hình module', 'Chưa có cấu hình module')],
  ] as const)(
    '12-2: lọc %s thì GET kế tiếp chỉ thêm đúng khóa đó',
    async (key, value, applyFilter) => {
      const { gets } = mockEquipmentApi();
      renderEquipment();
      await waitForRows([101]);
      expectSafe(queryIs(gets('/equipment').at(-1)?.query, FIRST_PAGE), 'Ban đầu không lọc gì');
      const before = gets('/equipment').length;
      await applyFilter();
      await waitForSafe(() => gets('/equipment').length > before, 'Phải gửi GET mới');
      expectSafe(
        queryIs(gets('/equipment')[before]?.query, { ...FIRST_PAGE, [key]: value }),
        'GET kế tiếp phải thêm đúng một khóa, đúng giá trị',
      );
    },
  );

  it('12-2: lọc branch_id khi đã chọn khách thì GET kế tiếp chỉ thêm đúng khóa đó', async () => {
    const { gets } = mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    await pick('Khách hàng', 'Khách Hai Mươi');
    await waitForSafe(
      () => queryIs(gets('/equipment').at(-1)?.query, { ...FIRST_PAGE, customer_id: 20 }),
      'Phải lọc theo khách trước',
    );
    const before = gets('/equipment').length;
    await pick('Chi nhánh', 'Nhánh Một');
    await waitForSafe(() => gets('/equipment').length > before, 'Phải gửi GET mới');
    expectSafe(
      queryIs(gets('/equipment')[before]?.query, { ...FIRST_PAGE, customer_id: 20, branch_id: 31 }),
      'GET kế tiếp phải thêm đúng chi nhánh',
    );
  });

  it('12-2: ô trạm nói rõ gồm cả trạm con, cháu, theo vi và en', async () => {
    mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    expectSafe(
      describedBy('Trạm').includes('Gồm cả máy ở các trạm con, cháu của trạm đã chọn.'),
      'Ô trạm phải có câu giải thích tiếng Việt',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      describedBy('Station').includes('Includes machines at all stations under the selected one.'),
      'Ô trạm phải có câu giải thích tiếng Anh',
    );
  });

  it('12-3: từ trang 2 đổi hai lọc liên tiếp thì luôn đọc trang 1 với lọc mới', async () => {
    const { gets } = mockEquipmentApi({ equipment: many() });
    renderEquipment();
    await openPage(2);
    await waitForRows(range(151, 200));
    await pick('Dòng máy', 'Dòng VTM');
    await pick('Có mức SLA', 'Chưa có mức SLA');
    await waitForSafe(
      () => gets('/equipment').some(({ query }) => query['has_sla'] === false),
      'Phải đọc với lọc thứ hai',
    );
    expectSafe(
      gets('/equipment').every(
        ({ query }) => query['equipment_line'] === undefined || query['page'] === 1,
      ),
      'Không GET nào vừa có lọc mới vừa ở trang 2',
    );
    expectSafe(
      queryIs(gets('/equipment').at(-1)?.query, {
        ...FIRST_PAGE,
        equipment_line: 'VTM',
        has_sla: false,
      }),
      'GET cuối phải có cả hai lọc ở trang 1',
    );
  });

  it('12-4: chữ chưa bấm Tìm không vào GET khi đổi ô chọn, và vẫn còn trong ô', async () => {
    const { gets } = mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    typeText('Số S/N', '00099');
    await pick('Trạng thái thiết bị', 'Đang sử dụng');
    await waitForSafe(
      () => gets('/equipment').at(-1)?.query['equipment_status'] === 'IN_USE',
      'Phải lọc theo trạng thái',
    );
    expectSafe(
      gets('/equipment').every(({ query }) => query['serial_no'] === undefined),
      'Chữ nháp không được gửi',
    );
    expectSafe(control('Số S/N').value === '00099', 'Chữ nháp phải còn trong ô');
  });

  it('12-4: bấm Tìm thì chữ nháp vào GET cùng lọc đang có', async () => {
    const { gets } = mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    typeText('Số S/N', '  00099 ');
    await pick('Trạng thái thiết bị', 'Đang sử dụng');
    submitText();
    await waitForSafe(
      () =>
        queryIs(gets('/equipment').at(-1)?.query, {
          ...FIRST_PAGE,
          equipment_status: 'IN_USE',
          serial_no: '00099',
        }),
      'Bấm Tìm phải gửi chữ đã cắt khoảng trắng cùng lọc trạng thái',
    );
  });

  it('12-5: đổi khách thì bỏ chi nhánh cũ, đúng một GET mới, ô chi nhánh theo khách mới', async () => {
    const { gets } = mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    await pick('Khách hàng', 'Khách Hai Mươi');
    await pick('Chi nhánh', 'Nhánh Một');
    await waitForSafe(
      () => gets('/equipment').at(-1)?.query['branch_id'] === 31,
      'Phải lọc theo chi nhánh',
    );
    await waitForRows([101]);
    const before = gets('/equipment').length;
    await pick('Khách hàng', 'Khách Hai Mốt');
    await waitForSafe(() => !control('Chi nhánh').disabled, 'Ô chi nhánh phải nạp xong');
    await settle();
    expectSafe(gets('/equipment').length === before + 1, 'Đổi khách chỉ được gửi một GET');
    expectSafe(
      queryIs(gets('/equipment').at(-1)?.query, { ...FIRST_PAGE, customer_id: 21 }),
      'GET phải theo khách mới, không còn chi nhánh',
    );
    fireEvent.click(control('Chi nhánh'));
    expectExactIdSet(
      optionLabels('Chi nhánh'),
      ['Tất cả', 'Nhánh B'],
      'Lựa chọn chi nhánh của khách mới',
      { ordered: true },
    );
  });

  describe('thiếu customer.view và sla.manage', () => {
    const CUSTOMER_VI = 'Thiếu quyền Xem khách hàng.';
    const CUSTOMER_EN = 'Missing permission View customers.';

    /** Bản nhớ của màn có sẵn lọc khách, như khi quyền vừa bị bớt. */
    async function renderLimited(remembered: boolean) {
      const api = mockEquipmentApi();
      const queryClient = createTestQueryClient();
      if (remembered) {
        queryClient.setQueryData(['preferences', 'view', ME_ID, 0, 'EQ-01', 'default'], {
          customer_id: 20,
          ...FIRST_PAGE,
        });
      }
      renderEquipment({ session: equipmentSession(['equipment.view']), queryClient });
      await waitForRows([101]);
      return api;
    }

    it('12-6: không GET khách hàng, chi nhánh hay mức SLA', async () => {
      const { requests } = await renderLimited(true);
      await settle();
      expectSafe(
        requests.every(({ path }) => !path.startsWith('/customers') && path !== '/sla/levels'),
        'Thiếu quyền thì không được đọc nguồn đó',
      );
    });

    it('12-6: ba ô khóa và nêu đúng quyền thiếu, theo vi và en', async () => {
      await renderLimited(true);
      const locked = (label: string, text: string) =>
        control(label).disabled && describedBy(label).includes(text);
      expectSafe(locked('Khách hàng', CUSTOMER_VI), 'Ô khách hàng phải khóa và nêu quyền');
      expectSafe(locked('Chi nhánh', CUSTOMER_VI), 'Ô chi nhánh phải khóa và nêu quyền');
      expectSafe(
        locked('Mức SLA', 'Thiếu quyền Quản lý SLA và lịch làm việc.'),
        'Ô mức SLA phải khóa và nêu quyền',
      );
      await act(() => i18n.changeLanguage('en'));
      expectSafe(locked('Customer', CUSTOMER_EN), 'Ô khách hàng phải nêu quyền bằng tiếng Anh');
      expectSafe(locked('Branch', CUSTOMER_EN), 'Ô chi nhánh phải nêu quyền bằng tiếng Anh');
      expectSafe(
        locked('SLA level', 'Missing permission Manage SLA and working calendars.'),
        'Ô mức SLA phải nêu quyền bằng tiếng Anh',
      );
    });

    it('12-6: bảng vẫn hiện tên khách hàng, chi nhánh và mức SLA', async () => {
      await renderLimited(true);
      expectSafe(cell(101, 'Khách hàng') === 'Khách Hai Mươi', 'Phải hiện tên khách hàng');
      expectSafe(cell(101, 'Chi nhánh') === 'Nhánh Một', 'Phải hiện tên chi nhánh');
      expectSafe(cell(101, 'Mức SLA') === 'Mức Bốn', 'Phải hiện tên mức SLA');
    });

    it('12-6: lọc có mức SLA vẫn chạy và giữ khách đang lọc', async () => {
      const { gets } = await renderLimited(true);
      await pick('Có mức SLA', 'Đã có mức SLA');
      await waitForSafe(
        () =>
          queryIs(gets('/equipment').at(-1)?.query, {
            ...FIRST_PAGE,
            customer_id: 20,
            has_sla: true,
          }),
        'GET phải có lọc mới và giữ khách đang lọc',
      );
    });

    it('12-6: chưa lọc khách thì ô chi nhánh nêu thiếu quyền, không bảo chọn khách', async () => {
      await renderLimited(false);
      expectSafe(control('Chi nhánh').disabled, 'Ô chi nhánh phải khóa');
      expectSafe(describedBy('Chi nhánh').includes(CUSTOMER_VI), 'Phải nêu quyền còn thiếu');
      expectSafe(!pageShows('Chọn khách hàng trước.'), 'Không được bảo chọn khách hàng');
    });
  });

  it('12-6: đủ quyền mà chưa chọn khách thì ô chi nhánh khóa và bảo chọn khách, theo vi và en', async () => {
    mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    expectSafe(
      control('Chi nhánh').disabled && describedBy('Chi nhánh').includes('Chọn khách hàng trước.'),
      'Ô chi nhánh phải khóa và bảo chọn khách',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      describedBy('Branch').includes('Select a customer first.'),
      'Ô chi nhánh phải bảo chọn khách bằng tiếng Anh',
    );
  });

  it('12-7: không máy nào khớp lọc thì báo không khớp và có nút xóa, theo vi và en', async () => {
    mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    await pick('Dòng máy', 'Dòng CDM');
    await waitForSafe(
      () => pageShows('Không có thiết bị nào khớp với bộ lọc.'),
      'Phải báo không có máy khớp',
    );
    // Một nút trong khối lọc, một nút ở chỗ danh sách rỗng.
    expectSafe(buttons('Xóa bộ lọc').length === 2, 'Phải có nút xóa bộ lọc ở cả hai chỗ');
    await act(() => i18n.changeLanguage('en'));
    expectSafe(pageShows('No equipment matches the filters.'), 'Phải báo bằng tiếng Anh');
    expectSafe(buttons('Clear filters').length === 2, 'Nút xóa phải theo tiếng Anh');
  });

  it.each([
    ['ở khối lọc', 0],
    ['ở danh sách rỗng', 1],
  ] as const)(
    '12-7: bấm nút xóa %s thì lọc, trang và ba ô chữ về mặc định',
    async (_place, index) => {
      const { gets } = mockEquipmentApi();
      renderEquipment();
      await waitForRows([101]);
      for (const label of TEXT_LABELS) typeText(label, 'khong-co');
      submitText();
      await waitForSafe(() => buttons('Xóa bộ lọc').length === 2, 'Phải có hai nút xóa');
      fireEvent.click(buttons('Xóa bộ lọc')[index]!);
      await waitForRows([101]);
      expectSafe(textValues() === '||', 'Ba ô chữ phải trống');
      expectSafe(
        queryIs(gets('/equipment').at(-1)?.query, FIRST_PAGE),
        'Xóa lọc phải đọc lại trang 1 không lọc',
      );
      expectSafe(buttons('Xóa bộ lọc').length === 0, 'Không còn lọc thì không còn nút xóa');
    },
  );

  it('12-7: chưa có máy nào thì báo chưa có, không có nút xóa, theo vi và en', async () => {
    mockEquipmentApi({ equipment: [] });
    renderEquipment();
    await waitForSafe(() => pageShows('Chưa có thiết bị nào.'), 'Phải báo chưa có máy');
    expectSafe(buttons('Xóa bộ lọc').length === 0, 'Không lọc thì không có nút xóa');
    await act(() => i18n.changeLanguage('en'));
    expectSafe(pageShows('No equipment yet.'), 'Phải báo bằng tiếng Anh');
  });

  /** Đứng ở trang 3 thì máy cuối bị bỏ, tải nền xong màn phải lùi về trang 2. */
  async function shrinkFromPageThree() {
    const equipment = many();
    const api = mockEquipmentApi({ equipment });
    const { queryClient } = renderEquipment();
    await openPage(3);
    await waitForRows([201]);
    const last = equipment.pop()!;
    refetchInBackground(queryClient, [...LIST_KEY, { page: 3, page_size: 50 }]);
    await waitForRows(range(151, 200));
    return { ...api, equipment, last, queryClient };
  }

  it('12-8: trang đang xem vượt trang cuối thì tự về trang cuối', async () => {
    await shrinkFromPageThree();
    expectSafe(currentPage() === '2', 'Phải ở trang 2');
    expectSafe(
      screen.getByTestId('equipment-total').textContent === 'Tổng 100 thiết bị',
      'Tổng phải theo lần đọc mới',
    );
  });

  it('12-8b: máy được thêm lại thì mở được trang 3, không bị tổng cũ trong cache đẩy về trang 2', async () => {
    const { equipment, last, queryClient } = await shrinkFromPageThree();
    equipment.push(last);
    refetchInBackground(queryClient, [...LIST_KEY, { page: 2, page_size: 50 }]);
    await openPage(3);
    await waitForRows([201]);
    expectSafe(currentPage() === '3', 'Phải ở trang 3');
  });

  it('12-9: rời màn ở trang 2 có đủ lọc rồi quay lại thì GET đầu tiên còn nguyên trang và lọc', async () => {
    // Đặt lọc lúc mới có một máy, vì mỗi lần đổi lọc sẽ dựng lại cả trang 50 dòng.
    const [firstMachine, ...others] = many();
    const equipment = [firstMachine!];
    const { gets } = mockEquipmentApi({ equipment });
    const { router, queryClient } = renderEquipment();
    await waitForRows([101]);
    await applyAllFilters('Đã có mức SLA');
    await waitForSafe(
      () => gets('/equipment').at(-1)?.query['has_modules'] === true,
      'Phải áp đủ lọc',
    );
    equipment.push(...others);
    refetchInBackground(queryClient, [
      ...LIST_KEY,
      { ...ALL_FILTERS, has_sla: true, ...FIRST_PAGE },
    ]);
    await waitForRows(range(101, 150));
    await openPage(2);
    await waitForRows(range(151, 200));
    const { pathname, search, hash, state } = router();
    expectSafe(
      pathname === '/thiet-bi' && search === '' && hash === '',
      'URL chỉ được có đường dẫn của màn',
    );
    expectSafe(
      !(JSON.stringify(state) ?? '').includes('00101'),
      'Lịch sử không được chứa mã đang tìm',
    );

    act(() => router().navigate('/tai-khoan'));
    await waitForSafe(() => rowIds().length === 0, 'Phải rời danh sách');
    const before = gets('/equipment').length;
    act(() => router().navigate(-1));
    await waitForSafe(() => gets('/equipment').length > before, 'Quay lại phải đọc danh sách');
    expectSafe(
      queryIs(gets('/equipment')[before]?.query, {
        ...ALL_FILTERS,
        has_sla: true,
        page: 2,
        page_size: 50,
      }),
      'GET đầu tiên phải ở trang 2 và đủ lọc',
    );
    expectSafe(textValues() === 'SN|00101|HD-0101', 'Ba ô chữ phải có lại nội dung');
  }, 15_000);

  it('12-10: chờ tùy chọn đã lưu thì chưa đọc danh sách, xong thì GET đầu tiên chỉ có lọc hợp lệ', async () => {
    const held = createDeferred<void>();
    const { gets } = mockEquipmentApi({
      preference: {
        filters_json: {
          equipment_status: 'IN_USE',
          has_sla: false,
          equipment_type: 'MA_LA',
          serial_no: '00099',
        },
      },
      handler: ({ path }, serve) =>
        path === '/me/preferences' ? held.promise.then(serve) : NOT_HANDLED,
    });
    renderEquipment();
    await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
    await settle();
    expectSafe(gets('/equipment').length === 0, 'Chưa biết lọc thì chưa được đọc danh sách');
    held.resolve();
    await waitForSafe(() => gets('/equipment').length > 0, 'Phải đọc danh sách');
    expectSafe(
      queryIs(gets('/equipment')[0]?.query, {
        ...FIRST_PAGE,
        equipment_status: 'IN_USE',
        has_sla: false,
      }),
      'GET đầu tiên chỉ được có hai lọc hợp lệ',
    );
  });

  it('12-10: chờ tùy chọn đã lưu thì không hiện bản không lọc còn trong cache', async () => {
    const held = createDeferred<void>();
    mockEquipmentApi({
      handler: ({ path }, serve) =>
        path === '/me/preferences' ? held.promise.then(serve) : NOT_HANDLED,
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData([...LIST_KEY, FIRST_PAGE], { items: [makeEquipment()], total: 1 });
    renderEquipment({ queryClient });
    await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
    expectSafe(rowIds().length === 0, 'Chưa biết lọc thì không được hiện dòng cũ');
    expectSafe(
      screen.queryByTestId('equipment-total') === null,
      'Chưa biết lọc thì không được hiện tổng cũ',
    );
    held.resolve();
    await waitForRows([101]);
  });

  async function savePreferences(): Promise<void> {
    fireEvent.click(buttons('Cột hiển thị')[0]!);
    const box = await screen.findByRole('dialog');
    const save = within(box).getByRole<HTMLButtonElement>('button', { name: 'Lưu tùy chọn' });
    await waitForSafe(() => !save.disabled, 'Phải lưu được tùy chọn');
    fireEvent.click(save);
  }

  it('12-11: đặt đủ 13 lọc rồi lưu thì chỉ ghi sáu lọc được phép, tải lại màn chỉ áp sáu lọc đó', async () => {
    const { gets, preferenceWrites } = mockEquipmentApi();
    const first = renderEquipment();
    await waitForRows([101]);
    await applyAllFilters('Chưa có mức SLA');
    await savePreferences();
    await waitForSafe(() => preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    const saved = {
      equipment_status: 'IN_USE',
      service_status: 'IN_SERVICE',
      equipment_type: 'I60XL',
      equipment_line: 'VTM',
      has_sla: false,
      has_modules: true,
    };
    const filters = preferenceWrites()[0]!.body['filters_json'] as Record<string, unknown>;
    expectExactIdSet(Object.keys(filters), Object.keys(saved), 'Khóa lọc đã lưu');
    expectSafe(queryIs(filters, saved), 'Giá trị lọc đã lưu phải đúng');

    first.unmount();
    const before = gets('/equipment').length;
    renderEquipment();
    await waitForSafe(() => gets('/equipment').length > before, 'Mở lại phải đọc danh sách');
    expectSafe(
      queryIs(gets('/equipment')[before]?.query, { ...FIRST_PAGE, ...saved }),
      'Mở lại chỉ được áp sáu lọc đã lưu',
    );
    expectSafe(textValues() === '||', 'Ba ô chữ phải trống');
  }, 15_000);

  describe('một nhóm danh mục lỗi 500', () => {
    async function renderWithBrokenStatus() {
      let broken = true;
      const api = mockEquipmentApi({
        preference: { filters_json: { equipment_status: 'IN_USE', has_sla: true } },
        handler: ({ path }) => {
          if (broken && path === '/catalog/EQUIPMENT_STATUS') throw apiError(500, 'INTERNAL_ERROR');
          return NOT_HANDLED;
        },
      });
      renderEquipment();
      await waitForSafe(
        () => screen.queryByTestId('filter-error-EQUIPMENT_STATUS') !== null,
        'Phải báo lỗi ở đúng ô',
      );
      return { ...api, repair: () => (broken = false) };
    }

    it('12-12: danh sách vẫn đọc với lọc rỗng và hiện mã thô', async () => {
      const { gets } = await renderWithBrokenStatus();
      await waitForSafe(() => gets('/equipment').length > 0, 'Phải đọc danh sách');
      await waitForRows([101]);
      expectSafe(
        gets('/equipment').every(({ query }) => queryIs(query, FIRST_PAGE)),
        'Lọc đã lưu không được áp',
      );
      expectSafe(cell(101, 'Trạng thái thiết bị') === 'IN_USE', 'Phải hiện nguyên mã');
      expectSafe(cell(101, 'Loại máy') === 'Máy I60XL', 'Nhóm khác vẫn hiện nhãn');
    });

    it('12-12: chỉ ô của nhóm lỗi bị khóa, câu lỗi theo vi và en', async () => {
      await renderWithBrokenStatus();
      await waitForRows([101]);
      expectSafe(control('Trạng thái thiết bị').disabled, 'Ô của nhóm lỗi phải khóa');
      expectSafe(
        ['Loại máy', 'Dòng máy', 'Trạng thái dịch vụ', 'Trạm'].every(
          (label) => !control(label).disabled,
        ),
        'Các ô khác phải dùng được',
      );
      const errorText = () => screen.getByTestId('filter-error-EQUIPMENT_STATUS').textContent ?? '';
      expectSafe(
        errorText().includes('Không tải được danh sách chọn.'),
        'Câu lỗi phải bằng tiếng Việt',
      );
      await act(() => i18n.changeLanguage('en'));
      expectSafe(
        errorText().includes('Could not load the options.'),
        'Câu lỗi phải bằng tiếng Anh',
      );
    });

    it('12-12: thử lại được thì hiện nhãn, không tự áp lọc đã lưu', async () => {
      const { gets, repair } = await renderWithBrokenStatus();
      await waitForRows([101]);
      repair();
      fireEvent.click(
        within(screen.getByTestId('filter-error-EQUIPMENT_STATUS')).getByRole('button', {
          name: 'Thử lại',
        }),
      );
      await waitForSafe(
        () => cell(101, 'Trạng thái thiết bị') === 'Đang sử dụng',
        'Phải hiện nhãn sau khi thử lại',
      );
      await settle();
      expectSafe(!control('Trạng thái thiết bị').disabled, 'Ô phải mở lại');
      expectSafe(
        gets('/equipment').every(({ query }) => queryIs(query, FIRST_PAGE)),
        'Không được tự áp lọc đã lưu',
      );
    });
  });

  it('12-13: trường trống hiện gạch ngang, thiếu mức SLA có nhãn riêng, số module 0 hiện 0', async () => {
    mockEquipmentApi({
      equipment: [
        makeEquipment({
          branch_id: null,
          branch: null,
          equipment_status: null,
          service_status: null,
          equipment_line: null,
          sla_level_id: null,
          sla_level: null,
          warranty_end: null,
          module_count: 0,
        }),
      ],
    });
    renderEquipment();
    await waitForRows([101]);
    for (const header of [
      'Chi nhánh',
      'Trạng thái thiết bị',
      'Trạng thái dịch vụ',
      'Dòng máy',
      'Hết bảo hành',
    ]) {
      expectSafe(cell(101, header) === '—', 'Trường trống phải hiện gạch ngang');
    }
    expectSafe(cell(101, 'Mức SLA') === 'Chưa có mức SLA', 'Thiếu mức SLA phải có nhãn riêng');
    expectSafe(cell(101, 'Số module') === '0', 'Số module 0 phải hiện 0');
  });

  it('12-13: ô trạng thái chỉ có "Tất cả" và mã danh mục, mã đã ngừng có ghi chú', async () => {
    mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    fireEvent.click(control('Trạng thái thiết bị'));
    expectExactIdSet(
      optionLabels('Trạng thái thiết bị'),
      ['Tất cả', 'Đang sử dụng', 'Trong kho', 'Đã thanh lý (đã ngừng dùng)'],
      'Lựa chọn của ô trạng thái',
      { ordered: true },
    );
  });

  it('12-13: đổi sang tiếng Anh thì cột, nhãn danh mục, lựa chọn và dòng tổng đều đổi', async () => {
    mockEquipmentApi();
    renderEquipment();
    await waitForRows([101]);
    expectSafe(cell(101, 'Hết bảo hành') === '05/12/2026', 'Ngày bảo hành phải là DD/MM/YYYY');
    expectSafe(cell(101, 'Cập nhật lúc') === '20/12/2026 15:00', 'Giờ cập nhật phải theo +07:00');
    await act(() => i18n.changeLanguage('en'));
    expectExactIdSet(
      Array.from(document.querySelectorAll('th'), (item) => item.textContent ?? ''),
      [
        'Serial No.',
        'Terminal No.',
        'Machine type',
        'Machine line',
        'Model',
        'Customer',
        'Branch',
        'Station',
        'Equipment status',
        'Service status',
        'SLA level',
        'Contract No.',
        'Modules',
        'Warranty end',
        'Updated at',
        'Actions',
      ],
      'Tiêu đề cột tiếng Anh',
      { ordered: true },
    );
    expectSafe(cell(101, 'Machine type') === 'I60XL machine', 'Nhãn loại máy phải là tiếng Anh');
    expectSafe(cell(101, 'Machine line') === 'VTM line', 'Nhãn dòng máy phải là tiếng Anh');
    expectSafe(cell(101, 'Equipment status') === 'In use', 'Nhãn trạng thái phải là tiếng Anh');
    fireEvent.click(control('Equipment status'));
    expectExactIdSet(
      optionLabels('Equipment status'),
      ['All', 'In use', 'In stock', 'Retired (inactive)'],
      'Lựa chọn tiếng Anh',
      { ordered: true },
    );
    expectSafe(
      screen.getByTestId('equipment-total').textContent === '1 machine in total',
      'Dòng tổng phải là tiếng Anh',
    );
  });

  it('12-14: [Hồi quy] người xem được giá cũng không thấy giá hay cột giá ở EQ-01', async () => {
    const prices = {
      list_price: 987_654_301,
      sales_price: 987_654_302,
      settlement_price: 987_654_303,
      cost_price: 987_654_304,
    };
    mockEquipmentApi({ equipment: [makeEquipment(prices)] });
    renderEquipment({
      session: equipmentSession([
        'equipment.view',
        'equipment.view_sensitive',
        'customer.view',
        'sla.manage',
      ]),
    });
    await waitForRows([101]);
    const digits = (document.body.textContent ?? '').replace(/[^\d]/g, '');
    expectSafe(!digits.includes('9876543'), 'Giá không được có trên màn');

    fireEvent.click(buttons('Cột hiển thị')[0]!);
    const box = await screen.findByRole('dialog');
    await waitForSafe(
      () => box.querySelectorAll('input[type="checkbox"]').length > 0,
      'Hộp cột phải tải xong',
    );
    expectExactIdSet(
      Array.from(
        box.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
        (input) => input.labels?.[0]?.textContent ?? '',
      ),
      [
        'Terminal No.',
        'Loại máy',
        'Dòng máy',
        'Model',
        'Khách hàng',
        'Chi nhánh',
        'Trạm',
        'Trạng thái thiết bị',
        'Trạng thái dịch vụ',
        'Mức SLA',
        'Số hợp đồng',
        'Số module',
        'Hết bảo hành',
        'Cập nhật lúc',
      ],
      'Cột chọn được',
    );
  });
});
