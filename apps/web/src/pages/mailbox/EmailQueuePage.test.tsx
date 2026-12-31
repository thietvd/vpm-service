import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import {
  MANUAL_QUEUE_REASONS,
  type EmailActionResultDto,
  type EmailDetailDto,
  type EmailQueueAlertDto,
  type Permission,
} from '@vpm/shared';
import { startTransition } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import {
  apiError,
  buttons,
  canonicalJson,
  clickButton,
  control,
  currentPage,
  EQUIPMENT,
  mailboxSession,
  makeManual,
  makeQueued,
  ME_ID,
  mockMailboxApi,
  NOT_HANDLED,
  openPage,
  optionLabels,
  pageShows,
  pick,
  renderMailbox,
  rowIds,
  settle,
  setupMailboxTests,
  typeText,
  waitForDetail,
  waitForRows,
} from '../../../test/helpers/mailbox';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import { buildManagementNavItems } from '../../layout/nav-items';
import { equipmentKeys } from '../../queries/equipment';
import {
  currentQueueEpoch,
  mailboxKeys,
  nextQueueView,
  startQueueEpoch,
  useEmailActions,
} from '../../queries/mailbox';
import { settleRefusal, subscribeRefusals } from '../../queries/read-denials';
import * as reviewCache from '../../queries/review-cache';
import i18n from '../../i18n';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';
import { announceLeftScope } from './mail-return';

/**
 * Theo dõi `forbidMails`. Hàm đó gọi `evictReviews` đúng một lần sau khi dọn xong mọi khóa, chỉ còn việc làm mới
 * các khóa thư khác, và trên `EM-02` không việc nào khác gọi `evictReviews`. `onDone` chạy ngay lúc đó, trong cùng
 * nhịp nhận 403.
 */
function spyForbidDone(onDone: (client: QueryClient) => void = () => undefined) {
  const evictReviews = reviewCache.evictReviews;
  return vi.spyOn(reviewCache, 'evictReviews').mockImplementation((client, userId) => {
    evictReviews(client, userId);
    onDone(client);
  });
}

const QUEUE = '/hang-doi-thu';
const realSetImmediate = (globalThis as { setImmediate?: (cb: () => void) => unknown })
  .setImmediate;
const REASON = 'Lọc theo lý do';
const SEARCH = 'Tìm thư';
const WAITING = { handled: false, page: 1, page_size: 50 };
const HANDLED = { ...WAITING, handled: true };
const COUNT_ONLY = { page: 1, page_size: 1 };
const TOO_MANY = 'nhiều hơn mức 10 thư';

const queued = (count: number, overrides: Partial<EmailDetailDto> = {}, firstId = 301) =>
  Array.from({ length: count }, (_, index) =>
    makeQueued({ id: firstId + index, subject: `Thư mẫu ${firstId + index}`, ...overrides }),
  );
const handledMails = (count: number, overrides: Partial<EmailDetailDto> = {}) =>
  queued(count, { manual: makeManual(), ...overrides }, 501);

const search = (text: string) => {
  typeText(SEARCH, text);
  fireEvent.submit(control(SEARCH).form!);
};
const tab = (name: 'waiting' | 'handled') => screen.queryByTestId(`queue-tab-${name}`);
const tabNames = () => [tab('waiting')?.textContent, tab('handled')?.textContent];
const openTab = (name: 'waiting' | 'handled') => fireEvent.click(tab(name)!);
const isTabOpen = (name: 'waiting' | 'handled') =>
  tab(name)?.getAttribute('aria-selected') === 'true';

/** Mọi GET hàng đợi từ `from`, không kể thứ tự vì các GET cùng đi một lúc. */
function expectGets(
  api: ReturnType<typeof mockMailboxApi>,
  expected: object[],
  message: string,
  from = 0,
) {
  const sorted = (items: object[]) => items.map((item) => canonicalJson(item)).sort();
  expectSafeEqual(
    sorted(
      api
        .gets('/emails/queue')
        .slice(from)
        .map(({ query }) => query),
    ),
    sorted(expected),
    message,
  );
}

const SLOW = { timeout: 15_000 };

