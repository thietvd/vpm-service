import { act, fireEvent, screen } from '@testing-library/react';
import {
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailState,
  type Permission,
} from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  clickButton,
  control,
  currentPage,
  describedBy,
  FIRST_PAGE,
  mailboxSession,
  makeEmail,
  manyEmails,
  ME_ID,
  mockMailboxApi,
  NOT_HANDLED,
  openPage,
  optionLabels,
  pageShows,
  pick,
  queryIs,
  renderMailbox,
  rowIds,
  settle,
  setupMailboxTests,
  typeText,
  waitForRows,
} from '../../../test/helpers/mailbox';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import { buildManagementNavItems } from '../../layout/nav-items';
import { mailboxKeys } from '../../queries/mailbox';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';

const SEARCH = 'Tìm thư';
const STATE = 'Lọc theo trạng thái';
const REASON = 'Lọc theo lý do';
const FROM = 'Nhận từ ngày';
const TO = 'Đến ngày';
const TMS = 'Thư TMS không khớp ticket';

const search = (text: string) => {
  typeText(SEARCH, text);
  fireEvent.submit(control(SEARCH).form!);
};
const toggleTms = () => fireEvent.click(control(TMS));

/** Đứng sẵn ở trang 2 rồi mới lọc, để thấy lọc đưa về trang 1. */
async function openSecondPage() {
  const api = mockMailboxApi({
    emails: manyEmails({ state: 'LOI', reason: 'RE_FW', lifecycle: 'TMS_KHONG_KHOP' }),
  });
  const view = renderMailbox();
  await openPage(2);
  await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');
  return { ...api, ...view };
}

/** Chờ thêm đúng một GET danh sách rồi trả tham số của nó. */
async function nextQuery(api: ReturnType<typeof mockMailboxApi>, action: () => unknown) {
  const before = api.gets('/emails').length;
  await action();
  await waitForSafe(() => api.gets('/emails').length === before + 1, 'Phải gửi một GET mới');
  await settle();
  expectSafe(api.gets('/emails').length === before + 1, 'Không được gửi thêm GET');
  return api.gets('/emails')[before]?.query;
}

/** Nhiều ca vẽ lại 50 dòng nhiều lần, máy đang tải nặng thì quá 5 giây mặc định. */
const SLOW = { timeout: 15_000 };

