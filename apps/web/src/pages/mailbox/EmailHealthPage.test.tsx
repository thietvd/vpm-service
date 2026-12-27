import { act, fireEvent, screen } from '@testing-library/react';
import type { EmailHealthDto, Permission } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { apiError } from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  advance,
  HEALTH_PATH,
  isHealthShown,
  isLoadingShown,
  makeHealth,
  mockHealthApi,
  REFRESH_MS,
  renderHealth,
  setTabVisible,
  setupHealthTests,
  textOf,
} from '../../../test/helpers/email-health';
import i18n from '../../i18n';
import { formatDuration, formatRate } from './health-format';

const MANAGE_ONLY: Permission[] = ['email_template.manage'];
const SERVER_FAILED = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
const FORBIDDEN = 'Bạn không có quyền thực hiện thao tác này.';
const WARNINGS = ['waiting', 'failed', 'delay', 'received'] as const;

const template = (
  overrides: Partial<EmailHealthDto['templates'][number]> = {},
): EmailHealthDto['templates'][number] => ({
  id: 7,
  name: 'Mẫu Một',
  mode: 'CHAY_THU',
  processed_24h: 39,
  queued_24h: 2,
  queue_rate: 2 / 39,
  over_rate: true,
  ...overrides,
});

const cells = (id: number) =>
  Array.from(
    screen.queryByTestId(`email-health-template-${id}`)?.querySelectorAll('td') ?? [],
    (cell) => cell.textContent,
  );
/** Các ô đang có lời cảnh báo. */
const warned = () => WARNINGS.filter((name) => textOf(`email-health-${name}-warning`) !== null);
const button = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name });
/** Từ đầu ca đã gọi đúng `count` lần `GET /emails/health`, không kèm tham số và không gọi gì khác. */
const expectReads = (requests: readonly string[], count: number) => {
  expectSafe(
    requests.every((request) => request === `GET ${HEALTH_PATH}`),
    'Màn chỉ được gọi GET /emails/health, không kèm tham số',
  );
  expect(requests.length, 'Số lần GET /emails/health').toBe(count);
};
const alertText = () => screen.queryByRole('alert')?.textContent ?? null;
/** Màn chỉ còn câu lỗi và nút thử lại: không đang tải, không còn số nào. */
const expectOnlyError = (message: string) => {
  expect(alertText()).toBe(`${message}Thử lại`);
  expect(button('Thử lại')?.disabled).toBe(false);
  expect(isLoadingShown()).toBe(false);
  expect(isHealthShown()).toBe(false);
};
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));