describe('EM-02 EmailQueuePage', SLOW, () => {
  setupMailboxTests();

  it.each([
    ['có email.handle', ['email.handle'] as Permission[], true],
    ['thiếu email.handle', ['customer.view', 'audit.view'] as Permission[], false],
  ] as const)('người %s thấy menu và vào trang đúng quyền', (_label, permissions, ok) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expect(canEnter(QUEUE, me, managementRoutes)).toBe(ok);
    const item = buildManagementNavItems(managementRoutes).find(({ path }) => path === QUEUE);
    expect(item?.order).toBe(6);
    expect(item !== undefined && hasRouteAccess(me, item.access)).toBe(ok);
  });

  it('thiếu email.handle thì không gọi API thư', async () => {
    const { mailGets } = mockMailboxApi({ emails: queued(1) });
    renderMailbox(QUEUE, { session: mailboxSession(['customer.view']) });
    await settle();
    expectSafe(mailGets().length === 0, 'Không được gọi API thư');
    expectSafe(rowIds().length === 0, 'Không được hiện thư');
  });

  it('mở màn: thẻ Chờ xử lý, đủ cột, số ở hai thẻ, đúng hai GET', async () => {
    const api = mockMailboxApi({
      emails: [
        makeQueued({ received_at: '2026-12-20T12:45:00+07:00', reason: 'NHIEU_THIET_BI' }),
        makeQueued({ id: 302, subject: '', reference_no: null, step: null, terminal_no: null }),
        ...handledMails(3),
      ],
    });
    renderMailbox(QUEUE);
    await waitForRows([301, 302]);
    await waitForSafe(
      () => tabNames().join() === 'Chờ xử lý (2),Đã sửa (3)',
      'Hai thẻ phải có đúng số',
    );
    await settle();
    expectGets(api, [WAITING, { handled: true, ...COUNT_ONLY }], 'Chỉ được gửi hai GET');
    expectSafe(isTabOpen('waiting'), 'Phải mở thẻ Chờ xử lý');
    const headers = Array.from(document.querySelectorAll('thead th'), (item) => item.textContent);
    expect(headers).toEqual([
      'Thời gian chờ',
      'Lý do',
      'Tiêu đề',
      'Mã sự cố',
      'Mã máy',
      'Bước',
      'Máy',
      'Thao tác',
    ]);
    const cells = (id: number) =>
      Array.from(screen.getByTestId(`email-row-${id}`).children, (item) => item.textContent);
    expectSafeEqual(
      cells(301),
      [
        '2 giờ 15 phút',
        'Khớp nhiều máy',
        'Thư mẫu 301',
        'INC0000000001',
        '00900001',
        'Assigned',
        '—',
        'Chi tiết',
      ],
      'Dòng phải hiện đúng từng cột',
    );
    expectSafeEqual(
      cells(302).slice(2, 7),
      ['(Thư không có tiêu đề)', '—', '—', '—', '—'],
      'Dòng thiếu dữ liệu phải có chữ thay',
    );
    expectSafe(!pageShows(TOO_MANY), 'Hai thư chờ thì không cảnh báo');
  });

  it('T06-18: cột Máy ghi nguồn khi chọn tay hoặc theo thư giao đầu, máy tự khớp thì không', async () => {
    mockMailboxApi({
      emails: [
        makeQueued({ id: 301, equipment: EQUIPMENT, equipment_from: 'MANUAL' }),
        makeQueued({ id: 302, equipment: EQUIPMENT, equipment_from: 'INCIDENT' }),
        makeQueued({ id: 303, equipment: EQUIPMENT, equipment_from: 'MAIL' }),
        makeQueued({ id: 304 }),
        makeQueued({
          id: 305,
          equipment: { ...EQUIPMENT, terminal_no: null },
          equipment_from: 'MAIL',
        }),
      ],
    });
    renderMailbox(QUEUE);
    await waitForRows([301, 302, 303, 304, 305]);
    expectSafeEqual(
      rowIds().map((id) => screen.getByTestId(`email-row-${id}`).children[6]?.textContent),
      [
        '00900001Trạm Mẫuđã chọn tay',
        '00900001Trạm Mẫutheo thư giao đầu',
        '00900001Trạm Mẫu',
        '—',
        'SN-0101Trạm Mẫu',
      ],
      'Cột Máy phải ghi đúng nguồn',
    );
  });

  it.each([
    [11, true],
    [10, false],
  ])('T06-13: %i thư chờ thì cảnh báo là %s, ở cả hai thẻ', async (count, isShown) => {
    const api = mockMailboxApi({ emails: [...queued(count), ...handledMails(12)] });
    renderMailbox(QUEUE);
    await waitForSafe(() => rowIds().length === count, 'Danh sách phải hiện');
    await settle();
    expectSafe(pageShows(TOO_MANY) === isShown, 'Cảnh báo ở thẻ Chờ xử lý phải theo số thư chờ');
    openTab('handled');
    await waitForSafe(() => rowIds().length === 12, 'Thẻ Đã sửa phải hiện');
    await settle();
    expectSafe(pageShows(TOO_MANY) === isShown, 'Cảnh báo ở thẻ Đã sửa phải theo số thư chờ');
    expectGets(
      api,
      [WAITING, { handled: true, ...COUNT_ONLY }, HANDLED, { handled: false, ...COUNT_ONLY }],
      'Không lọc thì không được gọi thêm GET đếm',
    );
  });

  it('T06-13, T03-15: 11 thư chờ nhưng đang lọc còn 2 thì vẫn cảnh báo, chỉ có một GET page_size: 1 là thẻ kia', async () => {
    const api = mockMailboxApi({
      emails: [...queued(9), ...queued(2, { reason: 'NHIEU_THIET_BI' }, 401)],
    });
    renderMailbox(QUEUE);
    await waitForSafe(() => rowIds().length === 11, 'Danh sách phải hiện');
    await settle();
    const before = api.gets('/emails/queue').length;
    await pick(REASON, 'Khớp nhiều máy');
    await waitForRows([401, 402]);
    await settle();
    expectSafe(pageShows(TOO_MANY), 'Vẫn phải cảnh báo theo số thư chưa lọc');
    expect(tabNames()).toEqual(['Chờ xử lý (2)', 'Đã sửa (0)']);
    const filter = { reason: 'NHIEU_THIET_BI' };
    expectGets(
      api,
      [
        { ...WAITING, ...filter },
        { handled: true, ...filter, ...COUNT_ONLY },
      ],
      'Lọc chỉ gửi danh sách và đúng một GET page_size: 1 của thẻ kia, không gửi GET đếm mọi thư chờ',
      before,
    );
  });

  it('GET đếm đang tải hoặc lỗi thì chỉ hiện tên thẻ, không hiện 0', async () => {
    const pending = createDeferred<void>();
    mockMailboxApi({
      emails: queued(1),
      handler: ({ path, query }) => {
        if (path !== '/emails/queue' || query['page_size'] !== 1) return NOT_HANDLED;
        return pending.promise.then(() => {
          throw apiError(500, 'INTERNAL_ERROR');
        });
      },
    });
    renderMailbox(QUEUE);
    await waitForRows([301]);
    expect(tabNames()).toEqual(['Chờ xử lý (1)', 'Đã sửa']);
    pending.resolve();
    await settle();
    expect(tabNames()).toEqual(['Chờ xử lý (1)', 'Đã sửa']);
    expectSafe(rowIds().length === 1, 'Danh sách vẫn phải hiện');
  });

  describe('T06-13: đã có tổng cũ trong cache rồi quay lại hàng đợi', () => {
    const FILTER = { reason: 'KHONG_TIM_THAY_THIET_BI' } as const;
    const MAIN = { ...WAITING, ...FILTER };
    const OTHER = { handled: true, ...FILTER, ...COUNT_ONLY };

    /** 11 thư chờ, 3 thư đã sửa, đang lọc. Lúc quay lại còn 10 thư chờ và mọi GET đang bị giữ. */
    async function comeBack() {
      const emails = [...queued(11), ...handledMails(3)];
      let held: ReturnType<typeof createDeferred<void>> | null = null;
      let countError: Error | null = null;
      const api = mockMailboxApi({
        emails,
        handler: ({ path, query }, serve) => {
          if ((path !== '/emails/queue' && path !== '/emails/queue/alert') || held === null) {
            return NOT_HANDLED;
          }
          return held.promise.then(() => {
            if (
              countError !== null &&
              (query['page_size'] === 1 || path === '/emails/queue/alert')
            ) {
              throw countError;
            }
            return serve();
          });
        },
      });
      const { router, queryClient } = renderMailbox(QUEUE);
      await waitForSafe(() => rowIds().length === 11, 'Danh sách phải hiện');
      await pick(REASON, 'Không tìm thấy máy');
      await settle();
      expect(tabNames()).toEqual(['Chờ xử lý (11)', 'Đã sửa (3)']);
      expectSafe(pageShows(TOO_MANY), '11 thư chờ thì phải cảnh báo');
      act(() => router().navigate('/tai-khoan'));
      await settle();
      emails.splice(0, 1);
      held = createDeferred<void>();
      const before = api.gets('/emails/queue').length;
      act(() => router().navigate(-1));
      await waitForSafe(() => tab('waiting') !== null, 'Phải về hàng đợi');
      await settle();
      expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
      expectSafe(!pageShows(TOO_MANY), 'Chưa có số mới thì không cảnh báo theo số cũ');
      return {
        release: async (error: Error | null) => {
          countError = error;
          held.resolve();
          await settle();
        },
        isOtherCached: () =>
          queryClient.getQueryData(mailboxKeys.queue(ME_ID, OTHER, currentQueueEpoch())) !==
          undefined,
        isAlertCached: () =>
          queryClient
            .getQueryCache()
            .findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })
            .some((q) => q.state.data !== undefined),
        expectQueueGets: (expected: object[], label: string) =>
          expectGets(api, expected, label, before),
      };
    }

    it('đang tải thì không có số, tải xong thì theo tổng mới', async () => {
      const { release, expectQueueGets } = await comeBack();
      await release(null);
      expect(tabNames()).toEqual(['Chờ xử lý (10)', 'Đã sửa (3)']);
      expectSafe(!pageShows(TOO_MANY), 'Còn 10 thư chờ thì không cảnh báo');
      expectQueueGets([MAIN, OTHER], 'Quay lại chỉ được gửi hai GET hàng đợi');
    });

    it.each([
      [500, 'INTERNAL_ERROR', true, false],
      [403, 'FORBIDDEN', false, false],
      [404, 'NOT_FOUND', false, false],
    ])(
      'GET đếm trả %i thì không có số, không cảnh báo',
      async (status, code, isOtherKept, isAlertKept) => {
        const { release, isOtherCached, isAlertCached, expectQueueGets } = await comeBack();
        await release(apiError(status, code));
        if (status === 403) {
          // B1: bất kỳ truy vấn nào trả 403 đều khóa cả màn về trạng thái bị từ chối, 0 GET thêm.
          expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
          expect(rowIds()).toEqual([]);
          expect(screen.queryByRole('alert')?.textContent).toContain(
            'Bạn không có quyền thực hiện thao tác này.',
          );
        } else {
          expect(tabNames()).toEqual(['Chờ xử lý (10)', 'Đã sửa']);
        }
        expectSafe(!pageShows(TOO_MANY), 'Không được cảnh báo theo số cũ');
        expect(isOtherCached()).toBe(isOtherKept);
        expect(isAlertCached()).toBe(isAlertKept);
        expectQueueGets([MAIN, OTHER], 'Quay lại chỉ được gửi hai GET hàng đợi');
      },
    );
  });

  it('cảnh báo chỉ đúng chỗ xem thư chờ lâu nhất, cả khi đang ở thẻ khác hay lọc không ra thư nào', async () => {
    mockMailboxApi({ emails: queued(11) });
    renderMailbox(QUEUE);
    await waitForSafe(() => rowIds().length === 11, 'Danh sách phải hiện');
    await settle();
    openTab('handled');
    await pick(REASON, 'Khớp nhiều máy');
    await settle();
    expect(rowIds()).toEqual([]);
    expectSafe(
      pageShows(
        'Đang có 11 thư chờ xử lý, nhiều hơn mức 10 thư. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      ),
      'Câu cảnh báo phải đúng ở mọi thẻ, mọi lọc',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      pageShows(
        '11 emails are waiting, over the 10-email limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
      ),
      'Câu tiếng Anh phải cùng nghĩa',
    );
  });

  it('đổi thẻ thì về trang 1, giữ lọc lý do và từ khóa; xóa lọc thì về mặc định', async () => {
    const api = mockMailboxApi({
      emails: [...queued(60), ...handledMails(60, { reason: 'KHONG_TIM_THAY_THIET_BI' })],
    });
    renderMailbox(QUEUE);
    await waitForSafe(() => rowIds().length === 50, 'Danh sách phải hiện');
    await pick(REASON, 'Không tìm thấy máy');
    search('  Thư mẫu ');
    await openPage(2);
    await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');
    await settle();

    const filter = { reason: 'KHONG_TIM_THAY_THIET_BI', q: 'Thư mẫu' };
    const before = api.gets('/emails/queue').length;
    openTab('handled');
    await waitForSafe(() => rowIds()[0] === 501, 'Thẻ Đã sửa phải hiện');
    await settle();
    expectSafe(currentPage() === '1', 'Đổi thẻ phải về trang 1');
    expectGets(
      api,
      [
        { ...HANDLED, ...filter },
        { handled: false, ...filter, ...COUNT_ONLY },
      ],
      'Đổi thẻ phải giữ lọc',
      before,
    );

    const beforeClear = api.gets('/emails/queue').length;
    await clickButton('Xóa bộ lọc');
    await settle();
    expectSafe(
      control(REASON).value === 'Tất cả lý do' && control(SEARCH).value === '',
      'Ô lọc phải về mặc định',
    );
    expectSafe(isTabOpen('handled'), 'Xóa lọc không được đổi thẻ');
    expectGets(
      api,
      [HANDLED, { handled: false, ...COUNT_ONLY }],
      'GET sau khi xóa lọc không được còn lọc',
      beforeClear,
    );
  });

  it('ô lý do chỉ có lý do của hàng đợi, không có mã thô', async () => {
    mockMailboxApi({ emails: queued(1) });
    renderMailbox(QUEUE);
    await waitForRows([301]);
    fireEvent.click(control(REASON));
    const labels = optionLabels(REASON);
    expect(new Set(labels).size).toBe(MANUAL_QUEUE_REASONS.length + 1);
    expectSafe(!labels.some((item) => /_|Không rõ/.test(item)), 'Không được hiện mã thô');
  });

  it.each([
    ['chờ', [], 'Không có thư nào chờ xử lý.', () => undefined],
    ['đã sửa', [], 'Chưa có thư nào được sửa tay.', () => openTab('handled')],
    [
      'đang lọc',
      queued(1),
      'Không có thư nào khớp với bộ lọc.',
      () => pick(REASON, 'Khớp nhiều máy'),
    ],
  ])('danh sách trống (%s) thì có câu riêng', async (_label, emails, text, prepare) => {
    mockMailboxApi({ emails });
    renderMailbox(QUEUE);
    await waitForSafe(() => tab('waiting') !== null, 'Trang phải hiện');
    await settle();
    await prepare();
    await waitForSafe(() => pageShows(text), 'Phải hiện đúng câu trống');
  });

  it.each([
    [403, 'FORBIDDEN'],
    [500, 'INTERNAL_ERROR'],
  ])('GET danh sách trả %i thì báo lỗi, thử lại được', async (status, code) => {
    let isBroken = true;
    mockMailboxApi({
      emails: queued(1),
      handler: ({ path }) => {
        if (path === '/emails/queue' && isBroken) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    renderMailbox(QUEUE);
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    expectSafe(rowIds().length === 0, 'Không được hiện danh sách');
    isBroken = false;
    await clickButton('Thử lại');
    await waitForRows([301]);
    await settle();
    expect(tabNames()).toEqual(['Chờ xử lý (1)', status === 403 ? 'Đã sửa (0)' : 'Đã sửa']);
  });

  it('đổi phạm vi khi GET đang chờ thì dữ liệu cũ không hiện và không vào cache', async () => {
    const pending = createDeferred<void>();
    mockMailboxApi({
      emails: queued(1),
      handler: ({ path }, serve) =>
        path === '/emails/queue' ? pending.promise.then(serve) : NOT_HANDLED,
    });
    const { session, queryClient } = renderMailbox(QUEUE);
    await waitForSafe(
      () => queryClient.isFetching({ queryKey: ['mailbox', 'queue'] }) === 2,
      'Hai GET phải đang chờ',
    );
    session.bumpScopeGeneration();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await settle();
    expectSafe(rowIds().length === 0, 'Dữ liệu của phạm vi cũ không được hiện');
    expectSafe(
      queryClient.getQueryData(mailboxKeys.queue(ME_ID, WAITING, currentQueueEpoch())) ===
        undefined,
      'Dữ liệu của phạm vi cũ không được vào cache',
    );
  });

  it('lưu lọc thì chỉ lưu lý do, mở lại thì theo lọc đã lưu', async () => {
    const api = mockMailboxApi({ emails: [...queued(1), ...handledMails(1)] });
    const first = renderMailbox(QUEUE);
    await waitForRows([301]);
    openTab('handled');
    await waitForRows([501]);
    await pick(REASON, 'Không tìm thấy máy');
    search('Thư');
    await clickButton('Cột hiển thị');
    await waitForSafe(() => control('Bước').checked, 'Hộp chọn cột phải mở');
    fireEvent.click(control('Bước'));
    await clickButton('Lưu tùy chọn');
    await waitForSafe(() => api.preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    expectSafeEqual(
      api.preferenceWrites()[0]?.body,
      {
        screen_code: 'EM-02',
        columns_json: ['waiting', 'reason', 'reference_no', 'terminal_no', 'equipment'],
        filters_json: { reason: 'KHONG_TIM_THAY_THIET_BI' },
      },
      'Thân PUT chỉ được có cột và lý do',
    );
    await settle();
    first.unmount();

    const before = api.gets('/emails/queue').length;
    renderMailbox(QUEUE);
    await waitForRows([301]);
    await settle();
    const filter = { reason: 'KHONG_TIM_THAY_THIET_BI' };
    expectGets(
      api,
      [
        { ...WAITING, ...filter },
        { handled: true, ...filter, ...COUNT_ONLY },
      ],
      'Mở lại phải theo lý do đã lưu, thẻ Chờ xử lý, không có từ khóa',
      before,
    );
  });

  it.each([
    ['đã tải xong', false],
    ['còn đang tải', true],
  ])(
    'bấm lại menu khi lọc đã lưu %s thì theo lý do đã lưu, thẻ Chờ xử lý, trang 1, bỏ từ khóa',
    async (_label, isPending) => {
      const pending = createDeferred<void>();
      const api = mockMailboxApi({
        emails: [
          ...queued(2, { reason: 'NHIEU_THIET_BI' }, 401),
          ...handledMails(60, { reason: 'NHIEU_THIET_BI' }),
        ],
        preference: { screen_code: 'EM-02', filters_json: { reason: 'NHIEU_THIET_BI' } },
        handler: ({ path }, serve) =>
          path === '/me/preferences' && isPending ? pending.promise.then(serve) : NOT_HANDLED,
      });
      const { router } = renderMailbox(QUEUE);
      await waitForSafe(() => tab('waiting') !== null, 'Trang phải hiện');
      await settle();
      openTab('handled');
      search('Thư mẫu');
      await openPage(2);
      await waitForSafe(() => rowIds().join() !== '' && rowIds()[0] === 551, 'Trang 2 phải hiện');
      await settle();

      const before = api.gets('/emails/queue').length;
      act(() => router().navigate(QUEUE, { replace: true }));
      await settle();
      if (isPending) {
        expect(rowIds()).toEqual([]);
        expectGets(api, [], 'Chưa biết lọc đã lưu thì không được gửi GET', before);
        await act(async () => {
          pending.resolve();
          await pending.promise;
        });
      }
      await waitForRows([401, 402]);
      await settle();
      expectSafe(
        isTabOpen('waiting') &&
          control(REASON).value === 'Khớp nhiều máy' &&
          control(SEARCH).value === '',
        'Phải theo lọc đã lưu, thẻ Chờ xử lý, không có từ khóa',
      );
      const filter = { reason: 'NHIEU_THIET_BI' };
      expectGets(
        api,
        [
          { ...WAITING, ...filter },
          { handled: true, ...filter, ...COUNT_ONLY },
        ],
        'GET phải theo lọc đã lưu, trang 1',
        before,
      );
    },
  );

  it('thư giảm còn ít trang hơn thì lùi về trang cuối', async () => {
    const emails = queued(101);
    mockMailboxApi({ emails });
    renderMailbox(QUEUE);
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

describe('Đường quay lại từ chi tiết thư', SLOW, () => {
  setupMailboxTests();

  it('T06-22: mở từ thẻ Đã sửa trang 2 có lọc, quay lại thấy đúng thẻ, trang, lọc', async () => {
    const api = mockMailboxApi({ emails: [...queued(1), ...handledMails(60)] });
    const { router } = renderMailbox(QUEUE);
    await waitForRows([301]);
    openTab('handled');
    await pick(REASON, 'Không tìm thấy máy');
    search('Thư mẫu');
    await openPage(2);
    await waitForSafe(() => rowIds()[0] === 551, 'Trang 2 phải hiện');
    await settle();
    await clickButton('Xem chi tiết thư Thư mẫu 551');
    await waitForDetail();
    expectSafeEqual(
      [router().pathname, router().search, router().state],
      ['/hop-thu/551', '?tu=hang-doi', { fromQueue: true }],
      'Địa chỉ và lịch sử không được có gì của thư ngoài id',
    );

    const before = api.gets('/emails/queue').length;
    await clickButton('Về hàng đợi thư');
    await waitForSafe(() => rowIds()[0] === 551, 'Quay lại phải thấy trang 2');
    await settle();
    expectSafe(
      isTabOpen('handled') &&
        currentPage() === '2' &&
        control(REASON).value === 'Không tìm thấy máy' &&
        control(SEARCH).value === 'Thư mẫu',
      'Phải giữ thẻ, trang và lọc',
    );
    const filter = { reason: 'KHONG_TIM_THAY_THIET_BI', q: 'Thư mẫu' };
    expectGets(
      api,
      [
        { ...HANDLED, ...filter, page: 2 },
        { handled: false, ...filter, ...COUNT_ONLY },
      ],
      'GET sau khi quay lại phải giữ thẻ, trang, lọc',
      before,
    );
  });

  it('T06-22: mở từ hộp thư thì nút là "Về hộp thư" và quay lại đúng trang', async () => {
    mockMailboxApi({ emails: queued(60) });
    const { router } = renderMailbox('/hop-thu');
    await openPage(2);
    await waitForSafe(() => rowIds()[0] === 351, 'Trang 2 phải hiện');
    await clickButton('Xem chi tiết thư Thư mẫu 351');
    await waitForDetail();
    expectSafeEqual(
      [router().search, router().state],
      ['', { fromMailbox: true }],
      'Địa chỉ và lịch sử không được có gì của thư ngoài id',
    );
    await clickButton('Về hộp thư');
    await waitForSafe(() => rowIds()[0] === 351, 'Quay lại phải thấy trang 2');
    expectSafe(
      router().pathname === '/hop-thu' && currentPage() === '2',
      'Phải về đúng trang của hộp thư',
    );
  });

  it.each([
    ['đúng người, đúng phiên', { userId: ME_ID, scope: 0 }, true],
    ['đã đổi phiên', { userId: ME_ID, scope: 1 }, false],
    ['người khác', { userId: 99, scope: 0 }, false],
  ])('câu báo thư rời phạm vi: %s', async (_label, owner, isShown) => {
    mockMailboxApi({ emails: queued(1) });
    announceLeftScope(owner);
    const first = renderMailbox(QUEUE);
    await waitForRows([301]);
    const text = 'nên không còn trong danh sách của bạn';
    expectSafe(pageShows(text) === isShown, 'Chỉ báo cho đúng người, đúng phiên');
    first.unmount();
    renderMailbox(QUEUE);
    await waitForRows([301]);
    expectSafe(!pageShows(text), 'Mở lại màn không được báo lần nữa');
  });

  it.each([
    ['/hop-thu/301?tu=hang-doi', 'Về hàng đợi thư', QUEUE],
    ['/hop-thu/301', 'Về hộp thư', '/hop-thu'],
    ['/hop-thu/301?tu=noi-khac', 'Về hộp thư', '/hop-thu'],
  ])('T06-22: mở thẳng %s thì nút "%s" sang %s', async (path, label, target) => {
    mockMailboxApi({ emails: queued(1) });
    const { router } = renderMailbox('/tai-khoan');
    act(() => router().navigate(path));
    await waitForDetail();
    expectSafe(
      ['Về hàng đợi thư', 'Về hộp thư'].filter((name) => buttons(name).length > 0).join() === label,
      'Chỉ được có một nút quay lại, đúng tên',
    );
    await clickButton(label);
    await waitForRows([301]);
    expect(router().pathname === target).toBe(true);
  });
});

describe('T03-15, T03-18: cảnh báo hàng đợi trên EM-02', SLOW, () => {
  const REFRESH_MS = 60_000;
  let media: MockMediaController;

  const advance = (ms = 0) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.advanceTimersByTimeAsync(1);
    });

  /** Xả hàng đợi setTimeout(0) của TanStack/React mà không cộng thêm mili giây đồng hồ. */
  const flushZero = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

  /** Xả riêng hàng đợi microtask (KHÔNG chạy timer hay passive useEffect của React). */
  const drainMicrotasks = async () => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  const cachedAlertsOf = (queryClient: ReturnType<typeof renderMailbox>['queryClient']) =>
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })
      .map((q) => q.state.data)
      .filter((d) => d !== undefined);

  const userQueueEntriesOf = (queryClient: ReturnType<typeof renderMailbox>['queryClient']) => [
    ...queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queue', ME_ID] }),
    ...queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] }),
  ];

  const userQueueKeysOf = (queryClient: ReturnType<typeof renderMailbox>['queryClient']) =>
    userQueueEntriesOf(queryClient).map((q) => q.queryKey);

  const hasQueueEpoch = (keys: readonly (readonly unknown[])[], targetEpoch: number): boolean =>
    keys.some((key) => {
      const tail = key.at(-1);
      return (
        key[1] === 'queue' &&
        typeof tail === 'object' &&
        tail !== null &&
        'epoch' in tail &&
        tail.epoch === targetEpoch
      );
    });

  const hasAlertView = (keys: readonly (readonly unknown[])[], targetView: number): boolean =>
    keys.some((key) => {
      const tail = key.at(-1);
      return (
        key[1] === 'queueAlert' &&
        typeof tail === 'object' &&
        tail !== null &&
        'view' in tail &&
        tail.view === targetView
      );
    });

  const alertViewOf = (key: readonly unknown[] | undefined): number | null => {
    const tail = key?.at(-1);
    if (
      key?.[1] === 'queueAlert' &&
      typeof tail === 'object' &&
      tail !== null &&
      'view' in tail &&
      typeof tail.view === 'number'
    ) {
      return tail.view;
    }
    return null;
  };

  const setTabVisible = (visible: boolean) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  };

  const makeAlert = (overrides: Partial<EmailQueueAlertDto> = {}): EmailQueueAlertDto => ({
    waiting: 3,
    over_count: false,
    longest_wait_ms: 60_000,
    over_wait: false,
    max_waiting: 10,
    wait_minutes: 15,
    ...overrides,
  });

  beforeEach(async () => {
    await i18n.changeLanguage('vi');
    media = mockMediaWidth(80);
    vi.useFakeTimers({ now: new Date('2026-12-20T05:00:00Z') });
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    document.dispatchEvent(new Event('visibilitychange'));
    vi.useRealTimers();
    await i18n.changeLanguage('vi');
  });

  it.each([
    [
      'chỉ over_wait (ngưỡng 20 phút)',
      makeAlert({ over_wait: true, over_count: false, wait_minutes: 20, max_waiting: 5 }),
      'Có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      'An email has waited over the 20-minute working-time limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
    [
      'chỉ over_count (ngưỡng 5 thư)',
      makeAlert({
        waiting: 6,
        over_count: true,
        over_wait: false,
        max_waiting: 5,
        wait_minutes: 20,
      }),
      'Đang có 6 thư chờ xử lý, nhiều hơn mức 5 thư. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      '6 emails are waiting, over the 5-email limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
    [
      'cả over_count và over_wait (ngưỡng 5 thư, 20 phút)',
      makeAlert({
        waiting: 6,
        over_count: true,
        over_wait: true,
        max_waiting: 5,
        wait_minutes: 20,
      }),
      'Đang có 6 thư chờ xử lý (vượt mức 5 thư) và có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      '6 emails are waiting (over the 5-email limit) and an email has waited over the 20-minute working-time limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
    [
      'ngưỡng bằng 1 (chỉ over_wait)',
      makeAlert({
        waiting: 1,
        over_count: false,
        over_wait: true,
        max_waiting: 5,
        wait_minutes: 1,
      }),
      'Có thư chờ quá 1 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      'An email has waited over the 1-minute working-time limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
    [
      'ngưỡng bằng 1 (chỉ over_count)',
      makeAlert({
        waiting: 2,
        over_count: true,
        over_wait: false,
        max_waiting: 1,
        wait_minutes: 20,
      }),
      'Đang có 2 thư chờ xử lý, nhiều hơn mức 1 thư. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      '2 emails are waiting, over the 1-email limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
    [
      'ngưỡng bằng 1 (cả hai cờ)',
      makeAlert({
        waiting: 2,
        over_count: true,
        over_wait: true,
        max_waiting: 1,
        wait_minutes: 1,
      }),
      'Đang có 2 thư chờ xử lý (vượt mức 1 thư) và có thư chờ quá 1 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      '2 emails are waiting (over the 1-email limit) and an email has waited over the 1-minute working-time limit. Open the Waiting tab and clear the filters to see the ones that have waited longest.',
    ],
  ])(
    'T03-15: %s hiện đúng câu vi và en với ngưỡng đang dùng',
    async (_label, alert, viText, enText) => {
      mockMailboxApi({ emails: queued(2), queueAlert: alert });
      renderMailbox(QUEUE);
      await advance();
      expect(screen.queryByRole('alert')?.textContent).toBe(viText);
      await act(() => i18n.changeLanguage('en'));
      expect(screen.queryByRole('alert')?.textContent).toBe(enText);
    },
  );

  it('T03-15: không quá ngưỡng nào thì không hiện cảnh báo', async () => {
    mockMailboxApi({
      emails: queued(2),
      queueAlert: makeAlert({ over_count: false, over_wait: false }),
    });
    renderMailbox(QUEUE);
    await advance();
    expect(rowIds()).toEqual([301, 302]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('T03-15: tab ẩn quá 60 giây thì không gọi thêm /emails/queue/alert; hiện lại thì gọi tiếp', async () => {
    const api = mockMailboxApi({ emails: queued(1), queueAlert: makeAlert({ over_wait: true }) });
    renderMailbox(QUEUE);
    await advance();
    expect(api.gets('/emails/queue/alert').length).toBe(1);

    await advance(REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(2);

    setTabVisible(false);
    await advance(3 * REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(2);

    setTabVisible(true);
    await advance(REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(3);
  });

  it('Mục 7: cảnh báo không mất đi trong lúc tự tải lại nền đang chờ', async () => {
    let callCount = 0;
    const secondAlert = createDeferred<EmailQueueAlertDto>();
    const api = mockMailboxApi({
      emails: queued(1),
      handler: ({ path }) => {
        if (path !== '/emails/queue/alert') return NOT_HANDLED;
        callCount += 1;
        if (callCount === 1) return makeAlert({ over_wait: true, wait_minutes: 15 });
        return secondAlert.promise;
      },
    });
    renderMailbox(QUEUE);
    await advance();
    const firstMsg =
      'Có thư chờ quá 15 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.';
    expect(screen.queryByRole('alert')?.textContent).toBe(firstMsg);

    await advance(REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(2);
    // Đang tải nền: cảnh báo vẫn còn nguyên, không nháy mất.
    expect(screen.queryByRole('alert')?.textContent).toBe(firstMsg);

    await act(async () => {
      secondAlert.resolve(makeAlert({ over_wait: true, wait_minutes: 20 }));
      await secondAlert.promise;
    });
    await advance();
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );
  });

  it('Mục 9: giữ GET cảnh báo rồi rời màn thì hủy signal, bỏ phản hồi muộn, không gọi thêm', async () => {
    const held = createDeferred<EmailQueueAlertDto>();
    const api = mockMailboxApi({
      emails: queued(1),
      handler: ({ path }) => (path === '/emails/queue/alert' ? held.promise : NOT_HANDLED),
    });
    const { router, queryClient } = renderMailbox(QUEUE);
    await advance();
    const alertReqs = api.gets('/emails/queue/alert');
    expect(alertReqs.length).toBe(1);
    expect(api.signalOf(alertReqs[0]!)?.aborted).toBe(false);

    act(() => router().navigate('/tai-khoan'));
    await advance();
    expect(api.signalOf(alertReqs[0]!)?.aborted).toBe(true);

    await act(async () => {
      held.resolve(makeAlert({ over_wait: true, wait_minutes: 15 }));
      await held.promise;
    });
    await advance(2 * REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(1);
    expect(cachedAlertsOf(queryClient)).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Mục 9: giữ GET cảnh báo rồi đổi phạm vi thì bỏ phản hồi muộn, không hiện, không vào cache và không gọi thêm', async () => {
    const held = createDeferred<EmailQueueAlertDto>();
    const api = mockMailboxApi({
      emails: queued(1),
      handler: ({ path }) => (path === '/emails/queue/alert' ? held.promise : NOT_HANDLED),
    });
    const { session, queryClient } = renderMailbox(QUEUE);
    await advance();
    const queueBefore = api.gets('/emails/queue').length;
    expect(api.gets('/emails/queue/alert').length).toBe(1);

    session.bumpScopeGeneration();
    await act(async () => {
      held.resolve(makeAlert({ over_wait: true, wait_minutes: 15 }));
      await held.promise;
    });
    await advance();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(cachedAlertsOf(queryClient)).toEqual([]);
    expect(api.gets('/emails/queue/alert').length).toBe(1);
    expect(api.gets('/emails/queue').length).toBe(queueBefore);

    await advance(REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(1);
    expect(api.gets('/emails/queue').length).toBe(queueBefore);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(cachedAlertsOf(queryClient)).toEqual([]);
  });

  it.each<[string, EmailActionResultDto | Error]>([
    ['thành công', { email: makeQueued({ version: 4 }) }],
    ['email null', { email: null }],
    ['403', apiError(403, 'FORBIDDEN')],
    ['404', apiError(404, 'NOT_FOUND')],
  ])(
    'T03-19: giữ GET cảnh báo lần đầu, lệnh ghi trả %s, thả phản hồi cũ sau cùng -> chỉ hiện số mới, cache khớp cả 6 trường, gọi lại đúng 1 lần',
    async (_label, writeOutcome) => {
      const staleAlert = createDeferred<EmailQueueAlertDto>();
      const staleAlertData: EmailQueueAlertDto = {
        waiting: 12,
        over_count: true,
        longest_wait_ms: 1_200_000,
        over_wait: false,
        max_waiting: 10,
        wait_minutes: 15,
      };
      const freshAlert: EmailQueueAlertDto = {
        waiting: 1,
        over_count: false,
        longest_wait_ms: 1_800_000,
        over_wait: true,
        max_waiting: 5,
        wait_minutes: 25,
      };
      let alertCall = 0;
      const api = mockMailboxApi({
        emails: queued(2),
        handler: ({ method, path }) => {
          if (method === 'GET' && path === '/emails/queue/alert') {
            alertCall += 1;
            return alertCall === 1 ? staleAlert.promise : freshAlert;
          }
          if (method === 'POST' && path === '/emails/301/reprocess') {
            if (writeOutcome instanceof Error) throw writeOutcome;
            return writeOutcome;
          }
          return NOT_HANDLED;
        },
      });
      const { session, queryClient } = renderMailbox(QUEUE);
      const actions = renderHook(() => useEmailActions(301), {
        wrapper: session.createWrapper(queryClient),
      });
      await advance();
      expect(api.gets('/emails/queue/alert').length).toBe(1);
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        await actions.result.current.reprocess({
          expectedScope: actions.result.current.scopeGenAtRender,
        });
      });
      await advance();
      // Đọc lại cảnh báo đúng 1 lần sau lệnh ghi; số mới đã hiện và cache khớp cả 6 trường.
      expect(api.gets('/emails/queue/alert').length).toBe(2);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
      expect(cachedAlertsOf(queryClient)).toEqual([freshAlert]);

      // Thả phản hồi cũ (khác ở cả 6 trường) sau cùng -> không được ghi đè số mới!
      await act(async () => {
        staleAlert.resolve(staleAlertData);
        await staleAlert.promise;
      });
      await advance();
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
      expect(cachedAlertsOf(queryClient)).toEqual([freshAlert]);
      expect(api.gets('/emails/queue/alert').length).toBe(2);
    },
  );

  it('T03-19b: chính API cảnh báo trả 403 sau lệnh ghi -> khóa màn bị từ chối và không gọi lại cảnh báo nữa', async () => {
    const staleAlert = createDeferred<EmailQueueAlertDto>();
    let alertCall = 0;
    const api = mockMailboxApi({
      emails: queued(2),
      handler: ({ method, path }) => {
        if (method === 'GET' && path === '/emails/queue/alert') {
          alertCall += 1;
          if (alertCall === 1) return staleAlert.promise;
          throw apiError(403, 'FORBIDDEN');
        }
        return NOT_HANDLED;
      },
    });
    const { session, queryClient } = renderMailbox(QUEUE);
    const actions = renderHook(() => useEmailActions(301), {
      wrapper: session.createWrapper(queryClient),
    });
    await advance();
    const queueBeforeWrite = api.gets('/emails/queue').length;
    await act(async () => {
      await actions.result.current.reprocess({
        expectedScope: actions.result.current.scopeGenAtRender,
      });
    });
    await advance();
    expect(api.gets('/emails/queue/alert').length).toBe(2);
    expect(api.gets('/emails/queue').length).toBe(queueBeforeWrite + 2);
    expect(screen.queryByRole('alert')?.textContent).toContain(
      'Bạn không có quyền thực hiện thao tác này.',
    );

    await act(async () => {
      staleAlert.resolve(makeAlert({ over_wait: true, wait_minutes: 15 }));
      await staleAlert.promise;
    });
    await advance(2 * REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(2);
    expect(api.gets('/emails/queue').length).toBe(queueBeforeWrite + 2);
    expect(cachedAlertsOf(queryClient)).toEqual([]);
    expect(rowIds()).toEqual([]);
  });

  it('T03-22a: đang có cảnh báo 12 thư, rời màn, quay lại KHÔNG tiến đồng hồ khi GET mới còn chờ -> không cảnh báo; GET xong hiện số mới', async () => {
    const oldAlert: EmailQueueAlertDto = {
      waiting: 12,
      over_count: true,
      longest_wait_ms: 1_200_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    };
    const freshAlert: EmailQueueAlertDto = {
      waiting: 2,
      over_count: false,
      longest_wait_ms: 1_800_000,
      over_wait: true,
      max_waiting: 5,
      wait_minutes: 25,
    };
    const returnAlert = createDeferred<EmailQueueAlertDto>();
    let alertCall = 0;
    const api = mockMailboxApi({
      emails: queued(2),
      handler: ({ method, path }) => {
        if (method === 'GET' && path === '/emails/queue/alert') {
          alertCall += 1;
          return alertCall === 1 ? oldAlert : returnAlert.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { router, queryClient } = renderMailbox(QUEUE);
    await advance();
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Đang có 12 thư chờ xử lý, nhiều hơn mức 10 thư. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );

    // Rời màn và quay lại KHÔNG tiến đồng hồ ở giữa (callback GC setTimeout 0 chưa chạy).
    act(() => router().navigate('/hop-thu/301?tu=hang-doi'));
    expect(cachedAlertsOf(queryClient)).toEqual([oldAlert]);

    act(() => router().navigate('/hang-doi-thu'));
    await flushZero();
    expect(api.gets('/emails/queue/alert').length).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();

    // GET mới hoàn tất -> hiện ngay số mới.
    await act(async () => {
      returnAlert.resolve(freshAlert);
      await returnAlert.promise;
    });
    await flushZero();
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );
    expect(cachedAlertsOf(queryClient)).toContainEqual(freshAlert);
  });

  it('T03-22b: rời màn rồi quay lại bình thường khi GET danh sách mới còn chờ -> danh sách nhớ hiện ngay', async () => {
    let holdList = false;
    const returnList = createDeferred<void>();
    const api = mockMailboxApi({
      emails: queued(2),
      handler: ({ method, path, query }, serve) => {
        if (method === 'GET' && path === '/emails/queue' && query['page_size'] === 50 && holdList) {
          return returnList.promise.then(serve);
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderMailbox(QUEUE);
    await advance();
    expect(rowIds()).toEqual([301, 302]);

    act(() => router().navigate('/tai-khoan'));
    await flushZero();
    holdList = true;
    const queueBefore = api.gets('/emails/queue').length;

    act(() => router().navigate('/hang-doi-thu'));
    await flushZero();
    // GET mới đang chạy nền nhưng danh sách đã nhớ của cùng mã lượt hiện ngay.
    expect(api.gets('/emails/queue').length).toBe(queueBefore + 2);
    expect(rowIds()).toEqual([301, 302]);

    await act(async () => {
      returnList.resolve();
      await returnList.promise;
    });
    await flushZero();
    expect(rowIds()).toEqual([301, 302]);
  });

  it.each<[string, EmailActionResultDto | Error]>([
    ['thành công', { email: makeQueued({ version: 4 }) }],
    ['email null', { email: null }],
    ['403', apiError(403, 'FORBIDDEN')],
    ['404', apiError(404, 'NOT_FOUND')],
  ])(
    'T03-22a (kèm lệnh ghi): rời màn, giữ lệnh ghi, quay lại KHÔNG tiến đồng hồ -> không thấy số cũ -> lệnh ghi trả %s -> hiện ngay số mới',
    async (_label, writeOutcome) => {
      const oldAlert: EmailQueueAlertDto = {
        waiting: 12,
        over_count: true,
        longest_wait_ms: 1_200_000,
        over_wait: false,
        max_waiting: 10,
        wait_minutes: 15,
      };
      const freshAlert: EmailQueueAlertDto = {
        waiting: 2,
        over_count: false,
        longest_wait_ms: 1_800_000,
        over_wait: true,
        max_waiting: 5,
        wait_minutes: 25,
      };
      const heldWrite = createDeferred<EmailActionResultDto>();
      const returnAlert = createDeferred<EmailQueueAlertDto>();
      let alertCall = 0;
      const api = mockMailboxApi({
        emails: queued(2),
        handler: ({ method, path }) => {
          if (method === 'GET' && path === '/emails/queue/alert') {
            alertCall += 1;
            if (alertCall === 1) return oldAlert;
            if (alertCall === 2) return returnAlert.promise;
            return freshAlert;
          }
          if (method === 'POST' && path === '/emails/301/reprocess') {
            return heldWrite.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { router, session, queryClient } = renderMailbox(QUEUE);
      await advance();
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Đang có 12 thư chờ xử lý, nhiều hơn mức 10 thư. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );

      // Rời màn, giữ lệnh ghi, quay lại mà KHÔNG tiến đồng hồ ở giữa.
      act(() => router().navigate('/hop-thu/301?tu=hang-doi'));
      const actions = renderHook(() => useEmailActions(301), {
        wrapper: session.createWrapper(queryClient),
      });
      const pendingWrite = actions.result.current.reprocess({
        expectedScope: actions.result.current.scopeGenAtRender,
      });

      act(() => router().navigate('/hang-doi-thu'));
      await flushZero();
      expect(api.gets('/emails/queue/alert').length).toBe(2);
      expect(screen.queryByRole('alert')).toBeNull();

      await act(async () => {
        if (writeOutcome instanceof Error) {
          heldWrite.reject(writeOutcome);
        } else {
          heldWrite.resolve(writeOutcome);
        }
        await pendingWrite;
      });
      await advance();
      expect(api.gets('/emails/queue/alert').length).toBe(3);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
      expect(cachedAlertsOf(queryClient)).toEqual([freshAlert]);

      await act(async () => {
        returnAlert.resolve(oldAlert);
        await returnAlert.promise;
      });
      await advance();
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
      expect(cachedAlertsOf(queryClient)).toEqual([freshAlert]);
    },
  );

  it('T03-21, T03-21b: tự tải cảnh báo 403 -> sạch cache, 0 GET thêm, Thử lại khôi phục cả 3, đổi lọc và đổi trang đúng từng GET kể cả cảnh báo', async () => {
    let alertAnswer: EmailQueueAlertDto | Error = makeAlert({ over_wait: true, wait_minutes: 15 });
    const api = mockMailboxApi({
      emails: [
        ...queued(60, { reason: 'KHONG_TIM_THAY_THIET_BI' }),
        ...handledMails(1, { reason: 'KHONG_TIM_THAY_THIET_BI' }),
      ],
      handler: ({ path }) => {
        if (path === '/emails/queue/alert') {
          if (alertAnswer instanceof Error) throw alertAnswer;
          return alertAnswer;
        }
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(QUEUE);
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 301), makeQueued({ id: 301 }));
    queryClient.setQueryData(
      equipmentKeys.listEquipment(ME_ID, { customer_id: 20, terminal_no: '009' }),
      { items: [], total: 0 },
    );
    await advance();
    expect(rowIds().length).toBe(50);
    expect(tabNames()).toEqual(['Chờ xử lý (60)', 'Đã sửa (1)']);
    expect(screen.queryByRole('alert')?.textContent).toContain('quá 15 phút làm việc');

    const queueBefore = api.gets('/emails/queue').length;
    const alertBefore = api.gets('/emails/queue/alert').length;
    alertAnswer = apiError(403, 'FORBIDDEN');

    await advance(REFRESH_MS);
    expect(screen.queryByRole('alert')?.textContent).toContain(
      'Bạn không có quyền thực hiện thao tác này.',
    );
    expect(rowIds()).toEqual([]);
    expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox'] })
        .every((q) => q.state.data === undefined),
    ).toBe(true);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: equipmentKeys.listEquipment(ME_ID).slice(0, 3) }),
    ).toHaveLength(0);
    expect(api.gets('/emails/queue').length).toBe(queueBefore);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);

    await advance(2 * REFRESH_MS);
    expect(api.gets('/emails/queue').length).toBe(queueBefore);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);

    // Khôi phục quyền rồi bấm Thử lại -> mở lại đủ cả 3 truy vấn.
    alertAnswer = makeAlert({ over_wait: true, wait_minutes: 20 });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    });
    await advance();
    expect(rowIds().length).toBe(50);
    expect(tabNames()).toEqual(['Chờ xử lý (60)', 'Đã sửa (1)']);
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );
    expect(api.gets('/emails/queue').length).toBe(queueBefore + 2);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 2);

    // T03-21b: sau khôi phục -> đổi lọc, đổi trang -> đúng từng GET, kể cả cảnh báo tự tải lại.
    const queueAfterRecover = api.gets('/emails/queue').length;
    const alertAfterRecover = api.gets('/emails/queue/alert').length;
    typeText(SEARCH, 'Thư mẫu');
    fireEvent.submit(control(SEARCH).form!);
    await advance();
    expectGets(
      api,
      [
        { ...WAITING, q: 'Thư mẫu' },
        { handled: true, q: 'Thư mẫu', ...COUNT_ONLY },
      ],
      'Đổi lọc sau khôi phục phải gửi đúng hai GET hàng đợi',
      queueAfterRecover,
    );
    expect(api.gets('/emails/queue/alert').length).toBe(alertAfterRecover);

    const queueBeforePage2 = api.gets('/emails/queue').length;
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
    });
    await advance();
    expect(rowIds()[0]).toBe(351);
    expectGets(
      api,
      [{ ...WAITING, q: 'Thư mẫu', page: 2 }],
      'Đổi trang sau khôi phục phải gửi đúng một GET trang 2',
      queueBeforePage2,
    );
    expect(api.gets('/emails/queue/alert').length).toBe(alertAfterRecover);

    // Cảnh báo vẫn tự tải lại sau 60 giây trên khóa mới.
    alertAnswer = makeAlert({ over_wait: true, wait_minutes: 25 });
    await advance(REFRESH_MS);
    expect(api.gets('/emails/queue/alert').length).toBe(alertAfterRecover + 1);
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );
  });

  it('T03-23a: cảnh báo 403 -> chờ forbidMails chạy xong rồi mới thả danh sách 200, bấm Thử lại giữ GET mới -> sạch màn và cache; trả 403 lần nữa -> sạch, đúng 2 lần dọn', async () => {
    const round1ForbidDone = createDeferred<void>();
    const order: string[] = [];
    const forbidSpy = spyForbidDone(() => {
      if (forbidSpy.mock.calls.length === 1) {
        order.push('forbidMails:done');
        round1ForbidDone.resolve();
      }
    });
    const round1List = createDeferred<{ items: EmailDetailDto[]; total: number }>();
    const round1Other = createDeferred<{ items: EmailDetailDto[]; total: number }>();
    const round1Alert = createDeferred<EmailQueueAlertDto>();
    const round2List = createDeferred<{ items: EmailDetailDto[]; total: number }>();
    const round2Other = createDeferred<{ items: EmailDetailDto[]; total: number }>();
    const round2Alert = createDeferred<EmailQueueAlertDto>();
    const listPage = { items: queued(2), total: 2 };
    const otherPage = { items: handledMails(1), total: 1 };
    let round = 1;

    const api = mockMailboxApi({
      emails: [...queued(2), ...handledMails(1)],
      handler: ({ path, query }) => {
        if (path === '/emails/queue' && query['page_size'] === 50) {
          return (round === 1 ? round1List : round2List).promise;
        }
        if (path === '/emails/queue' && query['page_size'] === 1) {
          return (round === 1 ? round1Other : round2Other).promise;
        }
        if (path === '/emails/queue/alert') {
          return (round === 1 ? round1Alert : round2Alert).promise;
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderMailbox(QUEUE);
    await flushZero();
    const queueBefore = api.gets('/emails/queue').length;
    const alertBefore = api.gets('/emails/queue/alert').length;
    const epochBefore = currentQueueEpoch();
    const alertViewBefore = alertViewOf(
      queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })[0]
        ?.queryKey,
    );
    expect([queueBefore, alertBefore]).toEqual([2, 1]);
    expect(alertViewBefore).not.toBeNull();

    // Mã lượt và mã lần xem chung một bộ đếm: lượt mới mang đúng số kế tiếp nghĩa là chỉ mở một lượt.
    const seqRound1 = nextQueueView();
    // Chỉ thả danh sách 200 SAU KHI đã xác nhận forbidMails chạy xong qua tín hiệu từ spy.
    round1Alert.reject(apiError(403, 'FORBIDDEN'));
    await round1ForbidDone.promise;
    order.push('list:resolve');
    round1List.resolve(listPage);
    round1Other.resolve(otherPage);
    await act(async () => {
      await Promise.allSettled([round1List.promise, round1Other.promise]);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(order).toEqual(['forbidMails:done', 'list:resolve']);
    expect(forbidSpy).toHaveBeenCalledTimes(1);
    expect(currentQueueEpoch()).toBe(seqRound1 + 1);
    expect(screen.queryByRole('alert')?.textContent).toContain(
      'Bạn không có quyền thực hiện thao tác này.',
    );
    expect(rowIds()).toEqual([]);
    expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
    expect(userQueueEntriesOf(queryClient).every((q) => q.state.data === undefined)).toBe(true);
    expect(hasQueueEpoch(userQueueKeysOf(queryClient), epochBefore)).toBe(false);
    expect(hasAlertView(userQueueKeysOf(queryClient), alertViewBefore!)).toBe(false);

    // Bấm Thử lại trong khi giữ GET mới -> màn và cache vẫn không có dữ liệu cũ!
    round = 2;
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    });
    await flushZero();
    expect(api.gets('/emails/queue').length).toBe(queueBefore + 2);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);
    expect(rowIds()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(userQueueEntriesOf(queryClient).every((q) => q.state.data === undefined)).toBe(true);

    // Trả 403 lần nữa (cả cảnh báo và danh sách cùng 403 trong một nhịp) -> sạch, đúng 2 lần dọn.
    const epochRound2 = currentQueueEpoch();
    const alertViewRound2 = alertViewOf(
      queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })[0]
        ?.queryKey,
    );
    expect(alertViewRound2).not.toBeNull();
    const seqRound2 = nextQueueView();
    await act(async () => {
      round2Alert.reject(apiError(403, 'FORBIDDEN'));
      round2List.reject(apiError(403, 'FORBIDDEN'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(forbidSpy).toHaveBeenCalledTimes(2);
    expect(currentQueueEpoch()).toBe(seqRound2 + 1);
    expect(screen.queryByRole('alert')?.textContent).toContain(
      'Bạn không có quyền thực hiện thao tác này.',
    );
    expect(rowIds()).toEqual([]);
    expect(userQueueEntriesOf(queryClient).every((q) => q.state.data === undefined)).toBe(true);
    expect(hasQueueEpoch(userQueueKeysOf(queryClient), epochRound2)).toBe(false);
    expect(hasAlertView(userQueueKeysOf(queryClient), alertViewRound2!)).toBe(false);
    expect(api.gets('/emails/queue').length).toBe(queueBefore + 2);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);
  });

  it.each<[string, EmailActionResultDto | Error]>([
    ['thành công', { email: makeQueued({ version: 4 }) }],
    ['404', apiError(404, 'NOT_FOUND')],
  ])(
    'T03-23c: 403 rồi POST lệnh ghi hoàn tất (%s) TRƯỚC khi React dựng lại -> đếm GET từ trước 403: 0 GET hàng đợi thêm',
    async (_label, writeOutcome) => {
      const heldWrite = createDeferred<EmailActionResultDto>();
      let holdQueue = false;
      const heldList = createDeferred<void>();
      const heldOther = createDeferred<void>();
      const heldAlert = createDeferred<EmailQueueAlertDto>();

      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ method, path, query }, serve) => {
          if (method === 'POST' && path === '/emails/301/reprocess') {
            return heldWrite.promise;
          }
          if (holdQueue && path === '/emails/queue' && query['page_size'] === 50) {
            return heldList.promise.then(serve);
          }
          if (holdQueue && path === '/emails/queue' && query['page_size'] === 1) {
            return heldOther.promise.then(serve);
          }
          if (holdQueue && path === '/emails/queue/alert') {
            return heldAlert.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { router, session, queryClient } = renderMailbox(QUEUE);
      await advance();
      expect(rowIds()).toEqual([301, 302]);

      act(() => router().navigate('/hop-thu/301?tu=hang-doi'));
      await flushZero();

      const actions = renderHook(() => useEmailActions(301), {
        wrapper: session.createWrapper(queryClient),
      });
      const pendingWrite = actions.result.current.reprocess({
        expectedScope: actions.result.current.scopeGenAtRender,
      });
      await flushZero();

      holdQueue = true;
      act(() => router().navigate('/hang-doi-thu'));
      await flushZero();

      // Đếm GET TỪ TRƯỚC LÚC 403.
      const queueBefore = api.gets('/emails/queue').length;
      const alertBefore = api.gets('/emails/queue/alert').length;
      expect(alertBefore).toBe(2);

      // 403 xảy ra ngoài act() -> forbidMails chạy ngay, React CHƯA dựng lại / chưa áp enabled: false.
      heldAlert.reject(apiError(403, 'FORBIDDEN'));
      await drainMicrotasks();
      expect(userQueueKeysOf(queryClient)).toEqual([]);

      // Ngay lúc này (trước khi React dựng lại), POST hoàn tất (200 hoặc 404).
      if (writeOutcome instanceof Error) {
        heldWrite.reject(writeOutcome);
      } else {
        heldWrite.resolve(writeOutcome);
      }
      await pendingWrite;
      await drainMicrotasks();

      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);

      await advance(2 * REFRESH_MS);
      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
      expect(screen.queryByRole('alert')?.textContent).toContain(
        'Bạn không có quyền thực hiện thao tác này.',
      );
      expect(rowIds()).toEqual([]);
      expect(userQueueEntriesOf(queryClient).every((q) => q.state.data === undefined)).toBe(true);
    },
  );

  it('T03-21c: cảnh báo nền nhận 403 rồi lượt đọc bị hủy ngay, ở mọi nhịp: vẫn sạch cả màn, 0 GET thêm', async () => {
    for (let ticks = 0; ticks < 8; ticks += 1) {
      const nextAlert = createDeferred<EmailQueueAlertDto>();
      let isHeld = false;
      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path }) => {
          if (path !== '/emails/queue/alert') return NOT_HANDLED;
          return isHeld ? nextAlert.promise : makeAlert({ over_wait: true, wait_minutes: 15 });
        },
      });
      const { queryClient, unmount } = renderMailbox(QUEUE);
      await advance();
      expect([ticks, rowIds().length]).toEqual([ticks, 2]);
      isHeld = true;
      const alertKey = ['mailbox', 'queueAlert', ME_ID];
      const alertBefore = api.gets('/emails/queue/alert').length;
      const queueBefore = api.gets('/emails/queue').length;
      act(() => void queryClient.refetchQueries({ queryKey: alertKey }));
      expect([ticks, api.gets('/emails/queue/alert').length]).toEqual([ticks, alertBefore + 1]);
      await act(async () => {
        nextAlert.reject(apiError(403, 'FORBIDDEN'));
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        await queryClient.cancelQueries({ queryKey: alertKey });
      });
      await advance();
      expect([ticks, rowIds(), tabNames()]).toEqual([ticks, [], ['Chờ xử lý', 'Đã sửa']]);
      expect(screen.queryByRole('alert')?.textContent).toContain(
        'Bạn không có quyền thực hiện thao tác này.',
      );
      expect([
        ticks,
        api.gets('/emails/queue/alert').length,
        api.gets('/emails/queue').length,
      ]).toEqual([ticks, alertBefore + 1, queueBefore]);
      unmount();
    }
  });

  it.each(['list', 'otherTab', 'alert'] as const)(
    'T03-21d: GET nền của %s nhận 403 rồi màn gỡ, ở mọi nhịp, kể cả trước khi mã nhận được: vẫn dọn đủ, đúng một lần, 0 GET thêm',
    async (target) => {
      for (let ticks = 0; ticks < 8; ticks += 1) {
        const denial = createDeferred<never>();
        let isHeld = false;
        const api = mockMailboxApi({
          emails: [...queued(2), ...handledMails(1)],
          handler: ({ path, query }) => {
            const name =
              path === '/emails/queue/alert'
                ? 'alert'
                : path !== '/emails/queue'
                  ? null
                  : query['page_size'] === 1
                    ? 'otherTab'
                    : 'list';
            if (isHeld && name === target) return denial.promise;
            return name === 'alert'
              ? makeAlert({ over_wait: true, wait_minutes: 15 })
              : NOT_HANDLED;
          },
        });
        const { queryClient, unmount } = renderMailbox(QUEUE);
        await advance();
        expect([ticks, rowIds().length]).toEqual([ticks, 2]);
        const detailKey = mailboxKeys.detail(ME_ID, 301);
        const searchKey = equipmentKeys.listEquipment(ME_ID, { terminal_no: '009' });
        const reviewsKey = ['emailReviews', 'list', ME_ID, 1, null];
        const seed = () => {
          queryClient.setQueryData(detailKey, makeQueued({ id: 301 }));
          queryClient.setQueryData(searchKey, { items: [], total: 0 });
          queryClient.setQueryData(reviewsKey, { items: [], total: 0 });
        };
        seed();
        const refused = userQueueEntriesOf(queryClient).find(({ queryKey }) =>
          target === 'alert'
            ? queryKey[1] === 'queueAlert'
            : queryKey[1] === 'queue' &&
              (queryKey[3] as { page_size: number }).page_size === (target === 'list' ? 50 : 1),
        )!;
        isHeld = true;
        const sent = api.requests.length;
        const oldKeys = userQueueKeysOf(queryClient).map((queryKey) => JSON.stringify(queryKey));
        const seqBefore = nextQueueView();
        const forbidSpy = spyForbidDone();
        void queryClient.refetchQueries({ queryKey: refused.queryKey, exact: true });
        expect([ticks, api.requests.length]).toEqual([ticks, sent + 1]);
        denial.reject(apiError(403, 'FORBIDDEN'));
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        unmount();
        await drainMicrotasks();
        const left = [detailKey, searchKey, reviewsKey].filter(
          (queryKey) => queryClient.getQueryData(queryKey) !== undefined,
        );
        expect([ticks, forbidSpy.mock.calls.length, left]).toEqual([ticks, 1, []]);
        // Màn kịp dựng lại trước khi gỡ thì để lại khóa trống của lượt mới, chưa từng đọc.
        const queueKeys = userQueueKeysOf(queryClient);
        const kept = queueKeys.filter(
          (queryKey) =>
            oldKeys.includes(JSON.stringify(queryKey)) ||
            queryClient.getQueryData(queryKey) !== undefined,
        );
        expect([ticks, oldKeys.length, kept]).toEqual([ticks, 3, []]);
        expect([ticks, currentQueueEpoch()]).toEqual([ticks, seqBefore + 1]);
        await advance(2 * REFRESH_MS);
        expect([ticks, api.requests.length]).toEqual([ticks, sent + 1]);
        forbidSpy.mockRestore();
      }
    },
  );

  it('T03-21e: đổi thẻ khi GET nền của thẻ cũ vừa nhận 403, ở mọi nhịp: màn báo không có quyền và chờ thử lại, không kẹt trống', async () => {
    for (let ticks = 0; ticks < 8; ticks += 1) {
      const denial = createDeferred<never>();
      let isHeld = false;
      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path, query }) => {
          if (path === '/emails/queue/alert') return makeAlert();
          return isHeld &&
            path === '/emails/queue' &&
            query['handled'] === false &&
            query['page_size'] === 50
            ? denial.promise
            : NOT_HANDLED;
        },
      });
      const { queryClient, unmount } = renderMailbox(QUEUE);
      await advance();
      expect([ticks, rowIds().length]).toEqual([ticks, 2]);
      const forbidSpy = spyForbidDone();
      const listKey = userQueueKeysOf(queryClient).find(
        (queryKey) => (queryKey[3] as { page_size?: number }).page_size === 50,
      )!;
      isHeld = true;
      act(() => void queryClient.refetchQueries({ queryKey: listKey, exact: true }));
      denial.reject(apiError(403, 'FORBIDDEN'));
      // Không bọc `act`: bọc thì mọi vi tác vụ chạy hết trước khi bấm.
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      openTab('handled');
      await advance();
      expect([ticks, forbidSpy.mock.calls.length, rowIds().length]).toEqual([ticks, 1, 0]);
      expect([ticks, screen.queryAllByRole('button', { name: 'Thử lại' }).length]).toEqual([
        ticks,
        1,
      ]);
      const sent = api.requests.length;
      await advance(2 * REFRESH_MS);
      expect([ticks, api.requests.length]).toEqual([ticks, sent]);

      isHeld = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await advance();
      expect([ticks, api.requests.length, rowIds().length]).toEqual([ticks, sent + 3, 1]);
      forbidSpy.mockRestore();
      unmount();
    }
  });

  describe('T03-21f: màn chỉ nhận tin của chính ba truy vấn hàng đợi', () => {
    const NO_RIGHT = 'Bạn không có quyền thực hiện thao tác này.';
    const OTHER_USER = ME_ID + 1;
    const buildQuery = (client: QueryClient, queryKey: QueryKey) =>
      client.getQueryCache().build<unknown, Error, unknown, QueryKey>(client, { queryKey });

    async function openQueue() {
      const denial = createDeferred<never>();
      let isHeld = false;
      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path, query }) => {
          if (path === '/emails/queue/alert') return makeAlert();
          return isHeld && path === '/emails/queue' && query['page_size'] === 50
            ? denial.promise
            : NOT_HANDLED;
        },
      });
      const { queryClient } = renderMailbox(QUEUE);
      await advance();
      expect(rowIds()).toEqual([301, 302]);
      const listKey = userQueueKeysOf(queryClient).find(
        (queryKey) => (queryKey[3] as { page_size?: number }).page_size === 50,
      )!;
      return {
        api,
        queryClient,
        /** GET nền của danh sách nhận 403, dừng ngay khi tin đã phát, React chưa dựng lại. */
        refuseList: async () => {
          isHeld = true;
          act(() => void queryClient.refetchQueries({ queryKey: listKey, exact: true }));
          const epoch = currentQueueEpoch();
          denial.reject(apiError(403, 'FORBIDDEN'));
          for (let tick = 0; tick < 50 && currentQueueEpoch() === epoch; tick += 1) {
            await Promise.resolve();
          }
          expect(currentQueueEpoch() === epoch).toBe(false);
          // Đối chứng: màn còn nguyên lần dựng trước khi bị từ chối.
          expect(rowIds()).toEqual([301, 302]);
        },
        allowList: () => {
          isHeld = false;
        },
      };
    }

    it.each([
      {
        label: 'khóa khác nhận 404',
        keyOf: () => ['khóa khác'],
        error: () => apiError(404, 'NOT_FOUND'),
      },
      {
        label: 'khóa khác nhận 403',
        keyOf: () => ['khóa khác'],
        error: () => apiError(403, 'CSRF_INVALID'),
      },
      {
        label: 'khóa hàng đợi thứ hai nhận 403',
        keyOf: () => mailboxKeys.queue(ME_ID, { page: 9 }, currentQueueEpoch()),
        error: () => apiError(403, 'CSRF_INVALID'),
      },
    ])(
      'hàng đợi nhận 403 rồi $label, trước khi React dựng lại: giữ thông báo của lỗi đầu, 0 GET thêm; thử lại được',
      async ({ keyOf, error }) => {
        const { api, queryClient, refuseList, allowList } = await openQueue();
        await refuseList();
        const sent = api.requests.length;
        const heard = vi.fn();
        const stop = subscribeRefusals(queryClient, heard);
        settleRefusal(queryClient, buildQuery(queryClient, keyOf()), error());
        stop();
        expect(heard).toHaveBeenCalledTimes(1);
        await advance();
        expect(screen.queryAllByRole('alert').map(({ textContent }) => textContent)).toEqual([
          `${NO_RIGHT}Thử lại`,
        ]);
        expect(rowIds()).toEqual([]);
        await advance(2 * REFRESH_MS);
        expect(api.requests.length).toBe(sent);

        allowList();
        fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
        await advance();
        expect([rowIds(), api.requests.length]).toEqual([[301, 302], sent + 3]);
      },
    );

    // Mã lượt đổi trước khi phát tin, để chỉ còn đúng một điều kiện loại tin này.
    it.each([
      {
        label: 'khóa khác, 403',
        key: ['khóa khác'],
        error: () => apiError(403, 'FORBIDDEN'),
        isLocked: false,
      },
      {
        label: 'chi tiết thư của mình, 403',
        key: mailboxKeys.detail(ME_ID, 301),
        error: () => apiError(403, 'FORBIDDEN'),
        isLocked: false,
      },
      {
        label: 'hàng đợi của người khác, 403',
        key: mailboxKeys.queue(OTHER_USER, { page: 1 }, 0),
        error: () => apiError(403, 'FORBIDDEN'),
        isLocked: false,
      },
      {
        label: 'hàng đợi của mình, 404',
        key: mailboxKeys.queue(ME_ID, { page: 9 }, 0),
        error: () => apiError(404, 'NOT_FOUND'),
        isLocked: false,
      },
      {
        label: 'hàng đợi của mình, 403',
        key: mailboxKeys.queue(ME_ID, { page: 9 }, 0),
        error: () => apiError(403, 'FORBIDDEN'),
        isLocked: true,
      },
      {
        label: 'cảnh báo của mình, 403',
        key: mailboxKeys.queueAlert(ME_ID, 0),
        error: () => apiError(403, 'FORBIDDEN'),
        isLocked: true,
      },
    ])('chỉ có tin của $label: màn bị khóa là $isLocked', async ({ key, error, isLocked }) => {
      const { api, queryClient } = await openQueue();
      const sent = api.requests.length;
      startQueueEpoch();
      settleRefusal(queryClient, buildQuery(queryClient, key), error());
      await advance();
      expect([
        rowIds(),
        screen.queryAllByRole('alert').map(({ textContent }) => textContent),
        api.requests.length,
      ]).toEqual(isLocked ? [[], [`${NO_RIGHT}Thử lại`], sent] : [[301, 302], [], sent]);
      // Cả trang, không chỉ `role="alert"`.
      expect(pageShows(NO_RIGHT)).toBe(isLocked);
    });

    it('chỉ khóa khác nhận 404, mã lượt không đổi: màn không bị khóa', async () => {
      const { api, queryClient } = await openQueue();
      const sent = api.requests.length;
      settleRefusal(
        queryClient,
        buildQuery(queryClient, ['khóa khác']),
        apiError(404, 'NOT_FOUND'),
      );
      await advance();
      expect([rowIds(), buttons('Thử lại').length]).toEqual([[301, 302], 0]);
      expect(api.requests.length).toBe(sent);
    });
  });

  it.each(['list', 'otherTab', 'alert'] as const)(
    'T03-23d: truy vấn %s trả 403 trước trong khi hai truy vấn kia giữ rồi thả 200 muộn -> sạch màn/cache, đúng 1 lần dọn, 0 GET thêm từ trước 403',
    async (forbiddenTarget) => {
      const forbidSpy = spyForbidDone();
      const heldList = createDeferred<void>();
      const heldOther = createDeferred<void>();
      const heldAlert = createDeferred<EmailQueueAlertDto>();
      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path, query }, serve) => {
          if (path === '/emails/queue' && query['page_size'] === 50) {
            return heldList.promise.then(serve);
          }
          if (path === '/emails/queue' && query['page_size'] === 1) {
            return heldOther.promise.then(serve);
          }
          if (path === '/emails/queue/alert') {
            return heldAlert.promise;
          }
          return NOT_HANDLED;
        },
      });
      const { queryClient } = renderMailbox(QUEUE);
      queryClient.setQueryData(mailboxKeys.detail(ME_ID, 301), makeQueued({ id: 301 }));
      queryClient.setQueryData(
        equipmentKeys.listEquipment(ME_ID, { customer_id: 20, terminal_no: '009' }),
        { items: [], total: 0 },
      );
      await flushZero();

      const queueBefore = api.gets('/emails/queue').length;
      const alertBefore = api.gets('/emails/queue/alert').length;
      const epochBefore = currentQueueEpoch();
      const alertViewBefore = alertViewOf(
        queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })[0]
          ?.queryKey,
      );
      expect([queueBefore, alertBefore]).toEqual([2, 1]);
      expect(alertViewBefore).not.toBeNull();

      await act(async () => {
        if (forbiddenTarget === 'list') heldList.reject(apiError(403, 'FORBIDDEN'));
        if (forbiddenTarget === 'otherTab') heldOther.reject(apiError(403, 'FORBIDDEN'));
        if (forbiddenTarget === 'alert') heldAlert.reject(apiError(403, 'FORBIDDEN'));
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(forbidSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')?.textContent).toContain(
        'Bạn không có quyền thực hiện thao tác này.',
      );
      expect(rowIds()).toEqual([]);
      expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['mailbox'] })
          .every((q) => q.state.data === undefined),
      ).toBe(true);
      expect(hasQueueEpoch(userQueueKeysOf(queryClient), epochBefore)).toBe(false);
      expect(hasAlertView(userQueueKeysOf(queryClient), alertViewBefore!)).toBe(false);
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: equipmentKeys.listEquipment(ME_ID).slice(0, 3) }),
      ).toHaveLength(0);

      // Thả hai truy vấn đang giữ trả 200 muộn -> không hiện lại dữ liệu, không vào cache, 0 GET thêm.
      await act(async () => {
        if (forbiddenTarget !== 'list') heldList.resolve();
        if (forbiddenTarget !== 'otherTab') heldOther.resolve();
        if (forbiddenTarget !== 'alert') {
          heldAlert.resolve(makeAlert({ over_wait: true, wait_minutes: 15 }));
        }
        await Promise.allSettled([heldList.promise, heldOther.promise, heldAlert.promise]);
      });
      await advance(2 * REFRESH_MS);
      expect(forbidSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')?.textContent).toContain(
        'Bạn không có quyền thực hiện thao tác này.',
      );
      expect(rowIds()).toEqual([]);
      expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['mailbox'] })
          .every((q) => q.state.data === undefined),
      ).toBe(true);
      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
    },
  );

  it('đang có cảnh báo, đổi bộ lọc rồi danh sách trả 403 -> mất ngay cảnh báo cũ và toàn bộ cache, 0 GET thêm từ trước 403', async () => {
    const heldFilteredList = createDeferred<void>();
    let holdFilteredList = false;
    const api = mockMailboxApi({
      emails: [...queued(2), ...handledMails(1)],
      handler: ({ path, query }, serve) => {
        if (path === '/emails/queue/alert') return makeAlert({ over_wait: true, wait_minutes: 15 });
        if (path === '/emails/queue' && holdFilteredList && query['q'] === 'loc') {
          return heldFilteredList.promise.then(serve);
        }
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(QUEUE);
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 301), makeQueued({ id: 301 }));
    queryClient.setQueryData(
      equipmentKeys.listEquipment(ME_ID, { customer_id: 20, terminal_no: '009' }),
      { items: [], total: 0 },
    );
    await advance();
    expect(rowIds()).toEqual([301, 302]);
    expect(screen.queryByRole('alert')?.textContent).toBe(
      'Có thư chờ quá 15 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
    );

    holdFilteredList = true;
    typeText('Tìm thư', 'loc');
    fireEvent.submit(control('Tìm thư').form!);
    await flushZero();

    const queueBefore = api.gets('/emails/queue').length;
    const alertBefore = api.gets('/emails/queue/alert').length;

    await act(async () => {
      heldFilteredList.reject(apiError(403, 'FORBIDDEN'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.queryByRole('alert')?.textContent).toContain(
      'Bạn không có quyền thực hiện thao tác này.',
    );
    expect(rowIds()).toEqual([]);
    expect(tabNames()).toEqual(['Chờ xử lý', 'Đã sửa']);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox'] })
        .every((q) => q.state.data === undefined),
    ).toBe(true);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: equipmentKeys.listEquipment(ME_ID).slice(0, 3) }),
    ).toHaveLength(0);

    await advance(2 * REFRESH_MS);
    expect(api.gets('/emails/queue').length).toBe(queueBefore);
    expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
  });

  it.each(['list', 'alert'] as const)(
    'hồi quy 60s (%s trả 403): hẹn giờ 60 giây nổ sau remove và trước passive useEffect -> 0 GET thêm, không dựng lại khóa cũ; Thử lại bật lại hẹn giờ 60 giây',
    async (source403) => {
      const held403List = createDeferred<void>();
      const held403Alert = createDeferred<EmailQueueAlertDto>();
      let holdList = false;
      let alertCall = 0;
      let alertAfterRetry: EmailQueueAlertDto = makeAlert({ over_wait: true, wait_minutes: 20 });

      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path, query }, serve) => {
          if (path === '/emails/queue' && query['page_size'] === 50 && holdList) {
            return held403List.promise.then(serve);
          }
          if (path === '/emails/queue/alert') {
            alertCall += 1;
            if (alertCall === 1) return makeAlert({ over_wait: true, wait_minutes: 15 });
            if (source403 === 'alert' && alertCall === 2) return held403Alert.promise;
            return alertAfterRetry;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient } = renderMailbox(QUEUE);
      await flushZero();
      expect(rowIds()).toEqual([301, 302]);
      expect(api.gets('/emails/queue/alert').length).toBe(1);
      const oldAlertKey = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox', 'queueAlert', ME_ID] })[0]?.queryKey;
      const oldAlertView = alertViewOf(oldAlertKey);
      expect(oldAlertKey).toBeDefined();
      expect(oldAlertView).not.toBeNull();

      if (source403 === 'list') {
        // Tiến tới sát 1ms trước hẹn giờ 60 giây (t = 59_999ms), rồi gửi lọc danh sách sẽ trả 403.
        act(() => {
          vi.advanceTimersByTime(REFRESH_MS - 1);
        });
        holdList = true;
        typeText('Tìm thư', 'tim');
        fireEvent.submit(control('Tìm thư').form!);
        await flushZero();
      } else {
        // Cho hẹn giờ 60 giây lần 1 phát GET #2 bị giữ, rồi tiến tới sát 1ms trước lần 2 (t = 119_999ms).
        act(() => {
          vi.advanceTimersByTime(REFRESH_MS);
        });
        await flushZero();
        expect(api.gets('/emails/queue/alert').length).toBe(2);
        act(() => {
          vi.advanceTimersByTime(REFRESH_MS - 1);
        });
      }

      // Đếm GET TỪ TRƯỚC LÚC 403.
      const queueBefore = api.gets('/emails/queue').length;
      const alertBefore = api.gets('/emails/queue/alert').length;
      const epochBefore = currentQueueEpoch();

      // Khi forbidMails vừa xong (sau remove, trước khi React chạy passive useEffect), nổ hẹn giờ 60s.
      let timerFiredBeforeEffect = false;
      spyForbidDone((qc) => {
        expect(qc.getQueryCache().find({ queryKey: oldAlertKey! })).toBeUndefined();
        expect(hasQueueEpoch(userQueueKeysOf(qc), epochBefore)).toBe(false);
        expect(hasAlertView(userQueueKeysOf(qc), oldAlertView!)).toBe(false);
        vi.advanceTimersByTime(source403 === 'list' ? 1 : REFRESH_MS);
        timerFiredBeforeEffect = true;
      });

      // 403 xảy ra ngoài act(): forbidMails chạy và hẹn giờ 60s nổ trước passive useEffect!
      if (source403 === 'list') {
        held403List.reject(apiError(403, 'FORBIDDEN'));
      } else {
        held403Alert.reject(apiError(403, 'FORBIDDEN'));
      }
      await drainMicrotasks();
      expect(timerFiredBeforeEffect).toBe(true);

      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
      expect(queryClient.getQueryCache().find({ queryKey: oldAlertKey! })).toBeUndefined();

      // Sau khi React dựng lại và qua thêm 2 chu kỳ: vẫn 0 GET thêm, không còn khóa cũ.
      await advance(2 * REFRESH_MS);
      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
      expect(queryClient.getQueryCache().find({ queryKey: oldAlertKey! })).toBeUndefined();

      // Bấm Thử lại: observer nhận khóa mới, enabled trở lại đúng và hẹn giờ 60 giây chạy tiếp!
      holdList = false;
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      });
      await flushZero();
      expect(api.gets('/emails/queue').length).toBe(queueBefore + 2);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );

      alertAfterRetry = makeAlert({ over_wait: true, wait_minutes: 25 });
      await advance(REFRESH_MS);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 2);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
    },
  );

  it.each(['alert', 'list'] as const)(
    'T03-23e (%s trả 403): effect cũ từ lần dựng trước 403 chạy sau forbidMails -> 0 GET thêm ở cả 3 truy vấn, không khóa cũ nào có dữ liệu; Thử lại đủ 3 GET và hẹn giờ 60s chạy lại',
    async (source403) => {
      const heldList = createDeferred<{ items: EmailDetailDto[]; total: number }>();
      const heldOther = createDeferred<{ items: EmailDetailDto[]; total: number }>();
      const heldAlert = createDeferred<EmailQueueAlertDto>();
      let holdRound1 = true;
      let alertAnswer = makeAlert({ over_wait: true, wait_minutes: 20 });

      const api = mockMailboxApi({
        emails: [...queued(2), ...handledMails(1)],
        handler: ({ path, query }) => {
          if (holdRound1) {
            if (path === '/emails/queue' && query['page_size'] === 50) return heldList.promise;
            if (path === '/emails/queue' && query['page_size'] === 1) return heldOther.promise;
            if (path === '/emails/queue/alert') return heldAlert.promise;
          }
          if (path === '/emails/queue/alert') return alertAnswer;
          return NOT_HANDLED;
        },
      });

      const { router, queryClient } = renderMailbox(QUEUE);
      await flushZero();

      const queueBefore = api.gets('/emails/queue').length;
      const alertBefore = api.gets('/emails/queue/alert').length;
      const epochBefore = currentQueueEpoch();
      const oldEntries = userQueueEntriesOf(queryClient);
      const oldAlertKey = oldEntries.find((q) => q.queryKey[1] === 'queueAlert')?.queryKey;
      const oldAlertView = alertViewOf(oldAlertKey);
      expect([queueBefore, alertBefore]).toEqual([2, 1]);
      expect(oldEntries).toHaveLength(3);
      expect(oldAlertView).not.toBeNull();

      // Theo dõi thứ tự: forbidMails xong TRƯỚC, rồi mới tới setOptions(enabled: true) của effect cũ.
      const events: string[] = [];
      const forbidDone = createDeferred<void>();
      spyForbidDone(() => {
        events.push('forbidMails:done');
        forbidDone.resolve();
      });

      for (const entry of oldEntries) {
        const observer = entry.observers[0];
        expect(observer).toBeDefined();
        const tag =
          entry.queryKey[1] === 'queueAlert'
            ? 'alert'
            : (entry.queryKey[3] as { page_size?: number } | null)?.page_size === 1
              ? 'otherTab'
              : 'list';
        const realSetOptions = observer!.setOptions.bind(observer!);
        vi.spyOn(observer!, 'setOptions').mockImplementation((opts) => {
          const isOldKey =
            tag === 'alert'
              ? hasAlertView([opts.queryKey], oldAlertView!)
              : hasQueueEpoch([opts.queryKey], epochBefore);
          if (opts.enabled === true && isOldKey) {
            events.push(`stale:setOptions:${tag}`);
          }
          return realSetOptions(opts);
        });
      }

      // Bấm lại menu hàng đợi trong startTransition ngoài act(): React dựng và commit màn mới ở
      // lượt setImmediate #1 rồi nhường luồng (needsPaint) sang setImmediate #2 cho passive useEffect.
      startTransition(() => {
        router().navigate('/hang-doi-thu');
      });
      await drainMicrotasks();
      await new Promise<void>((resolve) => {
        if (realSetImmediate === undefined) {
          throw new Error('setImmediate unavailable');
        }
        realSetImmediate(resolve);
      });

      // Trả 403 ngay trong khe giữa commit của lần dựng cũ và passive useEffect đang chờ.
      if (source403 === 'alert') {
        heldAlert.reject(apiError(403, 'FORBIDDEN'));
      } else {
        heldList.reject(apiError(403, 'FORBIDDEN'));
      }
      await forbidDone.promise;

      // Bây giờ mới cho passive effect cũ (và nhịp dựng lại tiếp theo) chạy xong.
      await advance(2 * REFRESH_MS);

      // Chứng minh đúng thứ tự: forbidMails chạy xong TRƯỚC khi effect cũ gọi setOptions(enabled: true).
      const forbidIdx = events.indexOf('forbidMails:done');
      expect(forbidIdx).toBeGreaterThanOrEqual(0);
      for (const tag of ['list', 'otherTab', 'alert'].filter((name) => name !== source403)) {
        expect(events.indexOf(`stale:setOptions:${tag}`)).toBeGreaterThan(forbidIdx);
      }
      // Khóa vừa bị từ chối có được bật lại hay không là do nhịp dựng của React, không phải hợp đồng:
      // hợp đồng là 0 GET, đếm ngay dưới đây. Ca áp lại tùy chọn cũ có chủ đích ở `useDeniedQuery.test.tsx`.

      // 0 GET thêm ở cả 3 truy vấn tính từ trước 403; không khóa cũ nào có dữ liệu; màn báo không có quyền.
      expect(api.gets('/emails/queue').length).toBe(queueBefore);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore);
      expect(
        userQueueEntriesOf(queryClient)
          .filter(
            (q) =>
              hasQueueEpoch([q.queryKey], epochBefore) || hasAlertView([q.queryKey], oldAlertView!),
          )
          .every((q) => q.state.data === undefined),
      ).toBe(true);
      expect(screen.queryByRole('alert')?.textContent).toContain(
        'Bạn không có quyền thực hiện thao tác này.',
      );
      expect(rowIds()).toEqual([]);

      // Thử lại: đủ 3 GET và hẹn giờ 60 giây chạy lại.
      holdRound1 = false;
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      });
      await flushZero();
      expectGets(
        api,
        [WAITING, { handled: true, ...COUNT_ONLY }],
        'Thử lại phải gửi đúng GET danh sách và GET đếm thẻ kia',
        queueBefore,
      );
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 1);
      expect(rowIds()).toEqual([301, 302]);
      expect(tabNames()).toEqual(['Chờ xử lý (2)', 'Đã sửa (1)']);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 20 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );

      alertAnswer = makeAlert({ over_wait: true, wait_minutes: 25 });
      await advance(REFRESH_MS);
      expect(api.gets('/emails/queue/alert').length).toBe(alertBefore + 2);
      expect(screen.queryByRole('alert')?.textContent).toBe(
        'Có thư chờ quá 25 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
      );
    },
  );

  it.each([
    ['500', apiError(500, 'INTERNAL_ERROR')],
    ['mất mạng', new TypeError('Failed to fetch')],
  ])(
    'T03-18: API cảnh báo lỗi %s lúc tải đầu và lúc tự tải lại -> danh sách vẫn hiện, không còn cảnh báo, lần sau 200 thì phục hồi',
    async (_label, err) => {
      // 1. Lỗi ngay lúc tải đầu
      mockMailboxApi({
        emails: queued(2),
        handler: ({ path }) => {
          if (path === '/emails/queue/alert') throw err;
          return NOT_HANDLED;
        },
      });
      const first = renderMailbox(QUEUE);
      await advance();
      expect(rowIds()).toEqual([301, 302]);
      expect(screen.queryByRole('alert')).toBeNull();
      first.unmount();

      // 2. Đã có cảnh báo rồi, tự tải lại gặp lỗi -> bỏ cảnh báo cũ, danh sách vẫn hiện; lần sau 200 thì hiện lại
      let current: EmailQueueAlertDto | Error = makeAlert({ over_wait: true, wait_minutes: 15 });
      mockMailboxApi({
        emails: queued(2),
        handler: ({ path }) => {
          if (path !== '/emails/queue/alert') return NOT_HANDLED;
          if (current instanceof Error) throw current;
          return current;
        },
      });
      renderMailbox(QUEUE);
      await advance();
      expect(screen.queryByRole('alert')?.textContent).toContain('quá 15 phút làm việc');
      expect(rowIds()).toEqual([301, 302]);

      current = err;
      await advance(REFRESH_MS);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(rowIds()).toEqual([301, 302]);

      current = makeAlert({ over_wait: true, wait_minutes: 15 });
      await advance(REFRESH_MS);
      expect(screen.queryByRole('alert')?.textContent).toContain('quá 15 phút làm việc');
    },
  );
});
