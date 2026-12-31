import { QueryObserver } from '@tanstack/react-query';
import { act, screen } from '@testing-library/react';
import type { EmailDetailDto, EmailSourceDto } from '@vpm/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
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
import {
  beforeFirstRefresh,
  createLabeler,
  expectRequestSet,
  holdWrite,
  readCache,
} from '../../../test/helpers/revocation';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { dropReviewedMail, emailReviewKeys } from '../../queries/email-reviews';
import { equipmentKeys } from '../../queries/equipment';
import { evictQuery } from '../../queries/evict-query';
import { markMailHidden, markMailsReloaded } from '../../queries/mail-marks';
import { mailboxKeys } from '../../queries/mailbox';
import { readDenial } from '../../queries/read-denials';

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

describe('EM-01: thư gốc chỉ được đọc khi chi tiết của chính thư đó đang có dữ liệu', () => {
  setupMailboxTests();

  const PATH_B = '/hop-thu/302';
  const DETAIL_B = mailboxKeys.detail(ME_ID, 302);
  const SOURCE_B = mailboxKeys.source(ME_ID, 302);

  /** Mở A, gửi lệnh rồi sang B và mở thư gốc của B. Lệnh ở A còn chờ trả lời. */
  async function openSourceOfB(nextSource?: EmailSourceDto) {
    const command = createDeferred<unknown>();
    const nextDetail = createDeferred<void>();
    let isDetailHeld = false;
    let sourceGets = 0;
    const api = mockMailboxApi({
      emails: [makeQueued(), makeQueued({ id: 302, subject: 'Thư mẫu 302' })],
      handler: ({ method, path }, serve) => {
        if (method === 'POST') return command.promise;
        if (isDetailHeld && path === '/emails/302') return nextDetail.promise.then(serve);
        if (path === '/emails/302/source') {
          sourceGets += 1;
          if (sourceGets > 1 && nextSource !== undefined) return nextSource;
        }
        return NOT_HANDLED;
      },
    });
    const view = renderMailbox(PATH);
    await waitForDetail();
    await clickButton('Chạy lại');
    act(() => view.router().navigate(PATH_B));
    await waitForSafe(() => pageShows('Thư mẫu 302'), 'Phải hiện thư B');
    await clickButton(SHOW_SOURCE);
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Thư gốc của B phải hiện');
    await settle();
    const cache = view.queryClient.getQueryCache();
    const watcher = cache.find({ queryKey: SOURCE_B, exact: true })!;
    expect(watcher.observers.length).toBe(1);
    const observer = watcher.observers[0]!;
    const { options } = observer;
    expect(options.enabled).toBe(true);
    const mark = api.requests.length;
    return {
      ...view,
      command,
      nextDetail,
      observer,
      holdDetail: () => {
        isDetailHeld = true;
      },
      /** Effect của lần dựng trước áp lại tùy chọn cũ. */
      replay: () => observer.setOptions(options),
      hasDetail: () => view.queryClient.getQueryData(DETAIL_B) !== undefined,
      hasSource: () =>
        view.queryClient.getQueryData(SOURCE_B) !== undefined ||
        observer.getCurrentResult().data !== undefined,
      paths: () =>
        api.requests
          .slice(mark)
          .filter(({ path }) => path.startsWith('/emails/302'))
          .map(({ method, path }) => `${method} ${path}`),
    };
  }

  it('lệnh ở A trả 404, tùy chọn cũ của khung B được áp lại: chờ chi tiết B mới rồi mới đọc thư gốc, đúng một lần', async () => {
    const page = await openSourceOfB();
    page.holdDetail();
    let atReplay: unknown;
    beforeFirstRefresh(page.queryClient, () => {
      atReplay = [page.hasDetail(), page.hasSource()];
      page.replay();
    });
    await act(async () => {
      page.command.reject(apiError(404, 'NOT_FOUND'));
      await Promise.resolve();
    });
    await settle();
    expect(atReplay).toEqual([false, false]);
    expect(page.paths()).toEqual(['GET /emails/302']);
    expectSafe(!pageShows(SOURCE_CANARY) && !page.hasSource(), 'Thư gốc cũ phải mất');

    page.nextDetail.resolve();
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Khung phải tự đọc lại');
    await settle();
    expect(page.paths()).toEqual(['GET /emails/302', 'GET /emails/302/source']);
  });

  it('chi tiết B mới về ngay, không chờ nhịp nào: khung không kẹt ở trạng thái tải', async () => {
    const page = await openSourceOfB();
    beforeFirstRefresh(page.queryClient, page.replay);
    await act(async () => {
      page.command.reject(apiError(404, 'NOT_FOUND'));
      for (let tick = 0; tick < 200; tick += 1) await Promise.resolve();
      expect(page.hasDetail()).toBe(true);
    });
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Khung phải tự đọc lại');
    await settle();
    expect(page.paths()).toEqual(['GET /emails/302', 'GET /emails/302/source']);
  });

  it('chi tiết bị dọn đúng lúc GET thư gốc trả về: không ghi, có chi tiết mới thì khung tự đọc lại', async () => {
    const page = await openSourceOfB();
    page.holdDetail();
    const cache = page.queryClient.getQueryCache();
    await clickButton('Ẩn thư gốc');
    await settle();
    // React gỡ khung ngay sau khi chi tiết mất và hủy GET, che mất chốt lúc trả về. Nơi xem này giữ GET sống.
    const keeper = new QueryObserver(page.queryClient, { queryKey: SOURCE_B, enabled: false });
    const release = keeper.subscribe(() => undefined);
    const source = cache.find({ queryKey: SOURCE_B, exact: true })!;
    expect([source.state.data === undefined, source.observers.length]).toEqual([true, 1]);
    const request = vi.spyOn(http, 'request');
    const send = request.getMockImplementation()!;
    let watchersAtReturn = -1;
    request.mockImplementationOnce((...args) => {
      const response = send(...args);
      void response.then(() => {
        evictQuery(page.queryClient, cache.find({ queryKey: DETAIL_B, exact: true })!);
        watchersAtReturn = source.observers.length;
      });
      return response;
    });
    await clickButton(SHOW_SOURCE);
    await settle();
    expect(page.paths()).toEqual(['GET /emails/302/source', 'GET /emails/302']);
    expect(watchersAtReturn).toBe(2);
    expect([source.state.dataUpdateCount, source.state.status]).toEqual([0, 'pending']);
    expect(cache.find({ queryKey: SOURCE_B, exact: true }) === source).toBe(true);
    expectSafe(!page.hasDetail() && !pageShows(SOURCE_CANARY), 'Chưa có chi tiết thì không hiện');

    page.nextDetail.resolve();
    await waitForSafe(() => pageShows(SOURCE_CANARY), 'Khung phải tự đọc lại');
    await settle();
    expect(page.paths()).toEqual([
      'GET /emails/302/source',
      'GET /emails/302',
      'GET /emails/302/source',
    ]);
    release();
  });

  it.each([
    {
      label: 'thư vừa bị đánh dấu mất',
      mark: (scope: number) => markMailHidden(ME_ID, scope, 302, apiError(404, 'NOT_FOUND')),
    },
    { label: 'phạm vi thư vừa đổi', mark: () => markMailsReloaded(ME_ID) },
  ])('$label, chi tiết chưa kịp dọn: 0 GET thư gốc', async ({ mark }) => {
    const page = await openSourceOfB();
    act(() => {
      mark(page.session.getScopeGeneration());
      expect(page.hasDetail()).toBe(true);
      void page.queryClient.refetchQueries({ queryKey: SOURCE_B });
    });
    await settle();
    expect(page.paths()).toEqual([]);
  });

  it('chi tiết đang làm mới nền mà còn dữ liệu thì thư gốc vẫn đọc được bản mới', async () => {
    const NEW_TEXT = 'Nội dung thư gốc bản hai';
    const newSource = (): EmailSourceDto => ({
      blocks: [
        { kind: 'text', lines: [NEW_TEXT] },
        { kind: 'hidden_table', row_count: 3 },
      ],
      truncated: true,
    });
    const page = await openSourceOfB(newSource());
    page.holdDetail();
    act(() => {
      void page.queryClient.refetchQueries({ queryKey: DETAIL_B });
      void page.queryClient.refetchQueries({ queryKey: SOURCE_B });
    });
    await settle();
    expect(page.paths()).toEqual(['GET /emails/302', 'GET /emails/302/source']);
    expectSafeEqual(
      page.queryClient.getQueryData(SOURCE_B),
      newSource(),
      'Cache phải giữ đúng bản thư gốc mới',
    );
    expectSafeEqual(
      page.observer.getCurrentResult().data,
      newSource(),
      'Nơi đang xem phải nhận đúng bản thư gốc mới',
    );
    expectSafe(
      pageShows(NEW_TEXT) && !pageShows(SOURCE_CANARY),
      'Màn phải hiện bản mới, không còn bản cũ',
    );
  });
});

