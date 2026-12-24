import type { QueryClient } from '@tanstack/react-query';
import type { Permission } from '@vpm/shared';
import { act, fireEvent, within } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  clickReady,
  dialog,
  field,
  hasFieldError,
  makeContact,
  noDialog,
  pageButton,
  saveButton,
  type,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  choose,
  equipmentSession,
  NOT_HANDLED,
  pageShows,
  refetchInBackground,
  settle,
  setupEquipmentTests,
  waitForRows,
  type Captured,
} from '../../../test/helpers/equipment';
import {
  DETAIL_KEY,
  DETAIL_PATH,
  DETAIL_PERMISSIONS,
  factOf,
  makeLog,
  makeModule,
  mockEquipmentDetailApi,
  openDetailPage,
  renderEquipmentDetail,
  shownPanels,
  trafficOf,
} from '../../../test/helpers/equipment-detail';
import {
  cacheHolds,
  makeEquipmentDetail,
  makeSensitiveDetail,
} from '../../../test/helpers/equipment-form';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe, type FakeSessionController } from '../../../test/helpers/session';

const EDIT = 'Sửa thiết bị';
const NOTE = 'Ghi chú';
const CONFLICT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

const isDetailGet = ({ method, path }: Captured) => method === 'GET' && path === DETAIL_PATH;
const pageNote = () => factOf('equipment-basic', NOTE);
const loadLatest = () =>
  within(dialog()).queryByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });
/** Chờ bản mới tải xong rồi bấm, vì nút khóa trong lúc GET đang chạy. */
async function clickLoadLatest(): Promise<void> {
  await waitForSafe(() => loadLatest()?.disabled === false, 'Bản mới phải sẵn sàng');
  fireEvent.click(loadLatest()!);
}