describe('EM-01 MailboxPage', SLOW, () => {
  setupMailboxTests();

  it.each([
    ['có email.handle', ['email.handle'] as Permission[], true],
    ['thiếu email.handle', ['customer.view', 'audit.view'] as Permission[], false],
  ] as const)('T05-01: người %s thấy menu và vào trang đúng quyền', (_label, permissions, ok) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expect(canEnter('/hop-thu', me, managementRoutes)).toBe(ok);
    expect(canEnter('/hop-thu/301', me, managementRoutes)).toBe(ok);
    const item = buildManagementNavItems(managementRoutes).find(({ path }) => path === '/hop-thu');
    expectSafe(
      item !== undefined && item.order === 5 && hasRouteAccess(me, item.access) === ok,
      'Mục menu phải ở thứ tự 5 và theo quyền vào trang',
    );
  });

  it.each(['/hop-thu', '/hop-thu/301'])(
    'T05-01: thiếu email.handle thì %s không gọi API thư',
    async (path) => {
      const { mailGets } = mockMailboxApi();
      renderMailbox(path, { session: mailboxSession(['customer.view']) });
      await settle();
      expectSafe(mailGets().length === 0, 'Không được gọi API thư');
      expectSafe(!pageShows('Thư mẫu 301'), 'Không được hiện thư');
    },
  );

  it('hiện đủ cột của một thư, tiêu đề trống thì có chữ thay', async () => {
    mockMailboxApi({
      emails: [
        makeEmail({ state: 'HANG_DOI_TAY', reason: 'NHIEU_THIET_BI' }),
        makeEmail({ id: 302, subject: '', equipment: null, step: null, reference_no: null }),
      ],
    });
    renderMailbox();
    await waitForRows([301, 302]);
    const cells = (id: number) =>
      Array.from(screen.getByTestId(`email-row-${id}`).children, (item) => item.textContent);
    expectSafeEqual(
      cells(301),
      [
        '20/12/2026 09:30',
        'Thư mẫu 301',
        'Chờ xử lý tayKhớp nhiều máy',
        'INC0000000001',
        'Assigned',
        '00900001Trạm Mẫu',
        'tms.mau@example.com',
        'Chi tiết',
      ],
      'Dòng đủ dữ liệu phải hiện đúng từng cột',
    );
    expectSafeEqual(
      cells(302).slice(1, 6),
      ['(Thư không có tiêu đề)', 'Đã phân tích', '—', '—', '00900001'],
      'Dòng thiếu dữ liệu phải có chữ thay',
    );
    expectSafe(
      document.querySelector('[data-testid="mailbox-total"]')?.textContent === 'Tổng 2 thư',
      'Phải hiện tổng số thư',
    );
  });

  it.each([
    ['trạng thái', () => pick(STATE, 'Lỗi xử lý'), { state: 'LOI' }],
    ['lý do', () => pick(REASON, 'Thư trả lời hoặc chuyển tiếp'), { reason: 'RE_FW' }],
    ['thư TMS', toggleTms, { lifecycle: 'TMS_KHONG_KHOP' }],
    ['từ khóa', () => search('  Thư mẫu '), { q: 'Thư mẫu' }],
    ['từ ngày', () => typeText(FROM, '2026-12-01'), { received_from: '2026-12-01' }],
    ['đến ngày', () => typeText(TO, '2026-12-27'), { received_to: '2026-12-27' }],
  ] as const)(
    'T05-02: lọc %s gửi đúng tham số và về trang 1',
    async (_label, applyFilter, expected) => {
      const api = await openSecondPage();
      const query = await nextQuery(api, applyFilter);
      expectSafe(
        queryIs(query, { ...FIRST_PAGE, ...expected }),
        'Chỉ được thêm đúng một khóa và về trang 1',
      );
      expectSafe(currentPage() === '1', 'Nút trang phải về 1');
      expectSafe(api.router().search === '', 'Địa chỉ không được chứa bộ lọc');
    },
  );

  it('T05-02: các ô lọc kết hợp được, xóa lọc thì về mặc định', async () => {
    const api = await openSecondPage();
    await nextQuery(api, () => pick(STATE, 'Lỗi xử lý'));
    await nextQuery(api, () => pick(REASON, 'Thư trả lời hoặc chuyển tiếp'));
    await nextQuery(api, toggleTms);
    await nextQuery(api, () => typeText(FROM, '2026-12-01'));
    await nextQuery(api, () => typeText(TO, '2026-12-01'));
    const query = await nextQuery(api, () => search('Thư mẫu'));
    expectSafe(
      queryIs(query, {
        ...FIRST_PAGE,
        state: 'LOI',
        reason: 'RE_FW',
        lifecycle: 'TMS_KHONG_KHOP',
        received_from: '2026-12-01',
        received_to: '2026-12-01',
        q: 'Thư mẫu',
      }),
      'Phải gửi đủ mọi bộ lọc',
    );

    await openPage(2);
    await waitForSafe(() => currentPage() === '2', 'Phải sang trang 2');
    // Lọc rỗng ở trang 1 đã có trong cache, nên kiểm trên màn và bằng một GET sau đó.
    await clickButton('Xóa bộ lọc');
    await settle();
    expectSafe(
      control(STATE).value === 'Tất cả trạng thái' &&
        control(REASON).value === 'Tất cả lý do' &&
        !control(TMS).checked &&
        [SEARCH, FROM, TO].every((label) => control(label).value === ''),
      'Mọi ô lọc phải về mặc định',
    );
    expectSafe(currentPage() === '1', 'Xóa lọc phải về trang 1');
    const after = await nextQuery(api, () => search('301'));
    expectSafe(queryIs(after, { ...FIRST_PAGE, q: '301' }), 'Không được còn bộ lọc cũ');
  });

  it('gõ từ khóa mà chưa bấm Tìm thì chưa gửi GET', async () => {
    const { gets } = mockMailboxApi();
    renderMailbox();
    await waitForRows([301]);
    typeText(SEARCH, 'Thư');
    await settle();
    expectSafe(gets('/emails').length === 1, 'Chưa bấm Tìm thì không được gửi GET');
    expectSafe(control(SEARCH).maxLength === 200, 'Ô tìm chỉ nhận 200 ký tự');
  });

  it('ô trạng thái và lý do hiện đủ mã, không có mã thô', async () => {
    mockMailboxApi();
    renderMailbox();
    await waitForRows([301]);
    for (const [label, size] of [
      [STATE, EMAIL_STATES.length],
      [REASON, SKIP_REASONS.length + MANUAL_QUEUE_REASONS.length],
    ] as const) {
      fireEvent.click(control(label));
      const labels = optionLabels(label);
      expectSafe(new Set(labels).size === size + 1, 'Phải đủ lựa chọn, không trùng nhãn');
      expectSafe(!labels.some((item) => /_|Không rõ/.test(item)), 'Không được hiện mã thô');
      fireEvent.click(control(label));
    }
  });

  it.each([
    ['từ ngày sau đến ngày', '2026-12-10', '2026-12-09', TO, 'Đến ngày phải bằng hoặc sau'],
    ['từ ngày ngoài khoảng cho phép', '0001-01-01', '', FROM, 'Ngày không hợp lệ.'],
  ])('ngày sai (%s) thì báo tại ô, không gửi GET sai', async (_label, from, to, field, text) => {
    const api = mockMailboxApi();
    renderMailbox();
    await waitForRows([301]);
    if (to !== '') {
      await nextQuery(api, () => typeText(TO, to));
    }
    const before = api.gets('/emails').length;
    typeText(FROM, from);
    await settle();
    expectSafe(describedBy(field).includes(text), 'Lỗi phải hiện tại ô sai');
    expectSafe(api.gets('/emails').length === before, 'Không được gửi GET sai');
    expectSafe(rowIds().length === 0, 'Không được hiện danh sách của bộ lọc khác');

    const query = await nextQuery(api, () => typeText(FROM, '2026-12-08'));
    expectSafe(
      queryIs(query, {
        ...FIRST_PAGE,
        received_from: '2026-12-08',
        ...(to !== '' ? { received_to: to } : {}),
      }),
      'Sửa đúng thì gửi lại',
    );
  });

  it('T05-03: đổi phạm vi khi GET đang chờ thì dữ liệu cũ không hiện và không vào cache', async () => {
    const pending = createDeferred<void>();
    mockMailboxApi({
      handler: ({ path }, serve) =>
        path === '/emails' ? pending.promise.then(serve) : NOT_HANDLED,
    });
    const { session, queryClient } = renderMailbox();
    await waitForSafe(
      () => queryClient.isFetching({ queryKey: ['mailbox', 'list'] }) === 1,
      'GET danh sách phải đang chờ',
    );

    session.bumpScopeGeneration();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await settle();

    expectSafe(rowIds().length === 0, 'Dữ liệu của phạm vi cũ không được hiện');
    expectSafe(
      queryClient.getQueryData(mailboxKeys.list(ME_ID, FIRST_PAGE)) === undefined,
      'Dữ liệu của phạm vi cũ không được vào cache',
    );
  });

  it.each([
    [403, 'FORBIDDEN'],
    [500, 'INTERNAL_ERROR'],
  ])('GET danh sách trả %i thì báo lỗi, thử lại được', async (status, code) => {
    let isBroken = true;
    mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails' && isBroken) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    renderMailbox();
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    expectSafe(rowIds().length === 0, 'Không được hiện danh sách');
    isBroken = false;
    await clickButton('Thử lại');
    await waitForRows([301]);
  });

  it('thư giảm còn ít trang hơn thì lùi về trang cuối', async () => {
    const emails = manyEmails();
    mockMailboxApi({ emails });
    renderMailbox();
    await openPage(3);
    await waitForRows([401]);
    await openPage(2);
    await waitForSafe(() => rowIds().length === 50, 'Trang 2 phải hiện');
    emails.length = 60;
    await openPage(3);
    await waitForSafe(() => rowIds().length === 10, 'Phải lùi về trang cuối còn thư');
    expectSafe(currentPage() === '2', 'Nút trang phải là trang cuối');
  });
});

