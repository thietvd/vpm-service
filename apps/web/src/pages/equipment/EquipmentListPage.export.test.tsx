import { act, fireEvent, screen } from '@testing-library/react';
import type { Permission } from '@vpm/shared';
import { beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  control,
  currentPage,
  equipmentSession,
  FIRST_PAGE,
  makeEquipment,
  mockEquipmentApi,
  NOT_HANDLED,
  openPage,
  pick,
  queryIs,
  renderEquipment,
  rowIds,
  settle,
  setupEquipmentTests,
  typeText,
  waitForRows,
  type Captured,
} from '../../../test/helpers/equipment';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { http } from '../../api/http';
import { saveBlob } from '../../api/save-blob';
import i18n from '../../i18n';

vi.mock('../../api/save-blob', () => ({ saveBlob: vi.fn() }));

const EXPORT = 'Xuất Excel';
const EXPORT_PATH = '/equipment/export';
const FILE = new Blob(['x']);
const saved = vi.mocked(saveBlob);

const savedOnce = () =>
  saved.mock.calls.length === 1 &&
  saved.mock.calls[0]?.[0] === FILE &&
  saved.mock.calls[0][1] === 'vpm-equipment-export.xlsx';
const errorText = () => screen.queryByTestId('equipment-export-error')?.textContent ?? null;
const isLocked = () => buttons(EXPORT)[0]?.disabled === true;
/** Bấm nút nếu có. Thiếu nút thì khẳng định của từng ca báo, không dừng ở bước tìm nút. */
const press = (name: string) => buttons(name).forEach((button) => fireEvent.click(button));
/** `http.request` đã giả sẵn, nên `spyOn` trả lại đúng bản giả đó, còn đủ các lần gọi. */
const exportSignal = () =>
  vi.spyOn(http, 'request').mock.calls.find(([, path]) => path === EXPORT_PATH)?.[2]?.signal;

/**
 * Ba trang nhưng mỗi trang một máy (101, 151, 201), để khỏi phải dựng 50 dòng. `onExport` trả lời
 * lệnh xuất, `onList` thay câu trả lời của danh sách.
 */
function openList({
  onExport = () => FILE,
  onList,
  permissions,
}: {
  onExport?: () => unknown;
  onList?: () => unknown;
  permissions?: Permission[];
} = {}) {
  const api = mockEquipmentApi({
    handler: ({ path, query }: Captured) => {
      if (path === EXPORT_PATH) return onExport();
      if (path !== '/equipment') return NOT_HANDLED;
      if (onList !== undefined) return onList();
      const id = 101 + (Number(query['page']) - 1) * 50;
      return { items: [makeEquipment({ id, serial_no: `SN-${id}` })], total: 101 };
    },
  });
  const view = renderEquipment(
    permissions === undefined ? {} : { session: equipmentSession(permissions) },
  );
  return { ...api, ...view, exports: () => api.gets(EXPORT_PATH) };
}

