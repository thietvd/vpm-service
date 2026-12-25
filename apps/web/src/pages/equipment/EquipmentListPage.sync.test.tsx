import { act, fireEvent, screen, within } from '@testing-library/react';
import type { EquipmentListItemDto, Page } from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { makeBranch } from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  cell,
  control,
  FIRST_PAGE,
  LIST_KEY,
  lookUp,
  LOOKUP_KEY,
  lookupResult,
  makeEquipment,
  makeLookupItem,
  many,
  ME_ID,
  mockEquipmentApi,
  NOT_HANDLED,
  openPage,
  optionLabels,
  pageShows,
  pick,
  queryIs,
  refetchInBackground,
  renderEquipment,
  rowIds,
  settle,
  setupEquipmentTests,
  submitText,
  typeText,
  waitForLookup,
  waitForRows,
  type Captured,
} from '../../../test/helpers/equipment';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { http } from '../../api/http';
import i18n from '../../i18n';

const VTM = makeEquipment({ id: 101 });
const CDM = makeEquipment({
  id: 102,
  serial_no: 'SN-0102',
  equipment_type: 'CDMP5500',
  equipment_line: 'CDM',
});
const VTM_PAGE = { ...FIRST_PAGE, equipment_line: 'VTM' };
const VTM_KEY = [...LIST_KEY, VTM_PAGE];

const isList = ({ path }: Captured) => path === '/equipment';
const isVtmList = (request: Captured) =>
  isList(request) && request.query['equipment_line'] === 'VTM';
const totalText = () => screen.queryByTestId('equipment-total')?.textContent ?? null;
/** Nút thử lại của danh sách. Các ca dùng hàm này không có nguồn nào khác bị lỗi. */
const listRetry = () => buttons('Thử lại');
const denied = (status: number) => apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');