describe('EmailHealthPage (EM-05)', () => {
  setupHealthTests();

  it('hiện đủ bốn ô, khối kết nối và bảng theo mẫu', async () => {
    const { requests } = mockHealthApi(
      makeHealth({
        templates: [
          template(),
          template({
            id: 8,
            name: 'Mẫu Hai',
            mode: 'OFF',
            processed_24h: 0,
            queued_24h: 0,
            queue_rate: null,
            over_rate: false,
          }),
          template({ id: 9, name: 'Mẫu Ba', queued_24h: 0, queue_rate: 0, over_rate: false }),
        ],
      }),
    );
    renderHealth();
    expect(isLoadingShown()).toBe(true);
    expect(isHealthShown()).toBe(false);
    await advance();

    expect(isLoadingShown()).toBe(false);
    expectReads(requests, 1);
    expect(WARNINGS.map((name) => textOf(`email-health-${name}`))).toEqual([
      'Thư chờ xử lý4Chờ lâu nhất từ: 20/12/2026 09:15Đã sửa tay: 3',
      'Thư lỗi0Mới nhận, chưa phân tích: 6Chờ xử lý tay vì lỗi hệ thống: 0',
      'Độ trễ xử lý (99% thư)12,3 giâyTrung vị: 850 msLâu nhất: 2 phút 5 giâySố thư đã đo: 35',
      'Thư nhận trong 24 giờ52Bỏ qua: 17Thư gần nhất lúc: 20/12/2026 11:58',
    ]);
    expect(warned()).toEqual([]);
    expect(textOf('email-health-connection')).toBe('Kết nối hộp thưChưa nối hộp thư');
    expect(textOf('email-health-updated')).toBe('Cập nhật lúc 20/12/2026 12:00');
    expect(cells(7)).toEqual(['Mẫu Một', 'Chạy thử', '39', '2', '5,1% Vượt 5%']);
    expect(cells(8)).toEqual(['Mẫu Hai', 'Tắt', '0', '0', '—']);
    expect(cells(9)).toEqual(['Mẫu Ba', 'Chạy thử', '39', '0', '0,0%']);
    expect(alertText()).toBeNull();
  });

  it('T08-01: CSDL trống thì hiện số 0 và câu chưa có dữ liệu, không cảnh báo', async () => {
    mockHealthApi(
      makeHealth(
        {
          last_received_at: null,
          queue: { waiting: 0, oldest_received_at: null, edited: 0 },
          pending: { new_count: 0 },
          last_24h: { received: 0, skipped: 0 },
        },
        { sample: 0, p50: null, p99: null, max: null },
      ),
    );
    renderHealth();
    await advance();
    expect(WARNINGS.map((name) => textOf(`email-health-${name}`))).toEqual([
      'Thư chờ xử lý0Không có thư nào đang chờĐã sửa tay: 0',
      'Thư lỗi0Mới nhận, chưa phân tích: 0Chờ xử lý tay vì lỗi hệ thống: 0',
      'Độ trễ xử lý (99% thư)Chưa có dữ liệu',
      'Thư nhận trong 24 giờ0Bỏ qua: 0Chưa nhận thư nào',
    ]);
    expect(warned()).toEqual([]);
    expect(document.body.textContent).toContain('Chưa có mẫu email nào.');
  });

  it.each([
    ['waiting', 'Quá nhiều thư chờ', makeHealth({ queue: { over_limit: true } })],
    ['failed', 'Cần kiểm tra', makeHealth({ pending: { error_count: 1 } })],
    ['failed', 'Cần kiểm tra', makeHealth({ pending: { system_error_count: 1 } })],
  ] as const)('ô %s cảnh báo bằng chữ "%s"', async (name, text, health) => {
    mockHealthApi(health);
    renderHealth();
    await advance();
    expect(warned()).toEqual([name]);
    expect(textOf(`email-health-${name}-warning`)).toBe(text);
  });

  it.each([
    [{ p99: 60_000 }, []],
    [{ p99: 60_001 }, ['delay']],
    [{ max: 300_000 }, []],
    [{ max: 300_001 }, ['delay']],
  ])('T08-13: độ trễ %j thì cảnh báo ở %j', async (delay, expected) => {
    mockHealthApi(makeHealth({}, delay));
    renderHealth();
    await advance();
    expect(warned()).toEqual(expected);
  });

  describe('T08-06: tải lại', () => {
    it('lần đầu lỗi thì chỉ có khung lỗi, thử lại thì hiện số', async () => {
      const { state, requests } = mockHealthApi(apiError(500, 'INTERNAL_ERROR'));
      renderHealth();
      await advance();
      expectOnlyError(SERVER_FAILED);
      state.answer = makeHealth();
      fireEvent.click(button('Thử lại')!);
      await advance();
      expect(textOf('email-health-waiting-value')).toBe('4');
      expectReads(requests, 2);
    });

    it.each([
      ['500', SERVER_FAILED, apiError(500, 'INTERNAL_ERROR')],
      [
        '429',
        'Bạn thao tác quá nhanh. Vui lòng chờ một lát rồi thử lại.',
        apiError(429, 'RATE_LIMITED'),
      ],
      [
        'mất mạng',
        'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
        new TypeError('Failed to fetch'),
      ],
    ])(
      'tự tải lại gặp lỗi %s thì giữ số cũ kèm dải báo, lần sau được thì hết báo',
      async (_, message, error) => {
        const { state, requests } = mockHealthApi(makeHealth());
        renderHealth();
        await advance();
        state.answer = error;
        await advance(REFRESH_MS);
        expectReads(requests, 2);
        expect(textOf('email-health-waiting-value')).toBe('4');
        expect(textOf('email-health-updated')).toBe('Cập nhật lúc 20/12/2026 12:00');
        expect(alertText()).toBe(`${message}Thử lại`);

        state.answer = makeHealth({
          generated_at: '2026-12-20T12:02:00+07:00',
          queue: { waiting: 9 },
        });
        await advance(REFRESH_MS);
        expectReads(requests, 3);
        expect(textOf('email-health-waiting-value')).toBe('9');
        expect(textOf('email-health-updated')).toBe('Cập nhật lúc 20/12/2026 12:02');
        expect(alertText()).toBeNull();
      },
    );

    it('đang tự tải lại thì số cũ vẫn hiện, nút không khóa', async () => {
      const { state } = mockHealthApi(makeHealth());
      renderHealth();
      await advance();
      const held = createDeferred<EmailHealthDto>();
      state.answer = () => held.promise;
      await advance(REFRESH_MS);
      expect(textOf('email-health-waiting-value')).toBe('4');
      expect(button('Tải lại')?.disabled).toBe(false);

      await act(async () => {
        held.resolve(makeHealth({ queue: { waiting: 5 } }));
        await held.promise;
      });
      await advance();
      expect(textOf('email-health-waiting-value')).toBe('5');
    });

    it('bấm Tải lại thì gọi đúng một lần, khóa nút tới khi xong', async () => {
      const { state, requests } = mockHealthApi(makeHealth());
      renderHealth();
      await advance();
      const held = createDeferred<EmailHealthDto>();
      state.answer = () => held.promise;
      fireEvent.click(button('Tải lại')!);
      await advance();
      expectReads(requests, 2);
      expect(button('Tải lại')?.disabled).toBe(true);
      expect(textOf('email-health-waiting-value')).toBe('4');

      await act(async () => {
        held.resolve(makeHealth({ queue: { waiting: 5 } }));
        await held.promise;
      });
      await advance();
      expect(button('Tải lại')?.disabled).toBe(false);
      expect(textOf('email-health-waiting-value')).toBe('5');
      expectReads(requests, 2);
    });

    it.each(['Thử lại', 'Tải lại'])(
      'bấm %s khi lượt tự tải đang chờ thì chờ chung lượt đó, không gọi thêm',
      async (name) => {
        const { state, requests, signals } = mockHealthApi(makeHealth());
        renderHealth();
        await advance();
        state.answer = apiError(500, 'INTERNAL_ERROR');
        await advance(REFRESH_MS);
        const held = createDeferred<EmailHealthDto>();
        state.answer = () => held.promise;
        await advance(REFRESH_MS);
        expectReads(requests, 3);

        fireEvent.click(button(name)!);
        await advance();
        expectReads(requests, 3);
        expect(signals[2]?.aborted).toBe(false);
        expect(textOf('email-health-waiting-value')).toBe('4');

        await act(async () => {
          held.resolve(makeHealth({ queue: { waiting: 5 } }));
          await held.promise;
        });
        await advance();
        expect(textOf('email-health-waiting-value')).toBe('5');
        expect(alertText()).toBeNull();
        expect(button('Tải lại')?.disabled).toBe(false);
        expectReads(requests, 3);
      },
    );

    it('rời màn khi lượt tự tải đang chờ thì hủy lượt đó và không gọi thêm', async () => {
      const { state, requests, signals } = mockHealthApi(makeHealth());
      renderHealth();
      await advance();
      state.answer = () => createDeferred<EmailHealthDto>().promise;
      await advance(REFRESH_MS);
      expectReads(requests, 2);
      expect(signals[1]?.aborted).toBe(false);

      click('leave');
      await advance();
      expect(isHealthShown()).toBe(false);
      expect(signals[1]?.aborted).toBe(true);
      await advance(2 * REFRESH_MS);
      expectReads(requests, 2);
    });
  });

  it('T08-06, T08-14: 403 khi tự tải lại thì xóa số cũ, ngừng gọi tới khi bấm thử lại', async () => {
    const { state, requests } = mockHealthApi(makeHealth());
    const { queryClient } = renderHealth();
    await advance();
    state.answer = apiError(403, 'FORBIDDEN');
    await advance(REFRESH_MS);
    expectOnlyError(FORBIDDEN);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .every((query) => query.state.data === undefined),
    ).toBe(true);
    // Truy vấn chưa tắt thì gọi lại ngay. Đếm sau vài nhịp, trước khi chờ hết hai chu kỳ.
    await advance(5);
    expectReads(requests, 2);

    await advance(2 * REFRESH_MS);
    expectReads(requests, 2);

    state.answer = makeHealth({ queue: { waiting: 8 } });
    fireEvent.click(button('Thử lại')!);
    await advance();
    expect(textOf('email-health-waiting-value')).toBe('8');
    expectReads(requests, 3);
    await advance(REFRESH_MS);
    expectReads(requests, 4);
  });

  it('403 khi bấm Tải lại thì sau khi thử lại được, nút dùng lại được', async () => {
    const { state } = mockHealthApi(makeHealth());
    renderHealth();
    await advance();
    state.answer = apiError(403, 'FORBIDDEN');
    fireEvent.click(button('Tải lại')!);
    await advance();
    expectOnlyError(FORBIDDEN);
    state.answer = makeHealth();
    fireEvent.click(button('Thử lại')!);
    await advance();
    expect(button('Tải lại')?.disabled).toBe(false);
  });

  it('T08-14: rời màn sau 403 rồi mở lại thì đọc lại đúng một lần, không có số cũ, lại 403 thì ngừng', async () => {
    const { state, requests } = mockHealthApi(makeHealth());
    renderHealth();
    await advance();
    state.answer = apiError(403, 'FORBIDDEN');
    await advance(REFRESH_MS);
    click('leave');
    await advance(2 * REFRESH_MS);
    expectReads(requests, 2);

    click('return');
    expect(isLoadingShown()).toBe(true);
    expect(isHealthShown()).toBe(false);
    await advance(5);
    expectOnlyError(FORBIDDEN);
    expectReads(requests, 3);
    await advance(2 * REFRESH_MS);
    expectOnlyError(FORBIDDEN);
    expectReads(requests, 3);
  });

  it('T08-07: có email.handle thì đúng hai ô đầu là liên kết', async () => {
    mockHealthApi(makeHealth());
    renderHealth();
    await advance();
    const links = screen.queryAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/hang-doi-thu',
      '/hop-thu?state=LOI',
    ]);
    expect(links.map((link) => link.getAttribute('data-testid'))).toEqual([
      'email-health-waiting',
      'email-health-failed',
    ]);
  });

  it('T08-07: bấm ô thư lỗi thì mở hộp thư đã lọc thư lỗi', async () => {
    mockHealthApi(makeHealth());
    renderHealth();
    await advance();
    click('email-health-failed');
    await advance();
    expect(textOf('location')).toBe('/hop-thu?state=LOI');
  });

  it('T08-07: không có email.handle thì các ô chỉ là chữ', async () => {
    mockHealthApi(makeHealth());
    renderHealth(MANAGE_ONLY);
    await advance();
    expect(textOf('email-health-waiting-value')).toBe('4');
    expect(document.querySelectorAll('a')).toHaveLength(0);
  });

  it('T08-08: tab ẩn thì không gọi thêm, hiện lại thì gọi tiếp ở chu kỳ sau', async () => {
    const { requests } = mockHealthApi(makeHealth());
    renderHealth();
    await advance();
    await advance(REFRESH_MS - 10);
    expectReads(requests, 1);
    await advance(10);
    expectReads(requests, 2);

    setTabVisible(false);
    await advance(3 * REFRESH_MS);
    expectReads(requests, 2);

    setTabVisible(true);
    await advance(REFRESH_MS);
    expectReads(requests, 3);
  });

  it('thiếu email_template.manage thì không gọi API', async () => {
    const { requests } = mockHealthApi(makeHealth());
    renderHealth(['email.handle']);
    await advance(REFRESH_MS);
    expectReads(requests, 0);
  });

  it.each([
    [0, '0 ms', '0 ms'],
    [999, '999 ms', '999 ms'],
    [1000, '1 giây', '1 s'],
    [12_340, '12,3 giây', '12.3 s'],
    [59_999, '59,9 giây', '59.9 s'],
    [60_000, '1 phút 0 giây', '1 min 0 s'],
    [125_999, '2 phút 5 giây', '2 min 5 s'],
  ])('thời lượng %i ms đọc là "%s" và "%s"', (ms, vi, en) => {
    expect(formatDuration(i18n.getFixedT('vi'), 'vi', ms)).toBe(vi);
    expect(formatDuration(i18n.getFixedT('en'), 'en', ms)).toBe(en);
  });

  it('tỷ lệ luôn có một chữ số thập phân', () => {
    expect([0, 0.05, 1 / 3, 1].map((rate) => formatRate('vi', rate))).toEqual([
      '0,0%',
      '5,0%',
      '33,3%',
      '100,0%',
    ]);
    expect(formatRate('en', 1 / 3)).toBe('33.3%');
  });
});
