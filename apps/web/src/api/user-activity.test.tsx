import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { SessionProvider } from '../session/SessionProvider';
import { useSession } from '../session/useSession';
import { vpmTheme } from '../theme/theme';
import { http } from './http';
import { ACTIVITY_WINDOW_MS, isUserActive, startUserActivity } from './user-activity';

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
  server.listen({ onUnhandledRequest: 'error' });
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
    const baseTime = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(baseTime);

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

    // Thao tác lúc 0 (đúng mốc baseTime)
    const target = view.getByTestId('activity-target');
    act(() => {
      target.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });

    // Đúng 60.000 ms: vẫn coi là còn thao tác -> không có header
    vi.setSystemTime(baseTime + 60_000);
    await http.request('GET', '/activity-probe');
    expectSafe(captured.length === 1, 'Phải có 1 yêu cầu GET ở 60.000 ms');
    expectSafe(captured[0]?.bg === null, 'GET ở đúng 60.000 ms không được có X-VPM-Background');

    // 60.001 ms: quá hạn hoạt động -> GET có header '1'; POST/PUT/PATCH/DELETE không có
    vi.setSystemTime(baseTime + 60_001);
    await http.request('GET', '/activity-probe');
    await http.request('POST', '/activity-probe', { body: { a: 1 } });
    await http.request('PUT', '/activity-probe', { body: { a: 1 } });
    await http.request('PATCH', '/activity-probe', { body: { a: 1 } });
    await http.request('DELETE', '/activity-probe');

    expectSafe(captured.length === 6, 'Phải ghi đủ 6 yêu cầu');
    expectSafe(captured[1]?.bg === '1', 'GET ở 60.001 ms phải có X-VPM-Background: 1');
    expectSafe(captured[2]?.bg === null, 'POST ở 60.001 ms không được có X-VPM-Background');
    expectSafe(captured[3]?.bg === null, 'PUT ở 60.001 ms không được có X-VPM-Background');
    expectSafe(captured[4]?.bg === null, 'PATCH ở 60.001 ms không được có X-VPM-Background');
    expectSafe(captured[5]?.bg === null, 'DELETE ở 60.001 ms không được có X-VPM-Background');

    // pointermove KHÔNG đặt lại mốc
    let now = baseTime + 60_001;
    act(() => {
      target.dispatchEvent(new Event('pointermove', { bubbles: true }));
    });
    await http.request('GET', '/activity-probe');
    expectSafe(
      captured.at(-1)?.bg === '1',
      'pointermove không được đặt lại mốc hoạt động',
    );

    // Từng loại sự kiện đặt lại mốc: pointerdown, keydown, wheel, touchstart (capture, kể cả khi không bubble)
    for (const eventName of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) {
      // Đang ở trạng thái inactive (> 60.000 ms)
      act(() => {
        target.dispatchEvent(new Event(eventName, { bubbles: false }));
      });
      // Ngay sau sự kiện: active -> không có header
      await http.request('GET', '/activity-probe');
      expectSafe(
        captured.at(-1)?.bg === null,
        'Sự kiện thao tác phải đặt lại mốc về đang hoạt động',
      );

      // Đúng 60.000 ms sau sự kiện: vẫn active
      now += 60_000;
      vi.setSystemTime(now);
      await http.request('GET', '/activity-probe');
      expectSafe(
        captured.at(-1)?.bg === null,
        'Đúng 60.000 ms sau sự kiện thao tác vẫn phải là đang hoạt động',
      );

      // 60.001 ms sau sự kiện: hết hạn -> có header
      now += 1;
      vi.setSystemTime(now);
      await http.request('GET', '/activity-probe');
      expectSafe(
        captured.at(-1)?.bg === '1',
        '60.001 ms sau sự kiện thao tác phải gửi X-VPM-Background: 1',
      );
    }

    // Dọn listener khi gỡ SessionProvider: sự kiện sau khi gỡ không còn đặt lại mốc
    view.unmount();
    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    await http.request('GET', '/activity-probe');
    expectSafe(
      captured.at(-1)?.bg === '1',
      'Sau khi gỡ SessionProvider, sự kiện không được đặt lại mốc nữa',
    );
  });

  it('ACTIVITY_WINDOW_MS là 60_000 và startUserActivity đặt lại mốc khi gọi', () => {
    let clock = 10_000;
    const stop = startUserActivity(window, () => clock);
    try {
      expectSafe(ACTIVITY_WINDOW_MS === 60_000, 'ACTIVITY_WINDOW_MS phải đúng 60.000 ms');
      clock = 70_000;
      expectSafe(isUserActive(() => clock) === true, 'Đúng 60.000 ms vẫn còn hoạt động');
      clock = 70_001;
      expectSafe(isUserActive(() => clock) === false, '60.001 ms phải hết hạn hoạt động');
    } finally {
      stop();
    }
  });
});