describe('EQ-01 EquipmentListPage, bất đồng bộ', () => {
  setupEquipmentTests();

  it('147-R: phiên đang đọc lại thì bấm Thử lại không gửi GET, đọc xong thì gửi được', async () => {
    let isBroken = true;
    const { gets } = mockEquipmentApi({
      equipment: [VTM],
      handler: (request) => {
        if (isBroken && isList(request)) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    const { session } = renderEquipment();
    await waitForSafe(() => listRetry().length === 1, 'Danh sách phải báo lỗi');
    await settle();

    act(() => session.update({ isRevalidating: true }));
    await settle();
    const before = gets('/equipment').length;
    expectSafe(listRetry().length === 1, 'Đang đọc lại phiên thì vẫn còn nút Thử lại');
    fireEvent.click(listRetry()[0]!);
    await settle();
    expectSafe(gets('/equipment').length === before, 'Phiên chưa sẵn sàng không được gửi GET');

    act(() => session.update({ isRevalidating: false }));
    // Phiên sẵn sàng thì màn tự đọc lại một lần. Lần đó vẫn lỗi nên nút Thử lại còn đó để bấm.
    await waitForSafe(
      () => gets('/equipment').length === before + 1 && listRetry().length === 1,
      'Tự đọc lại xong phải còn báo lỗi',
    );
    await settle();
    isBroken = false;
    fireEvent.click(listRetry()[0]!);
    await waitForRows([VTM.id]);
    expectSafe(gets('/equipment').length === before + 2, 'Bấm Thử lại phải gửi đúng một GET');
  });

  it('12-S1: [Hồi quy] lọc A về sau lọc B thì dòng và tổng là của B', async () => {
    const heldA = createDeferred<void>();
    const heldB = createDeferred<void>();
    const { gets } = mockEquipmentApi({
      equipment: [VTM, CDM, makeEquipment({ id: 103, serial_no: 'SN-0103' })],
      handler: (request, serve) => {
        if (isVtmList(request)) return heldA.promise.then(serve);
        if (isList(request) && request.query['equipment_line'] === 'CDM') {
          return heldB.promise.then(serve);
        }
        return NOT_HANDLED;
      },
    });
    renderEquipment();
    await waitForRows([101, 102, 103]);
    await pick('Dòng máy', 'Dòng VTM');
    await waitForSafe(() => gets('/equipment').length === 2, 'GET của lọc A phải đang chờ');
    await pick('Dòng máy', 'Dòng CDM');
    await waitForSafe(() => gets('/equipment').length === 3, 'GET của lọc B phải đang chờ');
    heldB.resolve();
    await waitForRows([102]);
    heldA.resolve();
    await settle();
    expectExactIdSet(rowIds(), [102], 'Máy của lọc B');
    expectSafe(totalText() === 'Tổng 1 thiết bị', 'Tổng phải là của lọc B');
  });

  describe('người dùng thao tác trước khi tùy chọn đã lưu về', () => {
    async function renderWaitingPreferences() {
      const held = createDeferred<void>();
      const api = mockEquipmentApi({
        equipment: [makeEquipment({ serial_no: '00099' })],
        preference: { filters_json: { equipment_status: 'IN_USE' } },
        handler: ({ path }, serve) =>
          path === '/me/preferences' ? held.promise.then(serve) : NOT_HANDLED,
      });
      renderEquipment();
      await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
      typeText('Số S/N', '00099');
      return { ...api, held };
    }

    it('12-S2: đã tìm thì giữ lọc của người dùng, không áp tùy chọn đè lên', async () => {
      const { gets, held } = await renderWaitingPreferences();
      submitText();
      held.resolve();
      await waitForSafe(() => gets('/equipment').length > 0, 'Phải đọc danh sách');
      await settle();
      expectSafe(
        gets('/equipment').every(({ query }) => query['equipment_status'] === undefined),
        'Không GET nào được có lọc của tùy chọn đã lưu',
      );
      expectSafe(
        queryIs(gets('/equipment').at(-1)?.query, { ...FIRST_PAGE, serial_no: '00099' }),
        'GET phải theo lọc của người dùng',
      );
      expectSafe(control('Số S/N').value === '00099', 'Ô S/N phải còn nguyên');
    });

    it('12-S2: đã xóa lọc thì danh sách không lọc, không áp tùy chọn đè lên', async () => {
      const { gets, held } = await renderWaitingPreferences();
      fireEvent.click(buttons('Xóa bộ lọc')[0]!);
      held.resolve();
      await waitForSafe(() => gets('/equipment').length > 0, 'Phải đọc danh sách');
      await settle();
      expectSafe(
        gets('/equipment').every(({ query }) => queryIs(query, FIRST_PAGE)),
        'Mọi GET phải không có lọc',
      );
      expectSafe(control('Số S/N').value === '', 'Ô S/N phải trống');
    });
  });

  describe('cache còn tùy chọn cũ có lọc, GET tùy chọn lỗi 500', () => {
    const SAVED = {
      screen_code: 'EQ-01',
      columns_json: null,
      filters_json: { equipment_status: 'IN_USE', has_sla: false },
    };

    /** GET tùy chọn đầu tiên bị giữ rồi trả 500, các GET sau trả đúng bản đã lưu. */
    async function renderStalePreferences() {
      const held = createDeferred<void>();
      let isFirst = true;
      const api = mockEquipmentApi({
        equipment: [VTM, CDM],
        preference: SAVED,
        handler: ({ path }) => {
          if (path !== '/me/preferences' || !isFirst) return NOT_HANDLED;
          isFirst = false;
          return held.promise;
        },
      });
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(['preferences', 'getPreference', ME_ID, 'EQ-01'], SAVED);
      renderEquipment({ queryClient });
      await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
      await settle();
      expectSafe(api.gets('/equipment').length === 0, 'Tùy chọn chưa về thì chưa đọc danh sách');
      held.reject(apiError(500, 'INTERNAL_ERROR'));
      await waitForSafe(() => api.gets('/equipment').length > 0, 'Phải đọc danh sách');
      return api;
    }

    it('12-10: danh sách mở với lọc rỗng, không áp lọc cũ trong cache', async () => {
      const { gets } = await renderStalePreferences();
      expectSafe(
        queryIs(gets('/equipment')[0]?.query, FIRST_PAGE),
        'GET đầu tiên không được có lọc nào',
      );
      await waitForRows([101, 102]);
    });

    it('12-10: [Ca thêm] thử lại tùy chọn thành công thì không ghi đè lọc người dùng đã áp', async () => {
      const { gets } = await renderStalePreferences();
      await waitForRows([101, 102]);
      await pick('Dòng máy', 'Dòng VTM');
      await waitForRows([101]);
      fireEvent.click(buttons('Cột hiển thị')[0]!);
      await waitForSafe(() => buttons('Thử lại').length === 1, 'Hộp cột phải báo lỗi tùy chọn');
      fireEvent.click(buttons('Thử lại')[0]!);
      await waitForSafe(
        () => buttons('Lưu tùy chọn')[0]?.disabled === false,
        'Tùy chọn phải tải lại được',
      );
      await settle();
      expectSafe(gets('/me/preferences').length === 2, 'Thử lại phải gửi đúng một GET tùy chọn');
      expectSafe(
        queryIs(gets('/equipment').at(-1)?.query, VTM_PAGE),
        'Lọc của người dùng phải giữ nguyên',
      );
      // Hộp cột cũng có ô tích nhãn "Dòng máy", nên đóng hộp rồi mới đọc ô lọc.
      fireEvent.click(buttons('Đóng')[0]!);
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp cột phải đóng');
      expectSafe(control('Dòng máy').value === 'Dòng VTM', 'Ô lọc phải giữ nguyên');
    });
  });

  describe.each([403, 404])('danh sách đang có dữ liệu, tải nền bị từ chối %i', (status) => {
    /**
     * Lọc dòng VTM, có dữ liệu, rồi tải nền bị từ chối đúng một lần. GET tự phát sau đó (nếu có) đứng
     * chờ mãi, để đếm được. Gọi `openUp()` thì các GET kế tiếp trả theo `answer`.
     */
    async function renderDenied(answer: (serve: () => unknown) => unknown = (serve) => serve()) {
      let phase: 'ok' | 'denied' | 'waiting' | 'open' = 'ok';
      const api = mockEquipmentApi({
        equipment: [VTM, CDM],
        handler: (request, serve) => {
          if (!isVtmList(request) || phase === 'ok') return NOT_HANDLED;
          if (phase === 'open') return answer(serve);
          if (phase === 'waiting') return createDeferred<void>().promise;
          phase = 'waiting';
          throw denied(status);
        },
      });
      const view = renderEquipment();
      await waitForRows([101, 102]);
      await pick('Dòng máy', 'Dòng VTM');
      await waitForRows([101]);
      view.queryClient.setQueryData(NARROWER_KEY, NARROWER_PAGE);
      phase = 'denied';
      refetchInBackground(view.queryClient, VTM_KEY);
      await waitForSafe(() => listRetry().length === 1, 'Phải báo bị từ chối');
      return { ...api, ...view, openUp: () => (phase = 'open') };
    }
    /** Khóa có đủ lọc bị từ chối và thêm một lọc: so khóa kiểu "khớp một phần" sẽ xóa nhầm. */
    const NARROWER_KEY = [...LIST_KEY, { ...VTM_PAGE, equipment_status: 'IN_USE' }];
    const NARROWER_PAGE = { items: [VTM], total: 1 };

    it('12-S3: mất dòng và tổng, cache của đúng khóa bị xóa, lọc giữ nguyên', async () => {
      const { queryClient } = await renderDenied();
      await settle();
      expectSafe(rowIds().length === 0, 'Dòng cũ phải mất');
      expectSafe(totalText() === null, 'Tổng cũ phải mất');
      expectSafe(
        queryClient.getQueryData(VTM_KEY) === undefined,
        'Cache của khóa bị từ chối phải bị xóa',
      );
      expectSafe(control('Dòng máy').value === 'Dòng VTM', 'Lọc phải giữ nguyên');
    });

    it('12-S3: cache của lọc khác còn nguyên', async () => {
      const { queryClient } = await renderDenied();
      await settle();
      expectSafe(
        queryClient.getQueryData(NARROWER_KEY) === NARROWER_PAGE,
        'Cache của lọc hẹp hơn không được bị xóa theo',
      );
      expectSafe(
        queryClient.getQueryData([...LIST_KEY, FIRST_PAGE]) !== undefined,
        'Cache của danh sách không lọc không được bị xóa theo',
      );
    });

    it('12-S3: không tự gửi lại, bấm Thử lại thì thêm đúng một GET', async () => {
      const { gets, openUp } = await renderDenied();
      await settle();
      const before = gets('/equipment').length;
      expectSafe(before === 3, 'Bị từ chối thì không được tự gửi lại');
      openUp();
      fireEvent.click(listRetry()[0]!);
      await waitForRows([101]);
      await settle();
      expectSafe(gets('/equipment').length === before + 1, 'Thử lại phải gửi đúng một GET');
      expectSafe(
        queryIs(gets('/equipment').at(-1)?.query, VTM_PAGE),
        'GET thử lại phải giữ nguyên lọc',
      );
    });

    it('12-S3: [Ca thêm] thử lại đang chờ rồi lỗi 500 thì dòng cũ không hiện lại', async () => {
      const held = createDeferred<void>();
      const { gets, openUp } = await renderDenied(() => held.promise);
      openUp();
      const before = gets('/equipment').length;
      fireEvent.click(listRetry()[0]!);
      await waitForSafe(() => gets('/equipment').length > before, 'GET thử lại phải đang chờ');
      await settle();
      expectSafe(rowIds().length === 0, 'Đang thử lại thì không được hiện dòng cũ');
      held.reject(apiError(500, 'INTERNAL_ERROR'));
      await waitForSafe(() => listRetry().length === 1, 'Phải báo lỗi của lần thử lại');
      expectSafe(
        rowIds().length === 0 && totalText() === null,
        'Thử lại lỗi thì không được hiện dòng và tổng cũ',
      );
    });
  });

  it('12-S3b: lọc A bị từ chối, sang B rồi quay lại A thì thêm đúng một GET của A', async () => {
    let blocked = true;
    const { requests } = mockEquipmentApi({
      equipment: [VTM, CDM],
      handler: (request) => {
        if (isVtmList(request) && blocked) throw denied(403);
        return NOT_HANDLED;
      },
    });
    renderEquipment();
    await waitForRows([101, 102]);
    await pick('Dòng máy', 'Dòng VTM');
    await waitForSafe(() => listRetry().length === 1, 'Lọc A phải bị từ chối');
    await pick('Dòng máy', 'Dòng CDM');
    await waitForRows([102]);
    blocked = false;
    const before = requests.filter(isVtmList).length;
    await pick('Dòng máy', 'Dòng VTM');
    await settle();
    expectSafe(requests.filter(isVtmList).length === before + 1, 'Phải thêm đúng một GET của A');
    await waitForRows([101]);
    expectSafe(listRetry().length === 0, 'Lỗi cũ không được hiện lại');
  });

  it('12-S3b: danh sách không lọc bị từ chối, xóa chữ nháp thì thêm đúng một GET', async () => {
    let blocked = true;
    const { gets } = mockEquipmentApi({
      handler: (request) => {
        if (isList(request) && blocked) throw denied(403);
        return NOT_HANDLED;
      },
    });
    renderEquipment();
    await waitForSafe(() => listRetry().length === 1, 'Danh sách phải bị từ chối');
    typeText('Số S/N', '00099');
    blocked = false;
    const before = gets('/equipment').length;
    fireEvent.click(buttons('Xóa bộ lọc')[0]!);
    await settle();
    expectSafe(gets('/equipment').length === before + 1, 'Xóa lọc phải thêm đúng một GET');
    await waitForRows([101]);
  });

  it('12-S3c: chi nhánh của khách A bị từ chối, sang B rồi quay lại A thì đọc lại đúng một lần', async () => {
    // Bị từ chối một lần, GET tự phát sau đó (nếu có) đứng chờ để đếm được.
    let phase: 'denied' | 'waiting' | 'open' = 'denied';
    const branchesOf20 = '/customers/20/branches';
    const { gets } = mockEquipmentApi({
      handler: ({ path }) => {
        if (path !== branchesOf20 || phase === 'open') return NOT_HANDLED;
        if (phase === 'waiting') return createDeferred<void>().promise;
        phase = 'waiting';
        throw denied(403);
      },
    });
    renderEquipment();
    await waitForRows([101]);
    await pick('Khách hàng', 'Khách Hai Mươi');
    await waitForSafe(
      () => screen.queryByTestId('filter-error-branches') !== null,
      'Chi nhánh phải bị từ chối',
    );
    await settle();
    expectSafe(gets(branchesOf20).length === 1, 'Bị từ chối thì không được tự đọc lại');
    await pick('Khách hàng', 'Khách Hai Mốt');
    await waitForSafe(() => !control('Chi nhánh').disabled, 'Chi nhánh của khách B phải tải xong');
    phase = 'open';
    const before = gets(branchesOf20).length;
    await pick('Khách hàng', 'Khách Hai Mươi');
    await settle();
    expectSafe(gets(branchesOf20).length === before + 1, 'Phải đọc lại chi nhánh đúng một lần');
    await waitForSafe(() => !control('Chi nhánh').disabled, 'Ô chi nhánh phải mở');
    fireEvent.click(control('Chi nhánh'));
    expectExactIdSet(optionLabels('Chi nhánh'), ['Tất cả', 'Nhánh Một'], 'Chi nhánh của khách A');
  });

  it('12-S4: tải nền lỗi 500 thì hiện lỗi thay cho dòng cũ, lọc và chữ nháp giữ nguyên', async () => {
    let broken = false;
    mockEquipmentApi({
      equipment: [VTM, CDM],
      handler: (request) => {
        if (isVtmList(request) && broken) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderEquipment();
    await waitForRows([101, 102]);
    await pick('Dòng máy', 'Dòng VTM');
    await waitForRows([101]);
    typeText('Số S/N', '00099');
    broken = true;
    refetchInBackground(queryClient, VTM_KEY);
    await waitForSafe(() => listRetry().length === 1, 'Phải hiện lỗi');
    expectSafe(rowIds().length === 0, 'Dòng cũ không được còn');
    expectSafe(totalText() === null, 'Tổng cũ không được còn');
    expectSafe(control('Dòng máy').value === 'Dòng VTM', 'Lọc phải giữ nguyên');
    expectSafe(control('Số S/N').value === '00099', 'Chữ nháp phải giữ nguyên');
  });

  it('12-S5: [Hồi quy] đổi phạm vi khi GET đang chờ thì dựng lại từ đầu, dữ liệu cũ không vào cache', async () => {
    const heldList = createDeferred<void>();
    const heldLookup = createDeferred<void>();
    let holding = false;
    const { gets } = mockEquipmentApi({
      equipment: many(),
      lookup: { result: 'TIM_THAY', items: [makeLookupItem()] },
      handler: ({ path, query }, serve) => {
        if (path === '/equipment') {
          // Đủ tổng để có trang 2, nhưng mỗi trang chỉ hai dòng: ca vẽ lại bảng nhiều lần.
          const servePage = () => {
            const full = serve() as Page<EquipmentListItemDto>;
            return { ...full, items: full.items.slice(0, 2) };
          };
          return holding && query['page'] === 2 ? heldList.promise.then(servePage) : servePage();
        }
        if (holding && path === '/equipment/lookup') return heldLookup.promise.then(serve);
        return NOT_HANDLED;
      },
    });
    const { queryClient, session } = renderEquipment();
    await waitForRows([101, 102]);
    await pick('Dòng máy', 'Dòng VTM');
    await waitForSafe(() => control('Dòng máy').value === 'Dòng VTM', 'Phải lọc theo dòng máy');
    await openPage(2);
    await waitForRows([151, 152]);
    typeText('Số S/N', '00099');
    lookUp('00101');
    await waitForLookup('TIM_THAY');

    holding = true;
    const listKey = [...LIST_KEY, { ...VTM_PAGE, page: 2 }];
    const lookupKey = [...LOOKUP_KEY, { no_type: 1, code: '00101' }];
    const listBefore = gets('/equipment').length;
    refetchInBackground(queryClient, listKey);
    refetchInBackground(queryClient, lookupKey);
    await waitForSafe(
      () => gets('/equipment').length === listBefore + 1 && gets('/equipment/lookup').length === 2,
      'Hai GET cũ phải đang chờ',
    );
    // Như clearScope của SessionProvider: tăng thế hệ, hủy, xóa cache rồi dựng lại cây màn.
    session.bumpScopeGeneration();
    await act(async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      session.update({ scopeSeq: 1 });
    });
    heldList.resolve();
    heldLookup.resolve();
    await waitForRows([101, 102]);
    await settle();

    expectSafe(
      gets('/equipment')
        .slice(listBefore + 1)
        .every(({ query }) => queryIs(query, FIRST_PAGE)) &&
        gets('/equipment').length > listBefore + 1,
      'Dựng lại phải đọc trang 1 không lọc',
    );
    expectSafe(control('Số S/N').value === '', 'Chữ nháp phải mất');
    expectSafe(control('Mã thiết bị').value === '', 'Mã đang tra phải mất');
    expectSafe(lookupResult() === null, 'Kết quả tra phải mất');
    expectSafe(
      queryClient.getQueryData(listKey) === undefined &&
        queryClient.getQueryData(lookupKey) === undefined,
      'Phản hồi của phạm vi cũ không được vào cache',
    );
  });

  it.each([
    ['danh sách', '/equipment', () => submitText()],
    ['tra mã', '/equipment/lookup', () => lookUp('00101')],
  ] as const)(
    '12-S10: [Hồi quy] rời màn khi GET %s đang chờ thì GET bị hủy, không báo lỗi',
    async (_label, path, send) => {
      const held = createDeferred<void>();
      let holding = false;
      const { gets } = mockEquipmentApi({
        handler: (request) => (holding && request.path === path ? held.promise : NOT_HANDLED),
      });
      const { router } = renderEquipment();
      await waitForRows([101]);
      typeText('Số S/N', 'SN');
      holding = true;
      const before = gets(path).length;
      send();
      await waitForSafe(() => gets(path).length === before + 1, 'GET phải đang chờ');
      const signal = vi
        .spyOn(http, 'request') // Đã giả sẵn thì trả lại đúng bản giả đó, còn đủ các lần gọi.
        .mock.calls.filter((call) => call[1] === path)
        .at(-1)?.[2]?.signal;
      expectSafe(signal?.aborted === false, 'GET chưa được bị hủy khi còn ở màn');
      act(() => router().navigate('/tai-khoan'));
      await waitForSafe(() => signal?.aborted === true, 'Rời màn phải hủy GET');
      held.reject(apiError(500, 'INTERNAL_ERROR'));
      await settle();
      expectSafe(screen.queryByRole('alert') === null, 'Không được báo lỗi ở màn khác');
    },
  );

  describe('một nguồn phụ của ô lọc bị lỗi', () => {
    const SOURCES = {
      station: {
        path: '/stations',
        key: ['org', 'listStations', ME_ID],
        testId: 'filter-error-stations',
        labels: ['Trạm', 'Station'],
        apply: () => pick('Trạm', 'Trạm Cha'),
        applied: { station_id: 1 },
      },
      branch: {
        path: '/customers/20/branches',
        key: ['customers', 'listBranches', ME_ID, 20],
        testId: 'filter-error-branches',
        labels: ['Chi nhánh', 'Branch'],
        apply: async () => {
          await pick('Khách hàng', 'Khách Hai Mươi');
          await pick('Chi nhánh', 'Nhánh Một');
        },
        applied: { customer_id: 20, branch_id: 31 },
      },
      sla: {
        path: '/sla/levels',
        key: ['sla', 'listSlaLevels', ME_ID],
        testId: 'filter-error-sla',
        labels: ['Mức SLA', 'SLA level'],
        apply: () => pick('Mức SLA', 'Mức Bốn'),
        applied: { sla_level_id: 4 },
      },
      catalog: {
        path: '/catalog/EQUIPMENT_TYPE',
        key: ['org', 'listCatalog', ME_ID, 'EQUIPMENT_TYPE', { include_inactive: true }],
        testId: 'filter-error-EQUIPMENT_TYPE',
        labels: ['Loại máy', 'Machine type'],
        apply: () => pick('Loại máy', 'Máy I60XL'),
        applied: { equipment_type: 'I60XL' },
      },
    } as const;

    /**
     * Đang lọc theo ô đó thì nguồn của ô lỗi đúng một lần ở lần tải nền. GET tự phát sau đó (nếu có)
     * đứng chờ để đếm được, cho tới khi gọi `repair()`.
     */
    async function renderBrokenSource(
      name: keyof typeof SOURCES,
      status: number,
      queryClient = createTestQueryClient(),
    ) {
      const source = SOURCES[name];
      let phase: 'ok' | 'broken' | 'waiting' = 'ok';
      const api = mockEquipmentApi({
        handler: ({ path }) => {
          if (path !== source.path || phase === 'ok') return NOT_HANDLED;
          if (phase === 'waiting') return createDeferred<void>().promise;
          phase = 'waiting';
          throw status === 500 ? apiError(500, 'INTERNAL_ERROR') : denied(status);
        },
      });
      const view = renderEquipment({ queryClient });
      await waitForRows([101]);
      await source.apply();
      await waitForSafe(
        () => queryIs(api.gets('/equipment').at(-1)?.query, { ...FIRST_PAGE, ...source.applied }),
        'Phải lọc theo ô đang kiểm',
      );
      await waitForRows([101]);
      phase = 'broken';
      refetchInBackground(view.queryClient, source.key);
      await waitForSafe(
        () => screen.queryByTestId(source.testId) !== null,
        'Phải báo lỗi ở đúng ô',
      );
      return { ...api, ...view, source, repair: () => (phase = 'ok') };
    }

    it.each([
      ['station', 403],
      ['branch', 403],
      ['sla', 403],
      ['catalog', 403],
      ['station', 404],
      ['branch', 404],
      ['station', 500],
    ] as const)(
      '12-S11: nguồn %s lỗi %i thì khóa riêng ô đó, giá trị đang lọc có nhãn trung tính',
      async (name, status) => {
        const { source } = await renderBrokenSource(name, status);
        const [vietnamese, english] = source.labels;
        expectSafe(control(vietnamese).disabled, 'Ô của nguồn lỗi phải khóa');
        expectSafe(
          control(vietnamese).value === 'Giá trị đang lọc',
          'Giá trị đang lọc phải có nhãn trung tính, không phải id hay tên cũ',
        );
        expectSafe(!control('Dòng máy').disabled, 'Ô khác phải dùng được');
        expectExactIdSet(rowIds(), [101], 'Danh sách phải còn dòng');
        await act(() => i18n.changeLanguage('en'));
        expectSafe(
          control(english).value === 'Current filter value',
          'Nhãn trung tính phải theo tiếng Anh',
        );
      },
    );

    it.each([403, 404])(
      '12-S11: chi nhánh đã có dữ liệu rồi lỗi %i thì chỉ cache chi nhánh của khách đó bị xóa',
      async (status) => {
        const branchesOf21 = ['customers', 'listBranches', ME_ID, 21];
        const others = [makeBranch({ id: 41, customer_id: 21, name: 'Nhánh B' })];
        const queryClient = createTestQueryClient();
        queryClient.setQueryData(branchesOf21, others);
        const { source } = await renderBrokenSource('branch', status, queryClient);
        await settle();
        expectSafe(
          queryClient.getQueryData(source.key) === undefined,
          'Cache chi nhánh của khách bị từ chối phải bị xóa',
        );
        expectSafe(
          queryClient.getQueryData(branchesOf21) === others,
          'Cache chi nhánh của khách khác không được bị xóa theo',
        );
      },
    );

    it.each([
      ['station', 403],
      ['branch', 403],
      ['sla', 403],
      ['catalog', 403],
      ['branch', 404],
      ['station', 500],
    ] as const)(
      '12-S11: nguồn %s lỗi %i, Thử lại gửi đúng một GET của nguồn đó và mở lại ô',
      async (name, status) => {
        const { source, requests, gets, repair } = await renderBrokenSource(name, status);
        await settle();
        // Một GET lúc mở, một GET tải nền bị lỗi.
        expectSafe(gets(source.path).length === 2, 'Chưa bấm Thử lại thì không được tự đọc lại');
        repair();
        const before = requests.length;
        fireEvent.click(
          within(screen.getByTestId(source.testId)).getByRole('button', { name: 'Thử lại' }),
        );
        await waitForSafe(() => !control(source.labels[0]).disabled, 'Ô phải mở lại');
        await settle();
        expectSafe(
          requests.length === before + 1 && requests.at(-1)?.path === source.path,
          'Thử lại chỉ được gửi một GET của đúng nguồn đó',
        );
        expectSafe(screen.queryByTestId(source.testId) === null, 'Lỗi của ô phải mất');
      },
    );

    it.each([
      [500, 'Máy I60XL'],
      [403, 'I60XL'],
      [404, 'I60XL'],
    ] as const)(
      '12-12: danh mục đã tải được, tải nền lỗi %i thì cột trong bảng hiện "%s"',
      async (status, shown) => {
        await renderBrokenSource('catalog', status);
        await settle();
        expectSafe(
          cell(101, 'Loại máy') === shown,
          'Lỗi 500 giữ nhãn cũ, bị từ chối thì hiện mã thô',
        );
      },
    );
  });

  it('12-S12: [Hồi quy] chi nhánh của khách A về sau khách B thì ô chi nhánh là của B', async () => {
    const heldA = createDeferred<void>();
    const heldB = createDeferred<void>();
    const { gets } = mockEquipmentApi({
      handler: ({ path }, serve) => {
        if (path === '/customers/20/branches') return heldA.promise.then(serve);
        if (path === '/customers/21/branches') return heldB.promise.then(serve);
        return NOT_HANDLED;
      },
    });
    renderEquipment();
    await waitForRows([101]);
    await pick('Khách hàng', 'Khách Hai Mươi');
    await waitForSafe(
      () => gets('/customers/20/branches').length === 1,
      'GET chi nhánh của khách A phải đang chờ',
    );
    await pick('Khách hàng', 'Khách Hai Mốt');
    await waitForSafe(
      () => gets('/customers/21/branches').length === 1,
      'GET chi nhánh của khách B phải đang chờ',
    );
    heldB.resolve();
    await waitForSafe(() => !control('Chi nhánh').disabled, 'Chi nhánh của khách B phải tải xong');
    heldA.resolve();
    await settle();
    fireEvent.click(control('Chi nhánh'));
    expectExactIdSet(optionLabels('Chi nhánh'), ['Tất cả', 'Nhánh B'], 'Chi nhánh của khách B');
    expectSafe(
      gets('/equipment').at(-1)?.query['branch_id'] === undefined,
      'Lọc chi nhánh phải đã bỏ',
    );
    expectSafe(!pageShows('Giá trị đang lọc'), 'Không còn chi nhánh nào đang lọc');
  });
});