describe('EM-01: lọc theo địa chỉ, bản nhớ và lọc đã lưu', SLOW, () => {
  setupMailboxTests();

  const SAVED = { filters_json: { state: 'BO_QUA', reason: 'RE_FW' } };
  const SAVED_QUERY = { ...FIRST_PAGE, state: 'BO_QUA', reason: 'RE_FW' };

  /** Bản nhớ của đúng lần mở màn này, như khi quay lại từ chi tiết. */
  function clientWithView(state: EmailState | null, page: number) {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['preferences', 'view', ME_ID, 0, 'EM-01', 'default'], {
      page,
      filters: { state, reason: null, tmsOnly: false, q: '', from: '', to: '' },
    });
    return queryClient;
  }

  it('T05-12: ?state= thắng bản nhớ và lọc đã lưu, ô khác về mặc định, không ghi vào lọc đã lưu', async () => {
    const { gets, preferenceWrites } = mockMailboxApi({
      emails: manyEmails({ state: 'LOI' }),
      preference: SAVED,
    });
    const { router } = renderMailbox('/hop-thu?state=LOI', {
      queryClient: clientWithView('BO_QUA', 2),
    });
    await waitForSafe(() => rowIds().length === 50, 'Danh sách phải hiện');
    await settle();
    expectSafe(
      gets('/emails').length === 1 &&
        queryIs(gets('/emails')[0]?.query, { ...FIRST_PAGE, state: 'LOI' }),
      'Chỉ được lọc theo trạng thái trên địa chỉ',
    );
    expectSafe(control(STATE).value === 'Lỗi xử lý', 'Ô lọc phải theo địa chỉ');
    expectSafe(preferenceWrites().length === 0, 'Không được ghi vào lọc đã lưu');
    expectSafe(router().search === '?state=LOI', 'Chưa đổi lọc thì địa chỉ giữ nguyên');
  });

  it('T05-12: ?state= cùng trạng thái với bản nhớ thì giữ trang của bản nhớ', async () => {
    const { gets } = mockMailboxApi({ emails: manyEmails({ state: 'LOI' }), preference: SAVED });
    renderMailbox('/hop-thu?state=LOI', { queryClient: clientWithView('LOI', 2) });
    await waitForSafe(() => rowIds()[0] === 351, 'Phải mở đúng trang 2');
    expectSafe(
      queryIs(gets('/emails')[0]?.query, { page: 2, page_size: 50, state: 'LOI' }),
      'GET đầu tiên phải là trang 2',
    );
  });

  it('T05-12: không có ?state= thì bản nhớ thắng lọc đã lưu', async () => {
    const { gets } = mockMailboxApi({ emails: manyEmails({ state: 'LOI' }), preference: SAVED });
    renderMailbox('/hop-thu', { queryClient: clientWithView('LOI', 2) });
    await waitForSafe(() => rowIds()[0] === 351, 'Phải mở đúng trang 2');
    expectSafe(
      queryIs(gets('/emails')[0]?.query, { page: 2, page_size: 50, state: 'LOI' }),
      'GET đầu tiên phải theo bản nhớ',
    );
  });

  it.each(['/hop-thu', '/hop-thu?state=XYZ', '/hop-thu?state='])(
    'T05-12: %s không có trạng thái dùng được thì theo lọc đã lưu, chỉ một GET',
    async (path) => {
      const { gets } = mockMailboxApi({ preference: SAVED });
      renderMailbox(path);
      await waitForSafe(() => gets('/emails').length > 0, 'Phải gửi GET danh sách');
      await settle();
      expectSafe(
        gets('/emails').length === 1 && queryIs(gets('/emails')[0]?.query, SAVED_QUERY),
        'GET duy nhất phải theo lọc đã lưu',
      );
    },
  );

  it('T05-12: người dùng đổi lọc thì bỏ ?state= khỏi địa chỉ, không thêm mục lịch sử', async () => {
    const api = mockMailboxApi({ emails: manyEmails({ state: 'LOI', reason: 'RE_FW' }) });
    const { router } = renderMailbox('/tai-khoan');
    act(() => router().navigate('/hop-thu?state=LOI'));
    await waitForSafe(() => rowIds().length === 50, 'Danh sách phải hiện');
    const query = await nextQuery(api, () => pick(REASON, 'Thư trả lời hoặc chuyển tiếp'));
    expectSafe(
      queryIs(query, { ...FIRST_PAGE, state: 'LOI', reason: 'RE_FW' }),
      'Lọc đang có phải được giữ',
    );
    expectSafe(
      router().pathname === '/hop-thu' && router().search === '',
      'Địa chỉ phải bỏ trạng thái',
    );
    act(() => router().navigate(-1));
    await waitForSafe(() => router().pathname === '/tai-khoan', 'Phải quay về trang trước đó');
  });

  it('T05-12: đang mở mà địa chỉ đổi sang trạng thái khác thì lọc theo trạng thái mới, trang 1', async () => {
    const api = mockMailboxApi({
      emails: [
        ...manyEmails({ state: 'LOI' }),
        ...manyEmails({ state: 'TRUNG' }).map((item) => ({ ...item, id: item.id + 200 })),
      ],
    });
    const { router } = renderMailbox('/hop-thu?state=LOI');
    await openPage(2);
    await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');
    const query = await nextQuery(api, () => act(() => router().navigate('/hop-thu?state=TRUNG')));
    expectSafe(queryIs(query, { ...FIRST_PAGE, state: 'TRUNG' }), 'Phải lọc theo địa chỉ mới');
    expectSafe(control(STATE).value === 'Trùng lặp', 'Ô lọc phải theo địa chỉ mới');

    act(() => router().navigate(-1));
    await waitForSafe(() => rowIds()[0] === 351, 'Quay lại phải thấy lọc và trang cũ');
    expectSafe(currentPage() === '2', 'Quay lại phải giữ trang');
  });

  /** Hai lần 101 thư: khớp `?state=LOI` (id 301 trở đi) và khớp lọc đã lưu (id 501 trở đi). */
  const twoListsOfMail = () => [
    ...manyEmails({ state: 'LOI' }),
    ...manyEmails({ state: 'BO_QUA', reason: 'RE_FW' }).map((item) => ({
      ...item,
      id: item.id + 200,
    })),
  ];
  const isView = (state: string, reason: string, page: string, firstId: number) =>
    control(STATE).value === state &&
    control(REASON).value === reason &&
    currentPage() === page &&
    rowIds()[0] === firstId;

  it.each(['/hop-thu', '/hop-thu?state=XYZ'])(
    'T05-12: đang mở ?state=LOI mà sang %s thì theo lọc đã lưu, trang 1; Back, Forward giữ từng lần xem',
    async (path) => {
      const { gets, preferenceWrites } = mockMailboxApi({
        emails: twoListsOfMail(),
        preference: SAVED,
      });
      const { router } = renderMailbox('/hop-thu?state=LOI');
      await openPage(2);
      await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');

      act(() => router().navigate(path));
      await waitForSafe(
        () => isView('Bỏ qua', 'Thư trả lời hoặc chuyển tiếp', '1', 501),
        'Phải theo lọc đã lưu, trang 1',
      );
      await openPage(2);
      await waitForSafe(() => rowIds()[0] === 551, 'Trang 2 của lọc đã lưu phải hiện');

      act(() => router().navigate(-1));
      await waitForSafe(
        () => isView('Lỗi xử lý', 'Tất cả lý do', '2', 351),
        'Back phải thấy lọc theo địa chỉ, trang 2',
      );
      act(() => router().navigate(1));
      await waitForSafe(
        () => isView('Bỏ qua', 'Thư trả lời hoặc chuyển tiếp', '2', 551),
        'Forward phải thấy lọc đã lưu, trang 2',
      );
      await settle();
      expectSafeEqual(
        gets('/emails').map(({ query }) => query),
        [
          { ...FIRST_PAGE, state: 'LOI' },
          { ...FIRST_PAGE, state: 'LOI', page: 2 },
          SAVED_QUERY,
          { ...SAVED_QUERY, page: 2 },
          // Back rồi Forward: mỗi lần tải lại đúng trang đang thấy.
          { ...FIRST_PAGE, state: 'LOI', page: 2 },
          { ...SAVED_QUERY, page: 2 },
        ],
        'Mỗi GET phải đúng toàn bộ tham số, không có GET thừa',
      );
      expectSafe(preferenceWrites().length === 0, 'Không được ghi vào lọc đã lưu');
    },
  );

  // Bấm lại menu khi đang ở `/hop-thu`: `Link` cùng địa chỉ dùng `replace`.
  it.each([
    ['/hop-thu', '/hop-thu'],
    ['/hop-thu?state=TRUNG', '/hop-thu'],
    ['/hop-thu?state=TRUNG', '/hop-thu?state=XYZ'],
  ])(
    'T05-12: ở %s đã đổi lọc, sang trang 2, mà nơi khác replace sang %s thì theo lọc đã lưu, trang 1',
    async (path, target) => {
      const { gets } = mockMailboxApi({ emails: twoListsOfMail(), preference: SAVED });
      const { router } = renderMailbox(path);
      await waitForSafe(() => gets('/emails').length === 1, 'Phải gửi GET danh sách');
      await settle();
      await pick(REASON, 'Tất cả lý do');
      await pick(STATE, 'Lỗi xử lý');
      await openPage(2);
      await waitForSafe(
        () => isView('Lỗi xử lý', 'Tất cả lý do', '2', 351) && router().search === '',
        'Lọc người dùng chọn phải được giữ',
      );

      const before = gets('/emails').length;
      act(() => router().navigate(target, { replace: true }));
      await waitForSafe(
        () => isView('Bỏ qua', 'Thư trả lời hoặc chuyển tiếp', '1', 501),
        'Phải theo lọc đã lưu, trang 1',
      );
      await settle();
      expectSafe(
        gets('/emails')
          .slice(before)
          .every(({ query }) => queryIs(query, SAVED_QUERY)),
        'Không được gửi GET theo lọc cũ',
      );
    },
  );

  it('T05-12: vừa đổi lọc mà địa chỉ đổi tiếp ngay thì theo lọc đã lưu', async () => {
    const { gets } = mockMailboxApi({ emails: twoListsOfMail(), preference: SAVED });
    const { router } = renderMailbox('/hop-thu?state=LOI');
    await waitForSafe(() => rowIds()[0] === 301, 'Danh sách phải hiện');
    act(() => {
      fireEvent.click(buttons('Tìm')[0]!);
      router().navigate('/hop-thu', { replace: true });
    });
    await waitForSafe(
      () => isView('Bỏ qua', 'Thư trả lời hoặc chuyển tiếp', '1', 501),
      'Phải theo lọc đã lưu, trang 1',
    );
    await settle();
    expectSafe(
      queryIs(gets('/emails').at(-1)?.query, SAVED_QUERY),
      'GET cuối phải theo lọc đã lưu',
    );
  });

  it('T05-12: sang /hop-thu khi lọc đã lưu còn đang tải thì chờ, không gửi GET sai', async () => {
    const pending = createDeferred<void>();
    const { gets } = mockMailboxApi({
      emails: twoListsOfMail(),
      preference: SAVED,
      handler: ({ path }, serve) =>
        path === '/me/preferences' ? pending.promise.then(serve) : NOT_HANDLED,
    });
    const { router } = renderMailbox('/hop-thu?state=LOI');
    await waitForSafe(() => rowIds()[0] === 301, 'Danh sách phải hiện');

    act(() => router().navigate('/hop-thu'));
    await settle();
    expectSafe(gets('/emails').length === 1, 'Chưa có lọc đã lưu thì chưa được gửi GET');
    expectSafe(rowIds().length === 0, 'Không được hiện danh sách của địa chỉ cũ');

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitForSafe(() => rowIds()[0] === 501, 'Phải hiện theo lọc đã lưu');
    expectSafeEqual(
      gets('/emails').map(({ query }) => query),
      [{ ...FIRST_PAGE, state: 'LOI' }, SAVED_QUERY],
      'GET sau khi chờ phải theo lọc đã lưu',
    );
  });

  it('T05-12: mở bằng ?state= rồi chỉ lưu cột thì giữ lọc đã lưu', async () => {
    const api = mockMailboxApi({ emails: twoListsOfMail(), preference: SAVED });
    const first = renderMailbox('/hop-thu?state=LOI');
    await waitForSafe(() => rowIds()[0] === 301, 'Danh sách phải hiện');
    await clickButton('Cột hiển thị');
    await waitForSafe(() => control('Người gửi').checked, 'Hộp chọn cột phải mở');
    fireEvent.click(control('Người gửi'));
    await clickButton('Lưu tùy chọn');
    await waitForSafe(() => api.preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    expectSafeEqual(
      api.preferenceWrites()[0]?.body,
      {
        screen_code: 'EM-01',
        columns_json: ['received_at', 'state', 'reference_no', 'step', 'equipment'],
        filters_json: SAVED.filters_json,
      },
      'Thân PUT phải có cột mới và giữ lọc đã lưu',
    );
    await settle();
    first.unmount();

    const before = api.gets('/emails').length;
    renderMailbox();
    await waitForSafe(() => api.gets('/emails').length > before, 'Mở lại phải gửi GET');
    expectSafe(
      queryIs(api.gets('/emails')[before]?.query, SAVED_QUERY),
      'Mở lại phải lọc theo hai khóa đã lưu',
    );
  });

  it.each([
    ['/hop-thu', { q: 'Thư mẫu' }],
    ['/hop-thu?state=LOI', { state: 'LOI' }],
  ])('mở chi tiết từ %s rồi quay lại thì giữ lọc và trang', async (path, filter) => {
    const { gets } = mockMailboxApi({ emails: manyEmails({ state: 'LOI' }), preference: SAVED });
    const { router } = renderMailbox(path, {
      queryClient: path === '/hop-thu' ? clientWithView(null, 1) : createTestQueryClient(),
    });
    await waitForSafe(() => rowIds().length === 50, 'Danh sách phải hiện');
    if ('q' in filter) {
      search('Thư mẫu');
    }
    await openPage(2);
    await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');
    await clickButton('Xem chi tiết thư Thư mẫu 351');
    await waitForSafe(() => router().pathname === '/hop-thu/351', 'Phải mở chi tiết');
    expectSafe(router().search === '', 'Địa chỉ chi tiết không mang bộ lọc');

    act(() => router().navigate(-1));
    await waitForSafe(() => rowIds()[0] === 351, 'Quay lại phải thấy trang 2');
    await settle();
    expectSafe(
      queryIs(gets('/emails').at(-1)?.query, { page: 2, page_size: 50, ...filter }),
      'GET sau khi quay lại phải giữ lọc và trang',
    );
  });

  it('T05-13: lưu lọc rồi mở lại thì đủ trạng thái, lý do, thư TMS; không lưu từ khóa và ngày', async () => {
    const api = mockMailboxApi();
    const first = renderMailbox();
    await waitForRows([301]);
    await pick(STATE, 'Bỏ qua');
    await pick(REASON, 'Thư trả lời hoặc chuyển tiếp');
    toggleTms();
    typeText(FROM, '2026-12-01');
    search('Thư');
    await clickButton('Cột hiển thị');
    await clickButton('Lưu tùy chọn');
    await waitForSafe(() => api.preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    expectSafeEqual(
      api.preferenceWrites()[0]?.body,
      {
        screen_code: 'EM-01',
        columns_json: ['received_at', 'state', 'reference_no', 'step', 'equipment', 'sender'],
        filters_json: { state: 'BO_QUA', reason: 'RE_FW', lifecycle: 'TMS_KHONG_KHOP' },
      },
      'Thân PUT phải đủ ba khóa lọc và không có khóa khác',
    );
    await settle();
    first.unmount();

    const before = api.gets('/emails').length;
    renderMailbox();
    await waitForSafe(() => api.gets('/emails').length > before, 'Mở lại phải gửi GET');
    expectSafe(
      queryIs(api.gets('/emails')[before]?.query, {
        ...FIRST_PAGE,
        state: 'BO_QUA',
        reason: 'RE_FW',
        lifecycle: 'TMS_KHONG_KHOP',
      }),
      'Mở lại phải lọc theo ba khóa đã lưu',
    );
    expectSafe(control(TMS).checked, 'Ô thư TMS phải được chọn lại');
  });
});