describe('EQ-01: xuất Excel', () => {
  setupEquipmentTests();
  beforeEach(() => {
    saved.mockReset();
  });

  it('14-X1: tệp theo đúng lọc đang áp, không theo trang hay chữ đang gõ dở', async () => {
    const { exports } = openList();
    await waitForRows([101]);
    await pick('Trạng thái thiết bị', 'Đang sử dụng');
    await pick('Có mức SLA', 'Chưa có mức SLA');
    await openPage(2);
    await waitForRows([151]);
    typeText('Số S/N', '00099');

    press(EXPORT);
    await settle();

    expectSafe(exports().length === 1, 'Phải gửi đúng một GET xuất');
    expectSafe(
      queryIs(exports()[0]?.query, { equipment_status: 'IN_USE', has_sla: false }),
      'GET xuất phải có đúng hai lọc đang áp',
    );
    expectSafe(savedOnce(), 'Phải lưu đúng tệp, đúng tên, một lần');
    expectSafe(errorText() === null, 'Không được báo lỗi');
  });

  it('14-X2: chưa khởi tạo xong lọc thì nút khóa, không gửi GET xuất', async () => {
    const held = createDeferred<void>();
    const { gets } = mockEquipmentApi({
      handler: ({ path }, serve) =>
        path === '/me/preferences'
          ? held.promise.then(serve)
          : path === EXPORT_PATH
            ? FILE
            : NOT_HANDLED,
    });
    renderEquipment();
    await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
    expectSafe(isLocked(), 'Chưa biết phải lọc gì thì nút xuất phải khóa');
    press(EXPORT);
    await settle();
    expectSafe(gets(EXPORT_PATH).length === 0, 'Không được gửi GET xuất');

    held.resolve();
    await waitForSafe(() => buttons(EXPORT)[0]?.disabled === false, 'Có lọc rồi thì nút phải mở');
  });

  it.each([
    ['đang tải', () => createDeferred<unknown>().promise],
    ['bị lỗi', () => Promise.reject(apiError(500, 'INTERNAL_ERROR'))],
    ['không có máy nào', () => ({ items: [], total: 0 })],
  ])('14-X2: [Ca thêm] danh sách %s vẫn xuất được', async (_state, onList) => {
    const { gets, exports } = openList({ onList });
    await waitForSafe(() => gets('/equipment').length === 1, 'Phải đọc danh sách');
    await settle();
    press(EXPORT);
    await settle();
    expectSafe(exports().length === 1, 'Phải gửi đúng một GET xuất');
    expectSafe(savedOnce(), 'Phải lưu đúng tệp, đúng tên, một lần');
  });

  it('14-X2: [Ca thêm] đang tải thì nút khóa, bấm nữa không gửi thêm', async () => {
    const held = createDeferred<Blob>();
    const { exports } = openList({ onExport: () => held.promise });
    await waitForRows([101]);
    press(EXPORT);
    await waitForSafe(isLocked, 'Đang tải thì nút phải khóa');
    press(EXPORT);
    await settle();
    expectSafe(exports().length === 1, 'Không được gửi GET xuất thứ hai');
    held.resolve(FILE);
    await waitForSafe(() => buttons(EXPORT)[0]?.disabled === false, 'Tải xong thì nút phải mở');
    expectSafe(savedOnce(), 'Phải lưu đúng tệp, đúng tên, một lần');
  });

  it.each([
    [
      '400 quá số dòng',
      apiError(400, 'VALIDATION_FAILED'),
      'Danh sách quá 50.000 máy nên không xuất được. Lọc hẹp hơn rồi xuất lại.',
      'The list has more than 50,000 machines and cannot be exported. Narrow the filters and try again.',
    ],
    [
      '409 đổi phạm vi trạm',
      apiError(409, 'EXPORT_SCOPE_CHANGED'),
      'Phạm vi trạm của bạn vừa thay đổi. Vui lòng xuất lại.',
      'Your station scope has just changed. Please export again.',
    ],
    [
      '429 bận',
      apiError(429, 'RATE_LIMITED'),
      'Hệ thống đang xuất tệp cho người khác. Thử lại sau giây lát.',
      'The system is exporting files for other users. Try again shortly.',
    ],
    [
      '429 chờ khóa',
      apiError(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }),
      'Hệ thống đang bận xử lý dữ liệu liên quan. Vui lòng thử lại sau giây lát.',
      'The system is busy processing related data. Please try again shortly.',
    ],
    [
      '403',
      apiError(403, 'FORBIDDEN'),
      'Bạn không có quyền thực hiện thao tác này.',
      'You do not have permission to perform this action.',
    ],
    [
      '500',
      apiError(500, 'INTERNAL_ERROR'),
      'Máy chủ gặp sự cố. Vui lòng thử lại sau.',
      'The server encountered an error. Please try again later.',
    ],
  ])(
    '14-X3: xuất gặp lỗi %s thì báo đúng câu, không gửi lại, danh sách giữ nguyên',
    async (_name, error, vietnamese, en) => {
      const { gets, exports } = openList({ onExport: () => Promise.reject(error) });
      await waitForRows([101]);
      await pick('Trạng thái thiết bị', 'Đang sử dụng');
      await openPage(2);
      await waitForRows([151]);
      const listGets = gets('/equipment').length;

      press(EXPORT);
      await waitForSafe(() => errorText() === vietnamese, 'Phải báo đúng câu tiếng Việt');
      await settle();
      expectSafe(exports().length === 1, 'Không được tự gửi lại GET xuất');
      expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
      expectSafe(gets('/equipment').length === listGets, 'Không được tải lại danh sách');
      expectSafe(
        rowIds().join() === '151' &&
          currentPage() === '2' &&
          control('Trạng thái thiết bị').value === 'Đang sử dụng',
        'Danh sách, trang và lọc phải giữ nguyên',
      );
      expectSafe(buttons(EXPORT)[0]?.disabled === false, 'Nút xuất phải mở lại');

      await act(() => i18n.changeLanguage('en'));
      expectSafe(errorText() === en, 'Câu lỗi phải đổi sang tiếng Anh');
      expectSafe(buttons('Export to Excel').length === 1, 'Nhãn nút phải đổi sang tiếng Anh');
    },
  );

  describe('đang có lỗi xuất', () => {
    async function openWithError() {
      let fails = true;
      const held = createDeferred<Blob>();
      const api = openList({
        onExport: () => (fails ? Promise.reject(apiError(500, 'INTERNAL_ERROR')) : held.promise),
      });
      await waitForRows([101]);
      press(EXPORT);
      await waitForSafe(() => errorText() !== null, 'Phải báo lỗi xuất');
      fails = false;
      return { ...api, held };
    }

    it('14-X4: đổi một ô lọc thì lỗi mất', async () => {
      await openWithError();
      await pick('Dòng máy', 'Dòng VTM');
      await settle();
      expectSafe(errorText() === null, 'Đổi lọc thì lỗi xuất phải mất');
    });

    it('14-X4: xóa bộ lọc thì lỗi mất', async () => {
      await openWithError();
      // Có chữ gõ dở thì nút xóa mới hiện.
      typeText('Số S/N', '00099');
      expectSafe(errorText() !== null, 'Gõ dở chưa phải đổi lọc nên lỗi phải còn');
      press('Xóa bộ lọc');
      await settle();
      expectSafe(errorText() === null, 'Xóa bộ lọc thì lỗi xuất phải mất');
    });

    it('14-X4: [Ca thêm] đổi trang thì lỗi còn, xuất lại thì lỗi cũ mất ngay', async () => {
      const { exports, held } = await openWithError();
      await openPage(2);
      await waitForRows([151]);
      expectSafe(errorText() !== null, 'Đổi trang thì lỗi xuất phải còn');
      press(EXPORT);
      await settle();
      expectSafe(exports().length === 2, 'Phải gửi GET xuất mới');
      expectSafe(errorText() === null, 'Xuất lại thì lỗi cũ phải mất ngay');
      held.resolve(FILE);
      await waitForSafe(savedOnce, 'Phải lưu đúng tệp, đúng tên, một lần');
    });
  });

  it('14-X4: đang tải mà đổi lọc thì không hủy, vẫn lưu tệp theo lọc lúc bấm', async () => {
    const held = createDeferred<Blob>();
    const { gets, exports } = openList({ onExport: () => held.promise });
    await waitForRows([101]);
    await pick('Trạng thái thiết bị', 'Đang sử dụng');
    press(EXPORT);
    await waitForSafe(() => exports().length === 1, 'GET xuất phải đang chờ');
    await pick('Dòng máy', 'Dòng VTM');
    await waitForSafe(
      () =>
        queryIs(gets('/equipment').at(-1)?.query, {
          ...FIRST_PAGE,
          equipment_status: 'IN_USE',
          equipment_line: 'VTM',
        }),
      'Danh sách phải theo lọc mới',
    );
    expectSafe(exportSignal()?.aborted === false, 'GET xuất không được bị hủy');
    held.resolve(FILE);
    await waitForSafe(savedOnce, 'Phải lưu đúng tệp, đúng tên, một lần');
    expectSafe(
      exports().length === 1 && queryIs(exports()[0]?.query, { equipment_status: 'IN_USE' }),
      'Chỉ một GET xuất, theo lọc lúc bấm',
    );
  });

  it('14-X4: [Ca thêm] rời màn khi đang tải thì hủy GET, không lưu tệp', async () => {
    const held = createDeferred<Blob>();
    const { exports, router } = openList({ onExport: () => held.promise });
    await waitForRows([101]);
    press(EXPORT);
    await waitForSafe(() => exports().length === 1, 'GET xuất phải đang chờ');
    act(() => router().navigate('/tai-khoan'));
    expectSafe(exportSignal()?.aborted === true, 'Rời màn phải hủy GET xuất');
    held.resolve(FILE);
    await settle();
    expectSafe(saved.mock.calls.length === 0, 'Không được lưu tệp');
  });

  it('14-X6: nút xuất nằm giữa nút cột hiển thị và nút tạo máy', async () => {
    openList({ permissions: ['equipment.view', 'equipment.manage', 'customer.view'] });
    await waitForRows([101]);
    const labels = Array.from(document.querySelectorAll('button'), (item) => item.textContent);
    const at = labels.indexOf('Cột hiển thị');
    expectSafe(
      at >= 0 && labels[at + 1] === EXPORT && labels[at + 2] === 'Tạo thiết bị',
      'Ba nút phải đứng liền nhau, đúng thứ tự',
    );
  });

  it('14-X6: thiếu equipment.manage vẫn có nút xuất, không có nút tạo', async () => {
    openList({ permissions: ['equipment.view', 'customer.view'] });
    await waitForRows([101]);
    expectSafe(buttons(EXPORT).length === 1, 'Phải có nút xuất');
    expectSafe(buttons('Tạo thiết bị').length === 0, 'Không được có nút tạo');
  });

  it('14-X5: [Hồi quy] người xem được giá không thấy chữ nào về giá ở nút và lỗi xuất', async () => {
    openList({
      permissions: ['equipment.view', 'equipment.view_sensitive', 'customer.view'],
      onExport: () => Promise.reject(apiError(400, 'VALIDATION_FAILED')),
    });
    await waitForRows([101]);
    press(EXPORT);
    await waitForSafe(() => errorText() !== null, 'Phải báo lỗi xuất');
    const shown = (button: string) =>
      `${buttons(button)[0]?.parentElement?.textContent ?? ''} ${errorText() ?? ''}`;
    const vietnamese = shown(EXPORT);
    await act(() => i18n.changeLanguage('en'));
    const english = shown('Export to Excel');
    expectSafe(
      vietnamese.includes(EXPORT) && english.includes('Export to Excel'),
      'Phải đọc được khối nút ở cả hai ngôn ngữ',
    );
    expectSafe(!/giá|price/i.test(vietnamese + english), 'Không được có chữ về giá');
  });
});