describe('EQ-02, bất đồng bộ: hai người cùng sửa máy', () => {
  setupEquipmentTests();

  it('13-S1: người khác lưu trước thì báo xung đột, tải bản mới rồi lưu lại mang phiên bản mới', async () => {
    const { writes, setDetail } = await openDetailPage();
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    fireEvent.click(saveButton());

    await waitForSafe(() => pageShows(CONFLICT), 'Lệch phiên bản phải báo xung đột');
    expectSafe(field(NOTE).value === 'Của A', 'Chưa tải bản mới thì nháp phải còn');
    await waitForSafe(() => pageNote() === 'Của B', 'Máy chủ phải còn bản của B');
    expectSafe(saveButton().disabled, 'Chưa tải bản mới thì chưa lưu được');
    expectSafe(
      writes().length === 1 && writes()[0]?.body['base_version'] === 1,
      'Chỉ có một lệnh ghi, mang phiên bản lúc mở hộp',
    );

    await clickLoadLatest();
    expectSafe(field(NOTE).value === 'Của B', 'Nháp phải là bản mới');
    expectSafe(!pageShows(CONFLICT), 'Tải bản mới xong thì hết xung đột');
    type(NOTE, 'Của A lần hai');
    fireEvent.click(saveButton());
    await settle();
    expectSafe(
      writes().length === 2 && writes()[1]?.body['base_version'] === 2,
      'Lần lưu sau phải mang phiên bản mới',
    );
    expectSafe(noDialog(), 'Lưu được thì hộp phải đóng');
    await waitForSafe(() => pageNote() === 'Của A lần hai', 'Trang phải hiện bản vừa lưu');
  });

  it('13-S2: [Hồi quy] bản mới chỉ khác giá vẫn báo xung đột, không hiện giá, không ghi đè giá', async () => {
    const { writes, setDetail, queryClient } = await openDetailPage({
      details: [makeSensitiveDetail()],
    });
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeSensitiveDetail({ list_price: 918273645, version: 2 }));
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT), 'Chỉ khác giá vẫn phải báo xung đột');

    await clickLoadLatest();
    const digits = (document.body.textContent ?? '').replace(/[.,\s]/g, '');
    expectSafe(!digits.includes('918273645'), 'Không được hiện số tiền');
    type(NOTE, 'Của A lần hai');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Tải bản mới rồi thì phải lưu được');
    await waitForSafe(() => pageNote() === 'Của A lần hai', 'Trang phải hiện bản vừa lưu');
    expectSafe(
      writes().every(({ body }) => !Object.keys(body).some((key) => key.endsWith('_price'))),
      'Lệnh ghi không được có khóa giá',
    );
    const cached = queryClient.getQueryData<{ list_price?: number }>(DETAIL_KEY);
    expectSafe(cached?.list_price === 918273645, 'Giá của B phải còn nguyên ở máy chủ');
  });

  it('13-S4: [Hồi quy] người khác gắn liên hệ thì vẫn lưu được máy, liên hệ còn nguyên', async () => {
    const { writes, setDetail } = await openDetailPage();
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeEquipmentDetail({ contacts: [makeContact()] }));
    fireEvent.click(saveButton());
    await settle();

    expectSafe(noDialog() && !pageShows(CONFLICT), 'Phải lưu được ngay, không xung đột');
    expectSafe(writes().length === 1, 'Chỉ được gửi một lệnh ghi');
    await waitForSafe(() => pageNote() === 'Của A', 'Trang phải hiện ghi chú vừa lưu');
    expectSafe(pageShows('Liên Hệ Một'), 'Liên hệ người khác gắn phải còn');
  });

  it('13-S5: [Hồi quy] GET nền về bản mới thì nháp và phiên bản gốc của hộp không đổi', async () => {
    const { writes, setDetail, queryClient } = await openDetailPage();
    await clickReady(EDIT);
    type('Model', 'Model của A');
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    act(() => refetchInBackground(queryClient, DETAIL_KEY));
    await waitForSafe(() => pageNote() === 'Của B', 'Trang phía sau phải hiện bản mới');

    expectSafe(field('Model').value === 'Model của A', 'Nháp phải còn nguyên');
    expectSafe(field(NOTE).value === '', 'Bản mới không được tràn vào hộp');
    fireEvent.click(saveButton());
    await settle();
    expectSafe(
      writes()[0]?.body['base_version'] === 1,
      'Hộp phải gửi phiên bản lúc mở, không phải bản GET nền',
    );
  });

  it('13-S6: [Hồi quy] đóng hộp khi đang chờ bản mới rồi mở lại thì lượt cũ không tác động hộp mới', async () => {
    const held = createDeferred<void>();
    let isHolding = false;
    const { gets, setDetail } = await openDetailPage({
      handler: (request, serve) =>
        isHolding && isDetailGet(request)
          ? held.promise.then(() => {
              advanceClock();
              return serve();
            })
          : NOT_HANDLED,
    });
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    setDetail(makeEquipmentDetail({ note: 'Của B', version: 2 }));
    isHolding = true;
    const before = gets(DETAIL_PATH).length;
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(CONFLICT), 'Lệch phiên bản phải báo xung đột');
    await waitForSafe(() => gets(DETAIL_PATH).length === before + 1, 'Phải đang tải bản mới');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Đang chờ bản mới vẫn phải đóng được hộp');

    await clickReady(EDIT);
    expectSafe(!pageShows(CONFLICT), 'Hộp mới không được mang xung đột của lượt trước');
    type(NOTE, 'Nháp lượt mới');
    held.resolve();
    await waitForSafe(() => pageNote() === 'Của B', 'Bản mới phải về tới trang');
    await settle();
    expectSafe(field(NOTE).value === 'Nháp lượt mới', 'Nháp của hộp mới phải còn nguyên');
    expectSafe(!pageShows(CONFLICT) && !saveButton().disabled, 'Hộp mới phải lưu được');
  });
});

