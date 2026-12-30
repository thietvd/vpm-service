import { act, screen } from '@testing-library/react';
import type { EmailDetailDto, EmailSourceDto } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  clickButton,
  EQUIPMENT,
  makeEmail,
  makeParsed,
  makeQueued,
  ME_ID,
  mockMailboxApi,
  NOT_HANDLED,
  pageShows,
  panelText,
  refetchInBackground,
  renderMailbox,
  settle,
  setupMailboxTests,
  SOURCE_CANARY,
  waitForDetail,
} from '../../../test/helpers/mailbox';
import { beforeFirstRefresh, expectRequestSet } from '../../../test/helpers/revocation';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import i18n from '../../i18n';
import { dropReviewedMail } from '../../queries/email-reviews';
import { mailboxKeys } from '../../queries/mailbox';

const PATH = '/hop-thu/301';
const DETAIL_KEY = mailboxKeys.detail(ME_ID, 301);
const SOURCE_KEY = mailboxKeys.source(ME_ID, 301);
const SHOW_SOURCE = 'Xem thư gốc';

/** Nhãn và giá trị của một khối, theo đúng thứ tự trên màn. */
function facts(testId: string): Record<string, string> {
  const pairs = Array.from(
    screen.getByTestId(testId).querySelectorAll('.mantine-SimpleGrid-root > *'),
    (item) => Array.from(item.children, (child) => child.textContent ?? ''),
  );
  return Object.fromEntries(pairs) as Record<string, string>;
}

async function openDetail(email: Partial<EmailDetailDto> = {}, source?: EmailSourceDto) {
  const api = mockMailboxApi({ emails: [makeEmail(email)], ...(source ? { source } : {}) });
  const view = renderMailbox(PATH);
  await waitForDetail();
  return { ...api, ...view };
}