describe('EM-01: GET chi tiết bị từ chối thì dữ liệu EM-03 trong cache cũng bị bỏ', () => {
  setupMailboxTests();

  it.each([
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ])('GET nền nhận %i: mất cả danh sách lẫn tổng hợp, 0 GET của EM-03', async (status, code) => {
    let isDenied = false;
    const api = mockMailboxApi({
      handler: ({ path }) => {
        if (path === '/emails/301' && isDenied) throw apiError(status, code);
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderMailbox(PATH);
    await waitForDetail();
    const keysOf = (userId: number) => [
      emailReviewKeys.list(userId, 1),
      emailReviewKeys.summary(userId, 1),
    ];
    const isCached = () =>
      [...keysOf(ME_ID), ...keysOf(ME_ID + 1)].map(
        (queryKey) => queryClient.getQueryCache().find({ queryKey, exact: true }) !== undefined,
      );
    for (const queryKey of [...keysOf(ME_ID), ...keysOf(ME_ID + 1)]) {
      queryClient.setQueryData(queryKey, { total: 0, items: [] });
    }
    expect(isCached()).toEqual([true, true, true, true]);
    isDenied = true;
    refetchInBackground(queryClient, DETAIL_KEY);
    await waitForSafe(() => buttons('Thử lại').length === 1, 'Màn phải báo bị từ chối');
    await settle();
    expect(isCached()).toEqual([false, false, true, true]);
    expect(api.requests.filter(({ path }) => path.startsWith('/emails/reviews'))).toEqual([]);
  });

  const REVIEWS_KEY = emailReviewKeys.list(ME_ID, 1);
  const SUMMARY_KEY = emailReviewKeys.summary(ME_ID, 1);
  const OTHER_DETAIL = mailboxKeys.detail(ME_ID, 302);
  const copy = (name: string) => ({ copy: name });
  const labelOf = createLabeler(
    Object.fromEntries(
      [
        'EM-03#1',
        'EM-03#2',
        'tổng hợp#1',
        'tổng hợp#2',
        'thư khác#1',
        'danh sách',
        'thư gốc khác',
        'tìm máy',
      ].map((name) => [name, copy(name)]),
    ),
  );

  /** Trang đang mở, GET chi tiết lần hai đang chờ. `deny` cho GET đó bị từ chối rồi chạy `inGap`. */
  async function openWaiting(status: number, code: string) {
    const denial = createDeferred<never>();
    let isHeld = false;
    const api = mockMailboxApi({
      handler: ({ path }) => (path === '/emails/301' && isHeld ? denial.promise : NOT_HANDLED),
    });
    const view = renderMailbox(PATH);
    await waitForDetail();
    isHeld = true;
    refetchInBackground(view.queryClient, DETAIL_KEY);
    const query = view.queryClient.getQueryCache().find({ queryKey: DETAIL_KEY, exact: true })!;
    const mark = api.requests.length;
    /** Mỗi lượt đọc chi tiết của trang bắt đầu, kể cả lượt bị chặn trước khi ra mạng. */
    let detailStarts = 0;
    const stop = view.queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'fetch' &&
        event.query.queryHash === query.queryHash
      ) {
        detailStarts += 1;
      }
    });
    onTestFinished(stop);
    return {
      ...view,
      sent: () => api.requests.slice(mark).map(({ method, path }) => `${method} ${path}`),
      detailStarts: () => detailStarts,
      deny: async (inGap: () => void) => {
        await act(async () => {
          denial.reject(apiError(status, code));
          // Chen vào ngay nhịp khóa vừa bị chặn, React chưa dựng lại lần nào.
          const isTold = () => readDenial(view.queryClient, query.queryHash)?.status === status;
          for (let tick = 0; tick < 50 && !isTold(); tick += 1) {
            await Promise.resolve();
          }
          expect(isTold()).toBe(true);
          inGap();
        });
        await settle();
      },
    };
  }

  const STATUSES = [
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ] as const;

  it.each(STATUSES)(
    'nhận %i rồi trang bị gỡ ngay, React chưa kịp dựng lại: mọi bản đã dọn, 0 GET',
    async (status, code) => {
      const page = await openWaiting(status, code);
      const keys = {
        'EM-03': REVIEWS_KEY,
        'tổng hợp': SUMMARY_KEY,
        'danh sách': mailboxKeys.list(ME_ID, { page: 9 }),
        'thư gốc khác': mailboxKeys.source(ME_ID, 302),
        'tìm máy': equipmentKeys.listEquipment(ME_ID, { page: 9 }),
      };
      const seeds = {
        'EM-03': 'EM-03#1',
        'tổng hợp': 'tổng hợp#1',
        'danh sách': 'danh sách',
        'thư gốc khác': 'thư gốc khác',
        'tìm máy': 'tìm máy',
      };
      for (const [name, queryKey] of Object.entries(keys)) {
        page.queryClient.setQueryData(queryKey, copy(seeds[name as keyof typeof seeds]));
      }
      const read = () => readCache(page.queryClient, keys, labelOf);
      expect(read()).toEqual(seeds);
      const GONE = {
        'EM-03': 'mất khóa',
        'tổng hợp': 'mất khóa',
        'danh sách': 'mất khóa',
        'thư gốc khác': 'mất khóa',
        'tìm máy': 'mất khóa',
      };
      let atDenial: unknown;
      await page.deny(() => {
        atDenial = read();
        page.unmount();
      });
      expect(atDenial).toEqual(GONE);
      expect(read()).toEqual(GONE);
      expect(page.sent()).toEqual([]);
    },
  );

  it.each(
    STATUSES.flatMap(([status, code]) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((ticks) => ({ status, code, ticks })),
    ),
  )(
    'nhận $status rồi trang bị gỡ sau $ticks vi tác vụ, kể cả trước khi mã nhận được: mọi bản đã dọn; mở lại khi GET mới còn chờ thì không hiện bản cũ',
    async ({ status, code, ticks }) => {
      const api = mockMailboxApi({
        handler: ({ path }) =>
          path === '/emails/301' && held !== undefined ? held.promise : NOT_HANDLED,
      });
      let held: ReturnType<typeof createDeferred<never>> | undefined;
      const { queryClient, router, unmount } = renderMailbox(PATH);
      await waitForDetail();
      await clickButton(SHOW_SOURCE);
      await waitForSafe(() => pageShows(SOURCE_CANARY), 'Thư gốc phải hiện');
      const keys = {
        'chi tiết': DETAIL_KEY,
        'thư gốc': SOURCE_KEY,
        'tìm máy': equipmentKeys.listEquipment(ME_ID, { page: 9 }),
        'EM-03': REVIEWS_KEY,
        'tổng hợp': SUMMARY_KEY,
      };
      queryClient.setQueryData(keys['tìm máy'], copy('tìm máy'));
      queryClient.setQueryData(REVIEWS_KEY, copy('EM-03#1'));
      queryClient.setQueryData(SUMMARY_KEY, copy('tổng hợp#1'));
      const cached = () =>
        Object.entries(keys)
          .filter(([, queryKey]) => queryClient.getQueryData(queryKey) !== undefined)
          .map(([name]) => name);
      expect(cached()).toEqual(Object.keys(keys));
      held = createDeferred<never>();
      refetchInBackground(queryClient, DETAIL_KEY);
      const mark = api.requests.length;

      held.reject(apiError(status, code));
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      act(() => router().navigate('/'));
      await settle();
      expect(cached()).toEqual([]);
      const sentOf = (path: string) =>
        api.requests.slice(mark).filter((request) => request.path === path).length;
      expect([sentOf('/emails/301'), sentOf('/emails/301/source')]).toEqual([0, 0]);

      held = createDeferred<never>();
      act(() => router().navigate(PATH));
      await settle();
      expect(sentOf('/emails/301')).toBe(1);
      expectSafe(
        !pageShows('Thư mẫu 301') && !pageShows(SOURCE_CANARY),
        'Chờ GET mới thì không được hiện bản cũ',
      );
      unmount();
    },
  );

  it.each(STATUSES)(
    'nhận %i khi EM-03 và thư khác đang có người xem, GET cũ của EM-03 ghi muộn: không nơi nào còn bản cũ, mỗi khóa đọc lại một lần, chi tiết của trang không tự đọc',
    async (status, code) => {
      const page = await openWaiting(status, code);
      const cache = page.queryClient.getQueryCache();
      const keys = { 'EM-03': REVIEWS_KEY, 'tổng hợp': SUMMARY_KEY, 'thư khác': OTHER_DETAIL };
      const gets: string[] = [];
      const observers = Object.entries(keys).map(([name, queryKey]) => {
        page.queryClient.setQueryData(queryKey, copy(`${name}#1`));
        const observer = new QueryObserver<unknown>(page.queryClient, {
          queryKey,
          // GET mới còn chờ, nên bản nào còn thấy được là bản cũ.
          queryFn: () => {
            gets.push(name);
            return new Promise(() => undefined);
          },
          staleTime: Infinity,
        });
        onTestFinished(observer.subscribe(() => undefined));
        return observer;
      });
      const late = [REVIEWS_KEY, SUMMARY_KEY].map((queryKey, index) => {
        const query = cache.find({ queryKey, exact: true })!;
        const name = ['EM-03#2', 'tổng hợp#2'][index]!;
        const held = holdWrite(query);
        query
          .fetch({ ...query.options, queryFn: () => copy(name) }, { cancelRefetch: true })
          .catch(() => undefined);
        return { query, held, name };
      });
      await settle();
      expect(late.map(({ held }) => held.isHeld())).toEqual([true, true]);
      expect(gets).toEqual([]);

      const read = () => ({
        cache: readCache(page.queryClient, keys, labelOf),
        observers: observers.map((observer) => labelOf(observer.getCurrentResult().data)),
      });
      const EMPTY = {
        cache: { 'EM-03': 'trống', 'tổng hợp': 'trống', 'thư khác': 'trống' },
        observers: ['trống', 'trống', 'trống'],
      };
      const seen: unknown[] = [];
      await page.deny(() => {
        seen.push(read());
        for (const { held } of late) held.write();
        seen.push(read());
      });
      expect(seen).toEqual([EMPTY, EMPTY]);
      expect(read()).toEqual(EMPTY);
      // Đối chứng: GET muộn đã ghi, nhưng vào bản đã gỡ.
      expect(late.map(({ query, name }) => labelOf(query.state.data) === name)).toEqual([
        true,
        true,
      ]);
      expect(gets.toSorted()).toEqual(['EM-03', 'thư khác', 'tổng hợp'].toSorted());
      expect([page.sent(), page.detailStarts()]).toEqual([[], 0]);
    },
  );
});