describe('EQ-02, bất đồng bộ: máy ra ngoài phạm vi', () => {
  setupEquipmentTests();

  const NOT_FOUND = 'Không tìm thấy dữ liệu yêu cầu.';
  const SERVER_ERROR = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
  const MODULE_CANARY = 'LK-CANARY-1';
  const PRICE_CANARY = '918273645';
  const MODULE_KEY = ['equipment', 'getEquipmentModules', 5, 101];
  const LOG_KEY = ['equipment', 'getEquipmentLog', 5, 101, { page: 1, page_size: 20 }];
  const machine = makeSensitiveDetail({ has_bios_password: true, list_price: 918273645 });

  /** Mở máy có đủ module và nhật ký. `failure` đặt lỗi cho mọi GET chi tiết kế tiếp. */
  async function openMachine() {
    const server = {
      failure: null as [number, string] | null,
      gate: null as Promise<void> | null,
      isPutMissing: false,
    };
    const api = await openDetailPage({
      details: [machine],
      modules: [makeModule({ sparepart_code: MODULE_CANARY })],
      log: [makeLog({ field: 'list_price', old_value: '100', new_value: PRICE_CANARY })],
      handler: (request, serve) => {
        if (request.method === 'PUT' && server.isPutMissing) throw apiError(404, 'NOT_FOUND');
        if (!isDetailGet(request)) return NOT_HANDLED;
        const answer = () => {
          if (server.failure !== null) throw apiError(...server.failure);
          advanceClock();
          return serve();
        };
        return server.gate === null ? answer() : server.gate.then(answer);
      },
    });
    return { ...api, server };
  }

  it.each([
    ['sửa máy', EDIT],
    ['gắn liên hệ', 'Gắn liên hệ'],
    ['xem BIOS', 'Xem mật khẩu BIOS'],
  ])(
    '13-S9: chi tiết 404 khi hộp %s đang mở thì hộp mất, cache sạch, đọc lại được cũng không tự mở',
    async (_name, button) => {
      const { server, requests, gets, queryClient } = await openMachine();
      expectSafe(
        [DETAIL_KEY, MODULE_KEY, LOG_KEY].every(
          (key) => queryClient.getQueryData(key) !== undefined,
        ),
        'Cache phải đang có chi tiết, module và nhật ký',
      );
      await clickReady(button);
      expectSafe(!noDialog(), 'Hộp phải đang mở');

      server.failure = [404, 'NOT_FOUND'];
      const before = requests.length;
      act(() => refetchInBackground(queryClient, DETAIL_KEY));
      await waitForSafe(() => pageShows(NOT_FOUND), 'Trang phải báo không tìm thấy');
      expectSafe(noDialog(), 'Hộp phải mất cùng dữ liệu');
      expectSafe(
        [DETAIL_KEY, MODULE_KEY, LOG_KEY].every(
          (key) => queryClient.getQueryData(key) === undefined,
        ),
        'Cache không được còn chi tiết, module, nhật ký',
      );
      expectSafe(
        ![MODULE_CANARY, PRICE_CANARY].some((text) => cacheHolds(queryClient, text)),
        'Không khóa nào trong cache được giữ dữ liệu của máy đã mất',
      );
      await settle();
      expectSafe(
        trafficOf(requests.slice(before)) === `GET ${DETAIL_PATH}`,
        'Ngoài GET vừa bị từ chối, không được có GET nào',
      );

      server.failure = null;
      const beforeRetry = gets(DETAIL_PATH).length;
      fireEvent.click(pageButton('Thử lại'));
      await waitForSafe(() => shownPanels().length === 7, 'Thử lại được thì phải hiện máy');
      await settle();
      expectSafe(
        gets(DETAIL_PATH).length === beforeRetry + 1,
        'Thử lại phải đọc chi tiết đúng một lần',
      );
      expectSafe(noDialog(), 'Không hộp nào được tự mở lại');
    },
  );

  it('13-S9: [Ca thêm] chi tiết bị từ chối, thử lại đang chờ rồi lỗi 500 thì dữ liệu cũ không hiện lại', async () => {
    const { server, queryClient } = await openMachine();
    server.failure = [403, 'FORBIDDEN'];
    act(() => refetchInBackground(queryClient, DETAIL_KEY));
    await waitForSafe(() => shownPanels().length === 0, 'Bị từ chối thì các khối phải mất');

    const held = createDeferred<void>();
    server.gate = held.promise;
    server.failure = [500, 'INTERNAL_ERROR'];
    fireEvent.click(pageButton('Thử lại'));
    await settle();
    expectSafe(
      shownPanels().length === 0 && !pageShows('SN-0101'),
      'Đang đọc lại không được hiện dữ liệu cũ',
    );
    held.resolve();
    await waitForSafe(() => pageShows(SERVER_ERROR), 'Phải báo lỗi của lần thử lại');
    expectSafe(
      shownPanels().length === 0 && !pageShows('SN-0101'),
      'Đọc lại lỗi không được hiện dữ liệu cũ',
    );
  });

  it('13-7: [Ca thêm] trang lỗi, phiên chưa sẵn sàng thì thử lại không gửi GET', async () => {
    const { requests } = mockEquipmentDetailApi({
      handler: (request) => {
        if (isDetailGet(request)) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    const { session } = renderEquipmentDetail({ session: equipmentSession(DETAIL_PERMISSIONS) });
    await waitForSafe(() => pageShows(SERVER_ERROR), 'Trang phải báo lỗi');
    await settle();

    act(() => session.update({ isRevalidating: true }));
    await settle();
    const before = requests.length;
    fireEvent.click(pageButton('Thử lại'));
    await settle();
    expectSafe(requests.length === before, 'Phiên chưa sẵn sàng không được gửi GET');
  });

  describe('13-S10: lệnh sửa máy trả 404', () => {
    /** Lưu một lần và nhận 404. `isGone` là máy cũng không đọc lại được nữa. */
    async function saveAndGet404(isGone: boolean, edit: () => void | Promise<void>) {
      const { server, writes, gets } = await openMachine();
      server.isPutMissing = true;
      await clickReady(EDIT);
      await edit();
      type(NOTE, 'Của A');
      if (isGone) server.failure = [404, 'NOT_FOUND'];
      const before = gets(DETAIL_PATH).length;
      fireEvent.click(saveButton());
      await settle();
      expectSafe(writes().length === 1, 'Phải gửi đúng một lệnh ghi');
      expectSafe(gets(DETAIL_PATH).length === before + 1, 'Phải đọc lại chi tiết đúng một lần');
    }

    it('13-S10: chi tiết cũng 404 thì đóng hộp, trang báo không tìm thấy', async () => {
      await saveAndGet404(true, () => undefined);
      await waitForSafe(() => shownPanels().length === 0, 'Các khối phải mất');
      expectSafe(noDialog(), 'Hộp phải đóng');
      expectSafe(pageShows(NOT_FOUND), 'Trang phải báo không tìm thấy');
    });

    it('13-S10: máy còn, lần gửi có đổi trạm thì lỗi ở ô trạm', async () => {
      await saveAndGet404(false, async () => {
        await waitForSafe(
          () =>
            !within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Trạm' }).disabled,
          'Ô trạm phải mở',
        );
        choose(dialog(), 'Trạm', 'Trạm Con');
      });
      expectSafe(hasFieldError('Trạm', NOT_FOUND), 'Lỗi phải nằm ở ô trạm');
      expectSafe(field(NOTE).value === 'Của A', 'Nháp phải còn nguyên');
    });

    it('13-S10: máy còn, lần gửi không đổi trạm thì là lỗi chung', async () => {
      await saveAndGet404(false, () => undefined);
      expectSafe(
        within(dialog())
          .queryAllByRole('alert')
          .some((item) => item.textContent?.includes(NOT_FOUND)),
        'Hộp phải hiện lỗi chung',
      );
      expectSafe(!hasFieldError('Trạm', NOT_FOUND), 'Không đổi trạm thì ô trạm không được báo lỗi');
      expectSafe(field(NOTE).value === 'Của A', 'Nháp phải còn nguyên');
    });
  });
});

describe('EQ-02, bất đồng bộ: lệnh ghi về muộn', () => {
  setupEquipmentTests();

  it('13-S7: [Hồi quy] rời màn khi đang lưu, quay lại thì đọc bản mới xong mới mở khóa', async () => {
    const heldPut = createDeferred<void>();
    const heldGet = createDeferred<void>();
    let isHolding = false;
    const { router, writes, gets } = await openDetailPage({
      handler: (request, serve) => {
        if (request.method === 'PUT') return heldPut.promise.then(serve);
        if (!isHolding || !isDetailGet(request)) return NOT_HANDLED;
        return heldGet.promise.then(() => {
          advanceClock();
          return serve();
        });
      },
    });
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Lệnh ghi phải đang chờ');
    act(() => router().navigate('/tai-khoan'));
    await settle();
    heldPut.resolve();
    await settle();
    expectSafe(router().pathname === '/tai-khoan', 'Ghi xong không được kéo người dùng về màn cũ');
    expectSafe(!pageShows('Đã lưu'), 'Màn khác không được hiện thông báo của màn cũ');

    isHolding = true;
    const before = gets(DETAIL_PATH).length;
    act(() => router().navigate(-1));
    await waitForSafe(() => shownPanels().length === 7, 'Quay lại phải hiện máy');
    await settle();
    expectSafe(gets(DETAIL_PATH).length === before + 1, 'Quay lại phải đọc bản mới đúng một lần');
    expectSafe(pageButton(EDIT).disabled, 'Bản mới chưa về thì nút sửa phải khóa');
    heldGet.resolve();
    await waitForSafe(() => !pageButton(EDIT).disabled, 'Bản mới về thì nút sửa phải mở');
    expectSafe(pageNote() === 'Của A', 'Trang phải hiện bản vừa lưu');
    expectSafe(writes().length === 1, 'Không được ghi lại');
  });

  const CANARY = 'SN-CANARY-CU';
  /** Như clearScope của SessionProvider: tăng thế hệ, hủy, xóa cache rồi dựng lại cây màn. */
  async function switchUser(
    session: FakeSessionController,
    queryClient: QueryClient,
    permissions: Permission[] = DETAIL_PERMISSIONS,
  ): Promise<void> {
    session.bumpScopeGeneration();
    await act(async () => {
      await queryClient.cancelQueries();
      queryClient.clear();
      session.update({ scopeSeq: 1, me: makeMe({ id: 6, roles: ['QL_MAU'], permissions }) });
    });
    await settle();
  }

  it('13-S8: [Hồi quy] lệnh sửa về sau khi đổi người thì không báo, không ghi cache', async () => {
    const held = createDeferred<unknown>();
    const { requests, writes, session, queryClient, router } = await openDetailPage({
      handler: ({ method }) => (method === 'PUT' ? held.promise : NOT_HANDLED),
    });
    await clickReady(EDIT);
    type(NOTE, 'Của A');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Lệnh ghi phải đang chờ');

    await switchUser(session, queryClient);
    await waitForSafe(() => shownPanels().length === 7, 'Người mới phải thấy màn dựng lại');
    expectSafe(noDialog(), 'Hộp của người trước phải mất');
    const before = requests.length;
    held.resolve(makeEquipmentDetail({ serial_no: CANARY, version: 2 }));
    await settle();
    expectSafe(!pageShows('Đã lưu') && !pageShows(CANARY), 'Không được báo việc của người trước');
    expectSafe(!cacheHolds(queryClient, CANARY), 'Phản hồi cũ không được vào cache');
    expectSafe(requests.length === before, 'Phản hồi cũ không được làm màn đọc lại');
    expectSafe(router().pathname === '/thiet-bi/101', 'Phải ở lại màn đang xem');
  });

  it('13-S8: [Hồi quy] lệnh tạo về sau khi đổi người thì không sang chi tiết máy vừa tạo', async () => {
    const held = createDeferred<unknown>();
    const { requests, writes } = mockEquipmentDetailApi({
      handler: ({ method }) => (method === 'POST' ? held.promise : NOT_HANDLED),
    });
    const { session, queryClient, router } = renderEquipmentDetail({
      path: '/thiet-bi',
      session: equipmentSession(DETAIL_PERMISSIONS),
    });
    await waitForRows([101]);
    await clickReady('Tạo thiết bị');
    type('Số S/N', CANARY);
    for (const [label, option] of [
      ['Loại máy', 'Máy I60XL'],
      ['Khách hàng', 'Khách Hai Mươi'],
      ['Trạm', 'Trạm Cha'],
    ] as const) {
      await waitForSafe(
        () => !within(dialog()).getByRole<HTMLInputElement>('combobox', { name: label }).disabled,
        'Ô chọn trong hộp phải mở',
      );
      choose(dialog(), label, option);
    }
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Lệnh tạo phải đang chờ');

    await switchUser(session, queryClient);
    await waitForRows([101]);
    const before = requests.length;
    held.resolve(makeEquipmentDetail({ id: 900, serial_no: CANARY }));
    await settle();
    expectSafe(
      router().pathname === '/thiet-bi',
      'Không được điều hướng theo việc của người trước',
    );
    expectSafe(!pageShows('Đã lưu') && !pageShows(CANARY), 'Không được báo việc của người trước');
    expectSafe(!cacheHolds(queryClient, CANARY), 'Phản hồi cũ không được vào cache');
    expectSafe(requests.length === before, 'Phản hồi cũ không được làm màn đọc lại');
  });
});