describe('EM-01 chi tiết thư', () => {
  setupMailboxTests();

  it('hiện đủ đầu trang, kết quả máy đọc, máy, liên hệ, xác thực', async () => {
    await openDetail({
      state: 'HANG_DOI_TAY',
      reason: 'LOAI_LOI_CAN_DUYET',
      lifecycle: 'LOAI_LOI_CAN_DUYET',
      retry_count: 2,
      last_error: 'EML_READ_FAILED',
      parsed: makeParsed({
        tower: {
          tower: 'RIGHT',
          tower_note: 'Ghi chú mẫu',
          tower_inferred: true,
          tower_key: 'RIGHT',
        },
        warning_flags: ['THIEU_MUC_SLA', 'THIEU_CHI_NHANH'],
        repeat: { repeat: true, same_problem: false },
      }),
    });
    expectSafe(
      document.querySelector('h1')?.textContent === 'Thư mẫu 301' && pageShows('Chờ xử lý tay'),
      'Phải hiện tiêu đề và trạng thái',
    );
    expectSafeEqual(
      facts('email-header'),
      {
        'Lý do': 'Loại lỗi cần duyệt',
        'Giờ nhận': '20/12/2026 09:30',
        'Người gửi': 'tms.mau@example.com',
        'Khách hàng': 'Khách Hai Mươi',
      },
      'Đầu trang phải đúng',
    );
    expectSafeEqual(
      facts('email-parsed'),
      {
        'Mã sự cố': 'INC0000000001',
        Bước: 'Assigned',
        'Giờ lỗi': '20/12/2026 09:15',
        'Mã máy': '00900001',
        'Tên máy': 'VTM VITRIMAU',
        'Địa chỉ máy': 'Số 1 Đường Mẫu',
        'Mô tả lỗi': 'Lỗi mẫu dòng một\nLỗi mẫu dòng hai',
        Tháp: 'Phải (suy luận)',
        'Ghi chú tháp': 'Ghi chú mẫu',
        'Nhánh dự kiến': 'Chờ duyệt loại lỗi',
        'Kết quả tra máy': 'Tìm thấy máy',
        'Cảnh báo lặp': 'Có, khác lỗi lần trước',
        'Cần chú ý': 'Máy chưa có mức SLA\nMáy chưa có chi nhánh',
      },
      'Kết quả máy đọc phải đúng',
    );
    expectSafeEqual(
      facts('email-equipment'),
      {
        'Mã máy': '00900001',
        'Số S/N': 'SN-0101',
        Trạm: 'Trạm Mẫu',
        Nguồn: 'Khớp từ thư này',
      },
      'Khối máy phải đúng',
    );
    expectSafe(
      panelText('email-contacts') === 'Liên hệLiên Hệ Mẫu 0900000001',
      'Khối liên hệ phải hiện nguyên dòng',
    );
    expectSafeEqual(
      facts('email-processing'),
      {
        SPF: 'pass',
        DKIM: 'neutral',
        DMARC: 'pass',
        'Số lần thử': '2',
        'Lỗi gần nhất': 'Không mở được tệp thư gốc',
      },
      'Khối xác thực phải đúng',
    );
    expectSafe(
      panelText('email-manual') === null && panelText('email-ignored') === null,
      'Chưa sửa, chưa bỏ qua thì không có hai khối đó',
    );
  });

  it('máy chủ che phần tra máy thì không khẳng định là không có máy hay không có cảnh báo', async () => {
    await openDetail({
      equipment: null,
      equipment_from: null,
      auth_result: null,
      parsed: makeParsed({ match: null, enrich: null, warning_flags: [] }),
    });
    expectSafe(panelText('email-equipment') === 'MáyChưa khớp máy', 'Khối máy theo máy hiệu lực');
    const parsed = facts('email-parsed');
    expectSafe(
      !('Kết quả tra máy' in parsed) && !('Cần chú ý' in parsed),
      'Không được viết gì về phần bị che',
    );
    expectSafe(facts('email-processing')['SPF'] === '—', 'Chưa có kết quả xác thực thì hiện gạch');
  });

  it('khối bản sửa chỉ có trường đã sửa, khối bỏ qua có ghi chú và người bỏ qua', async () => {
    const edited: EmailDetailDto['manual'] = {
      equipment: EQUIPMENT,
      equipment_hidden: false,
      reference_no: null,
      fault_start_time: '2026-12-20T08:00:00+07:00',
      fault_description: null,
      tower: 'LEFT',
      contact_name: null,
      contact_phone: '0900000002',
      edited_by: { id: 7, full_name: 'Điều Phối Mẫu' },
      edited_at: '2026-12-20T10:00:00+07:00',
    };
    const email = {
      manual: edited,
      ignored: { note: 'Thư thử', by: null, at: '2026-12-20T11:00:00+07:00' },
    };
    const { unmount } = await openDetail(email);
    expectSafeEqual(
      facts('email-manual'),
      {
        'Máy đã chọn': '00900001\nTrạm Mẫu',
        'Giờ lỗi': '20/12/2026 08:00',
        Tháp: 'Trái',
        'Điện thoại liên hệ': '0900000002',
        'Người sửa': 'Điều Phối Mẫu',
        'Giờ sửa': '20/12/2026 10:00',
      },
      'Chỉ được hiện trường đã sửa',
    );
    expectSafeEqual(
      facts('email-ignored'),
      { 'Ghi chú': 'Thư thử', 'Người bỏ qua': 'Không rõ', 'Giờ bỏ qua': '20/12/2026 11:00' },
      'Khối bỏ qua phải đúng',
    );
    unmount();

    await openDetail({ manual: { ...edited, equipment: null, equipment_hidden: true } });
    expectSafe(
      facts('email-manual')['Máy đã chọn'] === 'Máy đã chọn thuộc trạm khác',
      'Máy ngoài phạm vi phải có câu thay',
    );
  });

  it.each([
    ['MOI', null, 'Thư mới nhận, hệ thống chưa đọc.'],
    ['LOI', null, 'Hệ thống gặp lỗi khi xử lý nên chưa đọc được thư này.'],
    ['BO_QUA', 'RE_FW', 'Thư bị bỏ qua nên hệ thống không đọc nội dung.'],
    ['BO_QUA', 'TU_CHOI_THU_CONG', 'Hệ thống không đọc được nội dung thư này.'],
    ['HANG_DOI_TAY', 'XAC_THUC_THAT_BAI', 'Thư đang chờ xử lý tay, hệ thống chưa đọc nội dung.'],
    ['HANG_DOI_TAY', 'LOI_HE_THONG', 'Hệ thống không đọc được thư này.'],
    ['TRUNG', null, 'Thư này chưa có kết quả đọc.'],
  ] as const)(
    'T05-07: chưa có kết quả đọc, thư %s lý do %s thì hiện đúng câu',
    async (state, reason, sentence) => {
      await openDetail({ state, reason, parsed: null, lifecycle: null });
      expectSafe(panelText('email-parsed') === `Kết quả máy đọc${sentence}`, 'Phải hiện đúng câu');
      expectSafe(
        panelText('email-contacts') === 'Liên hệChưa đọc được liên hệ nào từ thư này.',
        'Khối liên hệ phải có câu thay',
      );
    },
  );

  it.each([
    [
      'BO_QUA',
      'TU_CHOI_THU_CONG',
      'vi',
      'Kết quả máy đọcHệ thống không đọc được nội dung thư này.',
    ],
    [
      'BO_QUA',
      'TU_CHOI_THU_CONG',
      'en',
      'What the system readThe system could not read this email.',
    ],
    ['BO_QUA', 'RE_FW', 'vi', 'Kết quả máy đọcThư bị bỏ qua nên hệ thống không đọc nội dung.'],
    [
      'BO_QUA',
      'RE_FW',
      'en',
      'What the system readThis email was ignored, so the system did not read its content.',
    ],
  ] as const)(
    '#266: thư %s lý do %s chưa có kết quả đọc thì hiện đúng câu (%s)',
    async (state, reason, locale, panel) => {
      await openDetail({ state, reason, parsed: null, lifecycle: null });
      await act(() => i18n.changeLanguage(locale));
      expectSafe(panelText('email-parsed') === panel, 'Phải hiện đúng câu theo ngôn ngữ');
    },
  );

  it('T05-07: không còn tệp gốc thì không có nút xem', async () => {
    const { gets } = await openDetail({ has_source: false });
    expectSafe(buttons(SHOW_SOURCE).length === 0, 'Không được có nút xem thư gốc');
    expectSafe(
      pageShows('Hệ thống không còn lưu tệp gốc của thư này.'),
      'Phải nói rõ vì sao không xem được',
    );
    expectSafe(gets('/emails/301/source').length === 0, 'Không được gọi thư gốc');
  });

  it.each([
    ['vi', 'Thư gốcThư gốc đã hết hạn lưu.'],
    ['en', 'Original emailThe retention time of the original email has ended.'],
  ] as const)(
    '#275: tệp gốc đã xóa vì hết hạn lưu thì nói đúng lý do, không có nút xem (%s)',
    async (locale, panel) => {
      const { gets } = await openDetail({
        has_source: false,
        source_deleted_at: '2029-01-10T02:00:00+07:00',
      });
      await act(() => i18n.changeLanguage(locale));
      expectSafe(panelText('email-source') === panel, 'Khối thư gốc phải nói là đã hết hạn lưu');
      expectSafe(gets('/emails/301/source').length === 0, 'Không được gọi thư gốc');
    },
  );

  it('T05-05: chỉ tải thư gốc khi bấm, rời trang thì xóa khỏi cache', async () => {
    const { gets, router, queryClient } = await openDetail();
    await settle();
    expectSafe(gets('/emails/301/source').length === 0, 'Chưa bấm thì không được tải thư gốc');

    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');
    expectSafe(gets('/emails/301/source').length === 1, 'Bấm một lần thì tải một lần');

    act(() => router().navigate('/tai-khoan'));
    await waitForSafe(
      () => queryClient.getQueryCache().find({ queryKey: SOURCE_KEY }) === undefined,
      'Rời trang thì thư gốc phải ra khỏi cache',
    );
  });

  it('T05-05: ẩn thư gốc thì nội dung mất khỏi màn và cache', async () => {
    const { queryClient } = await openDetail();
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');
    await clickButton('Ẩn thư gốc');
    expectSafe(!pageShows(SOURCE_CANARY), 'Nội dung phải mất khỏi màn');
    await waitForSafe(
      () => queryClient.getQueryCache().find({ queryKey: SOURCE_KEY }) === undefined,
      'Ẩn thì thư gốc phải ra khỏi cache',
    );
  });

  it('T05-06: chữ có thẻ HTML và địa chỉ web hiện nguyên ký tự', async () => {
    await openDetail(
      {},
      {
        blocks: [
          { kind: 'text', lines: ['<b>x</b>', 'https://example.com', 'a & b'] },
          {
            kind: 'table',
            rows: [
              ['Cột <i>một</i>', 'Cột hai'],
              ['<img src=x onerror=alert(1)>', 'https://example.com/2'],
            ],
          },
          { kind: 'hidden_table', row_count: 7 },
        ],
        truncated: true,
      },
    );
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows('<b>x</b>'), 'Thẻ HTML phải hiện nguyên ký tự');
    const content = screen.getByTestId('email-source-content');
    expectSafe(
      content.querySelector('b, i, a, img, script, iframe') === null,
      'Không được dựng thẻ nào từ nội dung thư',
    );
    expectSafeEqual(
      Array.from(content.querySelectorAll('tr'), (row) =>
        Array.from(row.children, (cell) => `${cell.tagName} ${cell.textContent}`),
      ),
      [
        ['TH Cột <i>một</i>', 'TH Cột hai'],
        ['TD <img src=x onerror=alert(1)>', 'TD https://example.com/2'],
      ],
      'Bảng phải có dòng đầu là tiêu đề, giữ nguyên ký tự',
    );
    expectSafeEqual(
      screen
        .getAllByTestId('email-source-text')
        .map((block) => Array.from(block.children, (line) => line.textContent)),
      [['<b>x</b>', 'https://example.com', 'a & b']],
      'Khối chữ phải đủ từng dòng, giữ nguyên ký tự',
    );
    for (const text of ['Đã ẩn một bảng (7 dòng)', 'Thư dài quá, chỉ hiện phần đầu.']) {
      expectSafe(pageShows(text), 'Phải hiện đủ nội dung và lời báo');
    }
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'FORBIDDEN'],
  ])('T05-04a: đang xem mà tải lại nhận %i thì thư và thư gốc biến mất', async (status, code) => {
    let isDenied = false;
    const { gets } = mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301' && isDenied) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(PATH);
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');

    isDenied = true;
    refetchInBackground(queryClient, DETAIL_KEY);
    await waitForSafe(() => !pageShows('Thư mẫu 301'), 'Thư phải biến mất khỏi màn');
    await settle();
    expectSafe(!pageShows(SOURCE_CANARY), 'Thư gốc phải biến mất khỏi màn');
    expectSafe(
      queryClient.getQueryData(DETAIL_KEY) === undefined &&
        queryClient.getQueryData(SOURCE_KEY) === undefined,
      'Cả hai khóa phải ra khỏi cache',
    );

    isDenied = false;
    await clickButton('Thử lại');
    await waitForDetail();
    await settle();
    expectSafe(
      gets('/emails/301/source').length === 1 && buttons(SHOW_SOURCE).length === 1,
      'Thử lại được thì thư gốc vẫn đóng',
    );
  });

  it('T05-04b: thư gốc còn đang tải mà chi tiết nhận 404 thì phản hồi muộn không vào cache', async () => {
    const pending = createDeferred<EmailSourceDto>();
    let isDenied = false;
    mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301/source') return pending.promise;
        if (path === '/emails/301' && isDenied) throw apiError(404, 'NOT_FOUND');
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(PATH);
    await clickButton(SHOW_SOURCE);
    await waitForSafe(
      () => queryClient.isFetching({ queryKey: SOURCE_KEY }) === 1,
      'Thư gốc phải đang tải',
    );
    let didCacheSource = false;
    const stopWatching = queryClient.getQueryCache().subscribe(({ query }) => {
      const key = query.queryKey as readonly unknown[];
      didCacheSource ||= key[1] === 'source' && query.state.data !== undefined;
    });

    isDenied = true;
    refetchInBackground(queryClient, DETAIL_KEY);
    await waitForSafe(() => !pageShows('Thư mẫu 301'), 'Thư phải biến mất khỏi màn');
    const isCacheEmpty = () =>
      [DETAIL_KEY, SOURCE_KEY].every((key) => queryClient.getQueryData(key) === undefined);
    expectSafe(isCacheEmpty(), 'Ngay sau 404 cả hai khóa phải không còn dữ liệu');
    await act(async () => {
      pending.resolve({ blocks: [{ kind: 'text', lines: [SOURCE_CANARY] }], truncated: false });
      await pending.promise;
    });
    await settle();
    stopWatching();

    expectSafe(!pageShows(SOURCE_CANARY), 'Phản hồi muộn không được hiện');
    expectSafe(!didCacheSource, 'Phản hồi muộn không được vào cache');
    expectSafe(isCacheEmpty(), 'Sau phản hồi muộn cả hai khóa vẫn phải không có dữ liệu');
  });

  it('chi tiết lỗi tạm thời thì giữ nội dung đang xem và có nút thử lại', async () => {
    let isBroken = false;
    mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301' && isBroken) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(PATH);
    await waitForDetail();
    isBroken = true;
    refetchInBackground(queryClient, DETAIL_KEY);
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    expectSafe(pageShows('Thư mẫu 301'), 'Phải giữ nội dung đang xem');
    isBroken = false;
    await clickButton('Thử lại');
    await waitForSafe(() => buttons('Thử lại').length === 0, 'Tải lại được thì hết báo lỗi');
  });

  it.each([
    [503, 'EMAIL_SOURCE_UNAVAILABLE'],
    [404, 'NOT_FOUND'],
  ])('thư gốc trả %i thì phần còn lại của trang vẫn còn, thử lại được', async (status, code) => {
    let isBroken = true;
    mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301/source' && isBroken) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    renderMailbox(PATH);
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    expect(screen.queryByTestId('email-parsed') !== null).toBe(true);
    isBroken = false;
    await clickButton('Thử lại');
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Thử lại phải hiện thư gốc');
  });

  it.each([
    [404, 'NOT_FOUND'],
    [403, 'FORBIDDEN'],
  ])(
    'thư gốc đã hiện mà tải lại nhận %i thì mất khỏi màn và cache, chi tiết vẫn còn',
    async (status, code) => {
      let isDenied = false;
      mockMailboxApi({
        handler: ({ path }) => {
          if (path === '/emails/301/source' && isDenied) throw apiError(status, code);
          return NOT_HANDLED;
        },
      });
      const { queryClient } = renderMailbox(PATH);
      await clickButton(SHOW_SOURCE);
      await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');

      isDenied = true;
      refetchInBackground(queryClient, SOURCE_KEY);
      await waitForSafe(() => !pageShows(SOURCE_CANARY), 'Thư gốc phải biến mất khỏi màn');
      await settle();
      expectSafe(queryClient.getQueryData(SOURCE_KEY) === undefined, 'Thư gốc phải ra khỏi cache');
      expectSafe(
        panelText('email-parsed') !== null && pageShows('Thư mẫu 301'),
        'Chi tiết phải vẫn còn',
      );
      expectSafe(buttons('Thử lại').length === 1, 'Phải có nút thử lại');
    },
  );

  it('thư gốc đã hiện mà tải lại lỗi 503 thì giữ nội dung, có dải báo và thử lại được', async () => {
    let isBroken = false;
    mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301/source' && isBroken) {
          throw apiError(503, 'EMAIL_SOURCE_UNAVAILABLE');
        }
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(PATH);
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');

    isBroken = true;
    refetchInBackground(queryClient, SOURCE_KEY);
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Phải có nút thử lại thư gốc');
    expectSafe(
      pageShows(SOURCE_CANARY) && panelText('email-parsed') !== null,
      'Phải giữ thư gốc và chi tiết đang xem',
    );
    isBroken = false;
    await clickButton('Thử lại');
    await waitForSafe(() => buttons('Thử lại').length === 0, 'Tải lại được thì hết báo lỗi');
    expectSafe(pageShows(SOURCE_CANARY), 'Thư gốc phải vẫn hiện');
  });

  it('chuyển sang thư khác thì khung thư gốc đóng lại', async () => {
    const { gets } = mockMailboxApi({
      emails: [makeEmail(), makeEmail({ id: 302, subject: 'Thư mẫu 302' })],
    });
    const { router } = renderMailbox(PATH);
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Phải hiện thư gốc');
    act(() => router().navigate('/hop-thu/302'));
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư mới');
    await settle();
    expectSafe(!pageShows(SOURCE_CANARY), 'Khung thư gốc phải đóng');
    expectSafe(gets('/emails/302/source').length === 0, 'Không được tự tải thư gốc');
  });
});

