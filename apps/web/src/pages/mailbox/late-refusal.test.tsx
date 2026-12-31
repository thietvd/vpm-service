import { act, cleanup, screen } from '@testing-library/react';
import type { EmailQueueAlertDto } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  makeReviewItem,
  makeSummary,
  renderEmailReviews,
  reviewSession,
} from '../../../test/helpers/email-reviews';
import {
  apiError,
  makeEquipment,
  mockEquipmentApi,
  NOT_HANDLED,
  pageShows,
  type Captured,
} from '../../../test/helpers/equipment';
import { makeEmail, makeQueued, ME_ID } from '../../../test/helpers/mailbox';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import i18n from '../../i18n';
import { clearMailMarks } from '../../queries/mail-marks';

const REFRESH_MS = 60_000;
/** Chữ chỉ có ở lần trả lời thứ `version` của một đường dẫn, để biết màn đang hiện bản nào. */
const textOf = (version: number) => `Lần đọc thứ ${version}`;

/** Từng đường dẫn các màn dưới đây đọc, và nội dung của mỗi lần trả lời. */
const BODIES: Record<string, (version: number) => unknown> = {
  '/emails': (version) => ({
    items: [makeEmail({ id: 302, subject: textOf(version) })],
    total: 1,
  }),
  '/emails/301': (version) => makeEmail({ id: 301, subject: textOf(version) }),
  '/emails/302': (version) => makeEmail({ id: 302, subject: textOf(version) }),
  '/emails/queue 50': (version) => ({
    items: [makeQueued({ id: 302, subject: textOf(version) })],
    total: version * 10 + 1,
  }),
  '/emails/queue 1': (version) => ({ items: [], total: version * 10 + 2 }),
  '/emails/queue/alert': (version) =>
    ({
      waiting: version * 10 + 3,
      over_count: true,
      longest_wait_ms: (version * 10 + 5) * 60_000,
      over_wait: true,
      max_waiting: version + 3,
      wait_minutes: version * 10 + 5,
    }) satisfies EmailQueueAlertDto,
  '/emails/reviews': (version) => ({
    items: [makeReviewItem({ id: 302, subject: textOf(version) })],
    total: 1,
  }),
  '/emails/reviews/summary': (version) =>
    makeSummary([], {
      reviewed: version * 10 + 1,
      unreviewed: version * 10 + 2,
      stale: version * 10 + 3,
      total: version * 30 + 6,
      unmatched: version * 10 + 7,
      unknown_line: version * 10 + 8,
      fields: makeSummary([]).fields.map((field, index) => ({
        ...field,
        correct: version * 100 + index,
        wrong: index + 1,
        rate: (version * 100 + index) / (version * 100 + 2 * index + 1),
      })),
      meets_target: version === 3,
    }),
  '/equipment': (version) => ({
    items: [makeEquipment({ id: 302, serial_no: textOf(version) })],
    total: 1,
  }),
};

const nameOf = ({ path, query }: Captured) =>
  path === '/emails/queue' ? `${path} ${String(query['page_size'])}` : path;

/** Màn mở ngay sau khi rời màn sắp bị từ chối. `remembers`: quay lại thì hiện bản đã đọc trong khi chờ. */
const NEXT_SCREENS = {
  'chi tiết thư': { path: '/hop-thu/302', gets: ['/emails/302'], remembers: true },
  'danh sách thư': { path: '/hop-thu', gets: ['/emails'], remembers: true },
  'EM-03': {
    path: '/kiem-tra-doc-thu',
    gets: ['/emails/reviews', '/emails/reviews/summary'],
    remembers: false,
  },
  'tìm máy': { path: '/thiet-bi', gets: ['/equipment'], remembers: true },
  'hàng đợi': {
    path: '/hang-doi-thu',
    gets: ['/emails/queue 50', '/emails/queue 1', '/emails/queue/alert'],
    remembers: true,
  },
};
type NextScreen = keyof typeof NEXT_SCREENS;

