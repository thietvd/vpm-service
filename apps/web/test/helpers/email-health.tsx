import { MantineProvider } from '@mantine/core';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import type { EmailHealthDto, Permission } from '@vpm/shared';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, vi } from 'vitest';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { managementRoutes } from '../../src/routes/management';
import { vpmTheme } from '../../src/theme/theme';
import { apiError } from './customers';
import { createDeferred } from './deferred';
import { mockMediaWidth, type MockMediaController } from './media';
import { createTestQueryClient } from './query';
import { createFakeSession, makeMe } from './session';

export const HEALTH_PATH = '/emails/health';
export const REFRESH_MS = 60_000;
export const BOTH: Permission[] = ['email_template.manage', 'email.handle'];

type Overrides = {
  [K in keyof EmailHealthDto]?: EmailHealthDto[K] extends unknown[] | string | null
    ? EmailHealthDto[K]
    : Partial<EmailHealthDto[K]>;
};

type Delay = EmailHealthDto['last_24h']['delay_ms'];

/** Mọi số khác nhau, để hiện nhầm trường thì ca đỏ. */
export function makeHealth(overrides: Overrides = {}, delay: Partial<Delay> = {}): EmailHealthDto {
  const waiting = overrides.queue?.waiting ?? 4;
  return {
    generated_at: '2026-12-20T12:00:00+07:00',
    last_received_at: '2026-12-20T11:58:00+07:00',
    templates: [],
    ...overrides,
    connection: {
      status: 'NOT_CONFIGURED',
      last_success_at: null,
      last_error: null,
      last_error_at: null,
      failure_count: 0,
      ...overrides.connection,
    },
    queue: {
      waiting,
      oldest_received_at: '2026-12-20T09:15:00+07:00',
      edited: 3,
      ...overrides.queue,
    },
    queue_alert: {
      waiting,
      over_count: false,
      longest_wait_ms: waiting === 0 ? null : 60_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
      ...overrides.queue_alert,
    },
    silence: {
      last_mail_at: '2026-12-20T11:58:00+07:00',
      quiet_ms: null,
      level: 'NONE',
      ...overrides.silence,
    },
    pending: { new_count: 6, error_count: 0, system_error_count: 0, ...overrides.pending },
    last_24h: {
      received: 52,
      skipped: 17,
      ...overrides.last_24h,
      delay_ms: { sample: 35, p50: 850, p99: 12_340, max: 125_900, ...delay },
    },
  };
}

type Answer = EmailHealthDto | Error | (() => Promise<EmailHealthDto>);

/** Trả lời theo `answer` tại lúc gọi. Mọi yêu cầu khác `GET /emails/health` đều là lỗi. */
export function mockHealthApi(first: Answer) {
  const state = { answer: first };
  const requests: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  vi.spyOn(http, 'request').mockImplementation(
    async (method: string, path: string, opts?: RequestOptions) => {
      requests.push(`${method} ${path}${opts?.query || opts?.body ? ' có tham số' : ''}`);
      signals.push(opts?.signal);
      await Promise.resolve();
      const { answer } = state;
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer() : answer;
    },
  );
  /**
   * Lần gọi tới trả 403, các lần sau đó không trả lời. Màn mà gọi lại liên tục sau 403 thì ca đếm
   * được GET dư, thay vì chạy mãi tới khi quá giờ.
   */
  const refuseOnce = () => {
    state.answer = () => {
      state.answer = () => createDeferred<EmailHealthDto>().promise;
      return Promise.reject(apiError(403, 'FORBIDDEN'));
    };
  };
  return { state, requests, signals, refuseOnce };
}

export function renderHealth(permissions: Permission[] = BOTH) {
  const session = createFakeSession({ me: makeMe({ id: 5, roles: ['QL_MAU'], permissions }) });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  const Page = managementRoutes.find(({ path }) => path === '/giam-sat-thu')!.component;
  function Location() {
    const { pathname, search } = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output data-testid="location">{pathname + search}</output>
        <button type="button" data-testid="leave" onClick={() => void navigate('/hop-thu')} />
        <button type="button" data-testid="return" onClick={() => void navigate('/giam-sat-thu')} />
      </>
    );
  }
  const view = render(
    <MemoryRouter initialEntries={['/giam-sat-thu']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Location />
            <Routes>
              <Route path="/giam-sat-thu" element={<Page />} />
              <Route path="*" element={null} />
            </Routes>
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return { ...view, queryClient };
}

/**
 * Cho đồng hồ giả chạy, rồi thêm 1 ms: TanStack Query báo kết quả bằng `setTimeout(0)`, đồng hồ
 * giả hẹn việc đó muộn 1 ms khi nó được gọi giữa một nhịp.
 */
export const advance = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await vi.advanceTimersByTimeAsync(1);
  });

export function setTabVisible(visible: boolean): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visible ? 'visible' : 'hidden');
  document.dispatchEvent(new Event('visibilitychange'));
}

export const textOf = (testId: string) => screen.queryByTestId(testId)?.textContent ?? null;
/** Khung chờ của `LoadingState`. */
export const isLoadingShown = () => screen.queryAllByTestId('loading-skeleton-row').length > 0;
/** Còn bất kỳ phần nào có số liệu: bốn ô, khối kết nối, mốc cập nhật, dòng mẫu. */
export const isHealthShown = () =>
  document.querySelectorAll('[data-testid^="email-health-"]').length > 0;

/** Giả toàn bộ bộ hẹn giờ, nên trong ca chỉ chờ bằng `advance`, không dùng `waitFor`. */
export function setupHealthTests(): void {
  let media: MockMediaController;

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
}