describe('EM-01: thư vừa bị ẩn mà tùy chọn của lần dựng trước được áp lại trước khi màn tắt truy vấn', () => {
  setupMailboxTests();

  const REPROCESS = { method: 'POST', path: '/emails/301/reprocess', query: {}, body: {} };
  const GET_DETAIL = { method: 'GET', path: '/emails/301', query: {}, body: {} };
  const GET_SOURCE = { method: 'GET', path: '/emails/301/source', query: {}, body: {} };

  it.each([
    { label: 'lệnh của màn trả 404', via: 'hide', sent: [REPROCESS] },
    { label: 'PUT kiểm tay ở EM-03 trả 404', via: 'drop', sent: [] },
  ] as const)(
    '$label: không GET lại chi tiết hay thư gốc, thử lại thì GET đúng một lần rồi hiện thư',
    async ({ via, sent }) => {
      const api = mockMailboxApi({
        emails: [makeQueued()],
        handler: ({ method }) =>
          method === 'POST' ? Promise.reject(apiError(404, 'NOT_FOUND')) : NOT_HANDLED,
      });
      const { queryClient, session } = renderMailbox(PATH);
      await waitForDetail();
      await clickButton(SHOW_SOURCE);
      await waitForSafe(() => pageShows(SOURCE_CANARY), 'Thư gốc phải hiện');
      await settle();
      const cache = queryClient.getQueryCache();
      const watched = [DETAIL_KEY, SOURCE_KEY].map((queryKey) => {
        const { observers } = cache.find({ queryKey, exact: true })!;
        expect(observers.length).toBe(1);
        return { observer: observers[0]!, options: observers[0]!.options };
      });
      const cached = () =>
        [DETAIL_KEY, SOURCE_KEY].map((queryKey) => cache.find({ queryKey, exact: true }));
      const mark = api.requests.length;
      let hadKeys: boolean[] = [];
      const replay = () => {
        // Đối chứng: đang ở đúng khe, khóa vừa bị gỡ và cả hai nơi xem còn đang bật.
        hadKeys = cached().map((query) => query !== undefined);
        for (const { observer, options } of watched) {
          expect(options.enabled).toBe(true);
          observer.setOptions(options);
        }
      };

      if (via === 'hide') {
        beforeFirstRefresh(queryClient, replay);
        await clickButton('Chạy lại');
      } else {
        act(() => {
          dropReviewedMail(
            queryClient,
            ME_ID,
            301,
            session.getScopeGeneration(),
            apiError(404, 'NOT_FOUND'),
          );
          replay();
        });
      }
      await waitForSafe(() => buttons('Thử lại').length === 1, 'Màn phải báo không thấy thư');
      await settle();
      expect(hadKeys).toEqual([false, false]);
      expectRequestSet(api.requests.slice(mark), sent, 'Không được GET lại thư vừa mất');
      expect(cached().map((query) => query?.state.data === undefined)).toEqual([true, true]);
      expect(watched.map(({ observer }) => observer.getCurrentResult().data === undefined)).toEqual(
        [true, true],
      );
      expectSafe(
        panelText('email-header') === null && !pageShows(SOURCE_CANARY),
        'Màn không được còn nội dung thư',
      );

      const retryMark = api.requests.length;
      await clickButton('Thử lại');
      await waitForDetail();
      await settle();
      expectRequestSet(api.requests.slice(retryMark), [GET_DETAIL], 'Thử lại thì GET một lần');
      expectSafe(pageShows('Thư mẫu 301'), 'Thử lại phải hiện thư');

      const sourceMark = api.requests.length;
      await clickButton(SHOW_SOURCE);
      await waitForSafe(() => pageShows(SOURCE_CANARY), 'Mở lại thì đọc được thư gốc');
      expectRequestSet(api.requests.slice(sourceMark), [GET_SOURCE], 'Thư gốc GET một lần');
    },
  );
});