const SOURCES = {
  'EM-02': {
    path: '/hang-doi-thu',
    gets: ['/emails/queue 50', '/emails/queue 1', '/emails/queue/alert'],
    refused: '/emails/queue 50',
    isRefusedKey: (key: readonly unknown[]) =>
      key[1] === 'queue' && (key[3] as { page_size?: number }).page_size === 50,
  },
  'EM-01': {
    path: '/hop-thu/301',
    gets: ['/emails/301'],
    refused: '/emails/301',
    isRefusedKey: (key: readonly unknown[]) => key[1] === 'detail' && key[3] === 301,
  },
};

describe('màn cũ bị từ chối khi màn kế tiếp đã gửi GET: màn kế tiếp đọc lại, không kẹt tải', () => {
  let media: MockMediaController;

  const advance = (ms = 0) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await vi.advanceTimersByTimeAsync(1);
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
    clearMailMarks();
    vi.useRealTimers();
    await i18n.changeLanguage('vi');
  });

  /** Mỗi lần đọc của một đường dẫn có nội dung riêng. Đường dẫn trong `held` thì chờ ca kiểm trả lời. */
  function serve() {
    const sent: Record<string, number> = {};
    const held = new Set<string>();
    const waiting = new Map<string, () => void>();
    const refusals = new Map<string, Promise<never>>();
    mockEquipmentApi({
      handler: (request) => {
        const name = nameOf(request);
        const bodyOf = BODIES[name];
        if (request.method !== 'GET' || bodyOf === undefined) return NOT_HANDLED;
        const version = (sent[name] ?? 0) + 1;
        sent[name] = version;
        const refusal = refusals.get(name);
        if (refusal !== undefined) {
          refusals.delete(name);
          return refusal;
        }
        if (!held.has(name)) return bodyOf(version);
        const reply = createDeferred<unknown>();
        waiting.set(`${name} #${version}`, () => reply.resolve(bodyOf(version)));
        return reply.promise;
      },
    });
    return {
      held,
      /** Lần đọc kế tiếp của đường dẫn này nhận `refusal`. */
      refuse: (name: string, refusal: Promise<never>) => refusals.set(name, refusal),
      sentOf: (names: readonly string[]) => names.map((name) => sent[name] ?? 0),
      answer: async (names: readonly string[], version: number) => {
        for (const name of names) waiting.get(`${name} #${version}`)!();
        await advance();
      },
    };
  }

  const shown = () => [1, 2, 3, 4].filter((version) => pageShows(textOf(version)));

  /** Chữ của cả thẻ, bỏ thẻ `<style>` Mantine chèn vào vì lớp trong đó đổi theo lần dựng. */
  const cardText = (testId: string): string | null => {
    const card = screen.queryByTestId(testId)?.cloneNode(true) as HTMLElement | undefined;
    card?.querySelectorAll('style').forEach((style) => style.remove());
    return card?.textContent ?? null;
  };

  const screenState = (to: NextScreen) => {
    const main = shown();
    if (to === 'EM-03') {
      return {
        main,
        summaryChecked: screen.queryByTestId('review-summary-checked')?.textContent ?? null,
        summaryCounts: screen.queryByTestId('review-summary-counts')?.textContent ?? null,
        // Cả thẻ, để ô nào hiện nhầm trường của ô khác cũng lộ.
        summaryCard: cardText('email-reviews-summary'),
        reviewTabs: [
          screen.getByTestId('review-tab-TODO').textContent,
          screen.getByTestId('review-tab-DONE').textContent,
          screen.getByTestId('review-tab-STALE').textContent,
        ],
      };
    }
    if (to === 'hàng đợi') {
      return {
        main,
        waitingTab: screen.getByTestId('queue-tab-waiting').textContent,
        handledTab: screen.getByTestId('queue-tab-handled').textContent,
        alerts: screen.queryAllByRole('alert').map(({ textContent }) => textContent),
      };
    }
    return { main };
  };

  type Phase = 'v1' | 'beforeDenial' | 'empty' | 'v3';
  const expectedState = (to: NextScreen, phase: Phase) => {
    if (to === 'EM-03') {
      const states = {
        v1: {
          main: [1],
          summaryChecked: 'Đã kiểm 11/36 thư',
          summaryCounts:
            'Chưa kiểm: 12 · Cần kiểm lại: 13 · Mục tiêu: từng trường bắt buộc ≥ 97,0%',
          summaryCard: [
            'Tổng hợp độ chính xácĐã kiểm 11/36 thư',
            'Chưa kiểm: 12 · Cần kiểm lại: 13 · Mục tiêu: từng trường bắt buộc ≥ 97,0%Chưa đạt',
            'Mã sự cố *99,0%100/101 đúngBắt buộc',
            'Máy *98,0%101/103 đúngBắt buộc',
            'Giờ lỗi *97,1%102/105 đúngBắt buộc',
            'Mô tả lỗi *96,2%103/107 đúngBắt buộc',
            'Tháp *95,4%104/109 đúngBắt buộc',
            'Liên hệ94,5%105/111 đúngTham khảo',
            'Nhánh xử lý93,8%106/113 đúngTham khảo',
            '17 thư giao chưa khớp được máy, không nằm trong tỷ lệ.Mở hàng đợi thư',
            '18 thư của máy chưa gán dòng CRS, VTM, CDM, không nằm trong tỷ lệ.',
          ].join(''),
          reviewTabs: ['Chưa kiểm (12)', 'Đã kiểm (11)', 'Cần kiểm lại (13)'],
        },
        beforeDenial: {
          main: [],
          summaryChecked: null,
          summaryCounts: null,
          summaryCard: null,
          reviewTabs: ['Chưa kiểm', 'Đã kiểm', 'Cần kiểm lại'],
        },
        empty: {
          main: [],
          summaryChecked: null,
          summaryCounts: null,
          summaryCard: null,
          reviewTabs: ['Chưa kiểm', 'Đã kiểm', 'Cần kiểm lại'],
        },
        v3: {
          main: [3],
          summaryChecked: 'Đã kiểm 31/96 thư',
          summaryCounts:
            'Chưa kiểm: 32 · Cần kiểm lại: 33 · Mục tiêu: từng trường bắt buộc ≥ 97,0%',
          summaryCard: [
            'Tổng hợp độ chính xácĐã kiểm 31/96 thư',
            'Chưa kiểm: 32 · Cần kiểm lại: 33 · Mục tiêu: từng trường bắt buộc ≥ 97,0%Đạt',
            'Mã sự cố *99,6%300/301 đúngBắt buộc',
            'Máy *99,3%301/303 đúngBắt buộc',
            'Giờ lỗi *99,0%302/305 đúngBắt buộc',
            'Mô tả lỗi *98,6%303/307 đúngBắt buộc',
            'Tháp *98,3%304/309 đúngBắt buộc',
            'Liên hệ98,0%305/311 đúngTham khảo',
            'Nhánh xử lý97,7%306/313 đúngTham khảo',
            '37 thư giao chưa khớp được máy, không nằm trong tỷ lệ.Mở hàng đợi thư',
            '38 thư của máy chưa gán dòng CRS, VTM, CDM, không nằm trong tỷ lệ.',
          ].join(''),
          reviewTabs: ['Chưa kiểm (32)', 'Đã kiểm (31)', 'Cần kiểm lại (33)'],
        },
      };
      return states[phase];
    }
    if (to === 'hàng đợi') {
      const states = {
        v1: {
          main: [1],
          waitingTab: 'Chờ xử lý (11)',
          handledTab: 'Đã sửa (12)',
          alerts: [
            'Đang có 13 thư chờ xử lý (vượt mức 4 thư) và có thư chờ quá 15 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
          ],
        },
        beforeDenial: {
          main: [1],
          waitingTab: 'Chờ xử lý',
          handledTab: 'Đã sửa',
          alerts: [],
        },
        empty: {
          main: [],
          waitingTab: 'Chờ xử lý',
          handledTab: 'Đã sửa',
          alerts: [],
        },
        v3: {
          main: [3],
          waitingTab: 'Chờ xử lý (31)',
          handledTab: 'Đã sửa (32)',
          alerts: [
            'Đang có 33 thư chờ xử lý (vượt mức 6 thư) và có thư chờ quá 35 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
          ],
        },
      };
      return states[phase];
    }
    const mains: Record<Phase, number[]> = {
      v1: [1],
      beforeDenial: NEXT_SCREENS[to].remembers ? [1] : [],
      empty: [],
      v3: [3],
    };
    return { main: mains[phase] };
  };

  const CASES: { from: keyof typeof SOURCES; status: number; code: string; to: NextScreen }[] = [
    ...(['chi tiết thư', 'danh sách thư', 'EM-03', 'tìm máy'] as const).map((to) => ({
      from: 'EM-02' as const,
      status: 403,
      code: 'FORBIDDEN',
      to,
    })),
    ...[
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'NOT_FOUND' },
    ].flatMap((refusal) =>
      (Object.keys(NEXT_SCREENS) as NextScreen[]).map((to) => ({
        from: 'EM-01' as const,
        ...refusal,
        to,
      })),
    ),
  ];

  it.each(CASES)(
    '$from nhận $status sau khi đã sang $to: đúng một GET mới, chờ thì trống, chỉ hiện bản mới, $from không đọc thêm',
    async ({ from, status, code, to }) => {
      const source = SOURCES[from];
      const next = NEXT_SCREENS[to];
      const server = serve();
      const { queryClient, router } = renderEmailReviews({
        initialPath: next.path,
        session: reviewSession(['email.handle', 'equipment.view']),
        realMailboxRoutes: true,
      });
      await advance();
      expect([server.sentOf(next.gets), screenState(to)]).toEqual([
        next.gets.map(() => 1),
        expectedState(to, 'v1'),
      ]);

      act(() => router().navigate(source.path));
      await advance();
      expect(server.sentOf(source.gets)).toEqual(source.gets.map(() => 1));
      const refused = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox'] })
        .find(({ queryKey }) => queryKey[2] === ME_ID && source.isRefusedKey(queryKey))!;
      const denial = createDeferred<never>();
      server.refuse(source.refused, denial.promise);
      act(() => void queryClient.refetchQueries({ queryKey: refused.queryKey, exact: true }));
      await advance();
      expect(server.sentOf([source.refused])).toEqual([2]);

      for (const name of next.gets) server.held.add(name);
      act(() => router().navigate(next.path));
      await advance();
      expect([server.sentOf(next.gets), screenState(to)]).toEqual([
        next.gets.map(() => 2),
        expectedState(to, 'beforeDenial'),
      ]);
      const sourceSent = server.sentOf(source.gets);

      denial.reject(apiError(status, code));
      await advance();
      expect([server.sentOf(next.gets), screenState(to)]).toEqual([
        next.gets.map(() => 3),
        expectedState(to, 'empty'),
      ]);
      await server.answer(next.gets, 2);
      expect([server.sentOf(next.gets), screenState(to)]).toEqual([
        next.gets.map(() => 3),
        expectedState(to, 'empty'),
      ]);
      await server.answer(next.gets, 3);
      expect([server.sentOf(next.gets), screenState(to)]).toEqual([
        next.gets.map(() => 3),
        expectedState(to, 'v3'),
      ]);

      await advance(2 * REFRESH_MS);
      expect([server.sentOf(source.gets), screenState(to)]).toEqual([
        sourceSent,
        expectedState(to, 'v3'),
      ]);
      // Hẹn giờ đọc cảnh báo của hàng đợi là việc riêng của màn đó.
      const once = next.gets.filter((name) => name !== '/emails/queue/alert');
      expect(server.sentOf(once)).toEqual(once.map(() => 3));
    },
  );
});
