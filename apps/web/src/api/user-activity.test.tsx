import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { SessionProvider } from '../session/SessionProvider';
import { useSession } from '../session/useSession';
import { vpmTheme } from '../theme/theme';
import { http } from './http';
import {
  ACTIVITY_WINDOW_MS,
  type ActivityClock,
  isUserActive,
  startUserActivity,
} from './user-activity';

function makeMe(): MeDto {
  return {
    id: 11,
    username: 'activity.tester',
    full_name: 'Activity Tester',
    email: 'activity@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['COORD'],
    permissions: ['customer.view'],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf-activity-1',
  };
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  queryClient.clear();
  http.setCsrfToken(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

describe('T11-15: X-VPM-Background qua http thật khi đã dựng SessionProvider', () => {
  it('gửi X-VPM-Background: 1 cho GET sau 60.000 ms không thao tác, không gửi cho lệnh ghi, đặt lại mốc cho từng sự kiện thao tác và bỏ qua pointermove', async () => {
    let wallNow = 1_800_000_000_000;
    let monoNow = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => wallNow);
    vi.spyOn(performance, 'now').mockImplementation(() => monoNow);

    const captured: Array<{ method: string; bg: string | null }> = [];
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.all('*/api/v1/activity-probe', ({ request }) => {
        captured.push({
          method: request.method,
          bg: request.headers.get('x-vpm-background'),
        });
        return HttpResponse.json({ ok: true });
      }),
    );

    let currentStatus = 'loading';
    function Probe() {
      const session = useSession();
      currentStatus = session.status;
      return <button type="button" data-testid="activity-target" />;
    }

    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expectSafe(currentStatus === 'authenticated', 'Phải xác thực được phiên'));

    // Thao tác lúc 0 (đúng mốc ban đầu)
    const target = view.getByTestId('activity-target');
    act(() => {
      target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });

    // 1. Đúng 60.000 ms: vẫn coi là còn thao tác -> không có header
    wallNow += 60_000;
    monoNow += 60_000;
    await http.request('GET', '/activity-probe');

    // 2. 60.001 ms: quá hạn hoạt động -> GET có header '1'; POST/PUT/PATCH/DELETE không có
    wallNow += 1;
    monoNow += 1;
    await http.request('GET', '/activity-probe');
    await http.request('POST', '/activity-probe', { body: { a: 1 } });
    await http.request('PUT', '/activity-probe', { body: { a: 1 } });
    await http.request('PATCH', '/activity-probe', { body: { a: 1 } });
    await http.request('DELETE', '/activity-probe');

    // 3. pointermove KHÔNG đặt lại mốc
    act(() => {
      target.dispatchEvent(new Event('pointermove', { bubbles: true }));
    });
    await http.request('GET', '/activity-probe');

    expect(captured).toEqual([
      { method: 'GET', bg: null },
      { method: 'GET', bg: '1' },
      { method: 'POST', bg: null },
      { method: 'PUT', bg: null },
      { method: 'PATCH', bg: null },
      { method: 'DELETE', bg: null },
      { method: 'GET', bg: '1' },
    ]);

    // 4. Từng loại sự kiện đặt lại mốc: pointerdown, keydown, wheel, touchstart (capture, kể cả khi không bubble)
    for (const eventName of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      captured.length = 0;
      act(() => {
        target.dispatchEvent(new Event(eventName, { bubbles: false }));
      });
      // Ngay sau sự kiện: active -> không có header
      await http.request('GET', '/activity-probe');

      // Đúng 60.000 ms sau sự kiện: vẫn active
      wallNow += 60_000;
      monoNow += 60_000;
      await http.request('GET', '/activity-probe');

      // 60.001 ms sau sự kiện: hết hạn -> có header
      wallNow += 1;
      monoNow += 1;
      await http.request('GET', '/activity-probe');

      expect(captured, `Sự kiện ${eventName}`).toEqual([
        { method: 'GET', bg: null },
        { method: 'GET', bg: null },
        { method: 'GET', bg: '1' },
      ]);
    }

    // 5. Đồng hồ máy lùi 1 giờ, đơn điệu qua 60.001 ms -> vẫn tính là nền; thao tác kế tiếp đặt lại
    captured.length = 0;
    act(() => {
      target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    wallNow -= 3_600_000;
    monoNow += 60_000;
    await http.request('GET', '/activity-probe');
    monoNow += 1;
    await http.request('GET', '/activity-probe');

    // 6. Đồng hồ đơn điệu đứng yên (máy ngủ), đồng hồ lịch qua 60.001 ms -> vẫn tính là nền
    act(() => {
      target.dispatchEvent(new Event('keydown', { bubbles: true }));
    });
    wallNow += 60_000;
    await http.request('GET', '/activity-probe');
    wallNow += 1;
    await http.request('GET', '/activity-probe');

    // 7. Đồng hồ lịch nhảy tới 1 giờ -> tính là nền, thao tác kế tiếp đặt lại
    act(() => {
      target.dispatchEvent(new Event('wheel', { bubbles: true }));
    });
    wallNow += 3_600_000;
    monoNow += 1_000;
    await http.request('GET', '/activity-probe');
    act(() => {
      target.dispatchEvent(new Event('touchstart', { bubbles: true }));
    });
    await http.request('GET', '/activity-probe');

    expect(captured).toEqual([
      { method: 'GET', bg: null },
      { method: 'GET', bg: '1' },
      { method: 'GET', bg: null },
      { method: 'GET', bg: '1' },
      { method: 'GET', bg: '1' },
      { method: 'GET', bg: null },
    ]);

    // 8. Dọn listener khi gỡ SessionProvider: sự kiện sau khi gỡ không còn đặt lại mốc
    captured.length = 0;
    wallNow += 60_001;
    monoNow += 60_001;
    view.unmount();
    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    await http.request('GET', '/activity-probe');
    expect(captured).toEqual([{ method: 'GET', bg: '1' }]);
  });

  it('ACTIVITY_WINDOW_MS là 60_000; đồng hồ kép chịu lùi giờ, máy ngủ và đúng biên 60.000 ms', () => {
    let wall = 1_000_000;
    let mono = 10_000;
    const clock: ActivityClock = {
      wall: () => wall,
      mono: () => mono,
    };
    const stop = startUserActivity(window, clock);
    try {
      expectSafe(ACTIVITY_WINDOW_MS === 60_000, 'ACTIVITY_WINDOW_MS phải đúng 60.000 ms');

      // Đúng 60.000 ms: còn hoạt động
      wall += 60_000;
      mono += 60_000;
      expectSafe(isUserActive(clock) === true, 'Đúng 60.000 ms vẫn còn hoạt động');

      // Quá 60.001 ms: nền
      wall += 1;
      mono += 1;
      expectSafe(isUserActive(clock) === false, '60.001 ms phải hết hạn hoạt động');

      // Lùi 1 giờ, đơn điệu qua 60.000 ms -> còn hoạt động; qua 60.001 ms -> nền
      window.dispatchEvent(new Event('pointerdown'));
      wall -= 3_600_000;
      mono += 60_000;
      expectSafe(
        isUserActive(clock) === true,
        'Lùi đồng hồ lịch nhưng đơn điệu đúng 60.000 ms vẫn phải còn hoạt động',
      );
      mono += 1;
      expectSafe(
        isUserActive(clock) === false,
        'Lùi đồng hồ lịch một giờ và đơn điệu qua 60.001 ms phải là nền',
      );

      // Đơn điệu đứng yên (máy ngủ), lịch qua 60.000 ms -> còn hoạt động; qua 60.001 ms -> nền
      window.dispatchEvent(new Event('keydown'));
      wall += 60_000;
      expectSafe(
        isUserActive(clock) === true,
        'Đơn điệu đứng yên và lịch đúng 60.000 ms vẫn phải còn hoạt động',
      );
      wall += 1;
      expectSafe(
        isUserActive(clock) === false,
        'Đơn điệu đứng yên và lịch qua 60.001 ms phải là nền',
      );
    } finally {
      stop();
    }
  });
});
