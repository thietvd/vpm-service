import { MantineProvider, Modal } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { useEffect, useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { http } from '../api/http';
import i18n from '../i18n';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { vpmTheme } from '../theme/theme';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 10,
    username: 'restore.tester',
    full_name: 'Restore Tester',
    email: 'restore@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['COORD'],
    permissions: ['customer.view', 'equipment.view'],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf-restore-1',
    ...overrides,
  };
}

function isCoverActive(): boolean {
  return 'vpmCovered' in document.documentElement.dataset;
}

function dispatchPageHide(persisted = false) {
  const event = new Event('pagehide') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

function dispatchPageShow(persisted = true) {
  const event = new Event('pageshow') as PageTransitionEvent;
  Object.defineProperty(event, 'persisted', { value: persisted });
  window.dispatchEvent(event);
}

function dispatchVisible() {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

function watchOldTextLeak(forbiddenText: string) {
  let leaked = false;
  const check = () => {
    if (!isCoverActive() && (document.body.textContent ?? '').includes(forbiddenText)) {
      leaked = true;
    }
  };
  const observer = new MutationObserver(check);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-vpm-covered'],
  });
  return {
    hasLeaked: () => leaked,
    disconnect: () => observer.disconnect(),
  };
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  http.setCsrfToken(null);
  delete document.documentElement.dataset.vpmCovered;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

describe('T11-08: pagehide che ngay trong cùng nhịp và giữ nguyên phần đang nhập', () => {
  it('ẩn gốc ứng dụng và hộp thoại Mantine ngay đồng bộ, màn che hiển thị, ô nhập giữ chữ và gỡ khi unmount', async () => {
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())));

    function AppUnderTest() {
      const session = useSession();
      const [draft, setDraft] = useState('');
      if (session.status !== 'authenticated') {
        return <div data-testid="loading-screen">loading</div>;
      }
      return (
        <div data-testid="app-content">
          <input
            aria-label="draft-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Modal opened onClose={() => {}} title="Dialog">
            <div data-testid="modal-body">Modal content</div>
          </Modal>
        </div>
      );
    }

    const rootDiv = document.createElement('div');
    rootDiv.id = 'root';
    document.body.appendChild(rootDiv);
    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <AppUnderTest />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
      { container: rootDiv },
    );

    await waitFor(() => expect(screen.getByTestId('app-content')).toBeTruthy());
    const input = screen.getByLabelText<HTMLInputElement>('draft-input');
    fireEvent.change(input, { target: { value: 'ban-nhap-dang-go' } });
    expect(input.value).toBe('ban-nhap-dang-go');

    const coverEl = document.body.querySelector<HTMLElement>(':scope > .vpm-restore-cover');
    expect(coverEl).not.toBeNull();
    expect(getComputedStyle(coverEl!).display).toBe('none');

    const modalEl = screen.getByTestId('modal-body');
    expect(getComputedStyle(view.container).visibility).not.toBe('hidden');
    expect(getComputedStyle(modalEl).visibility).not.toBe('hidden');

    // Phát pagehide KHÔNG qua act để xác nhận che đồng bộ ngay trong cùng nhịp
    dispatchPageHide(false);

    expect(isCoverActive()).toBe(true);
    expect(getComputedStyle(view.container).visibility).toBe('hidden');
    expect(getComputedStyle(modalEl).visibility).toBe('hidden');
    expect(getComputedStyle(coverEl!).display).not.toBe('none');
    expect(getComputedStyle(coverEl!).visibility).toBe('visible');
    expect(input.value).toBe('ban-nhap-dang-go');

    // Gỡ SessionProvider phải xóa thuộc tính che và ngừng nghe pagehide
    view.unmount();
    rootDiv.remove();
    expect(isCoverActive()).toBe(false);
    dispatchPageHide(true);
    expect(isCoverActive()).toBe(false);
  });
});

describe('T11-09: visibilitychange và pageshow chỉ hỏi đúng một GET /me, bỏ qua mốc 60 giây', () => {
  it('visibilitychange rồi pageshow ở 5 giây và 65 giây đều đúng một GET /me và giữ chữ đang nhập; chỉ visibilitychange vẫn hỏi và bỏ che', async () => {
    const baseTime = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(baseTime);

    let meCalls = 0;
    const origRequest = http.request.bind(http);
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === '/me') meCalls += 1;
      return origRequest(method, path, opts);
    });
    let pendingGet: ReturnType<typeof createDeferred<MeDto>> | null = null;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        if (pendingGet) {
          const dto = await pendingGet.promise;
          return HttpResponse.json(dto);
        }
        return HttpResponse.json(makeMe());
      }),
    );

    function DraftScreen() {
      const session = useSession();
      const [draft, setDraft] = useState('');
      if (session.status !== 'authenticated') return null;
      return (
        <input aria-label="draft-input" value={draft} onChange={(e) => setDraft(e.target.value)} />
      );
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <DraftScreen />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByLabelText('draft-input')).toBeTruthy());
    const input = screen.getByLabelText<HTMLInputElement>('draft-input');
    fireEvent.change(input, { target: { value: 'giu-nguyen-5s-65s' } });
    expect(meCalls).toBe(1);

    // 1. Ở 5 giây: visibilitychange rồi pageshow -> đúng 1 GET /me
    vi.setSystemTime(baseTime + 5_000);
    pendingGet = createDeferred<MeDto>();
    act(() => {
      dispatchPageHide(true);
      dispatchVisible();
      dispatchPageShow(true);
    });
    expect(isCoverActive()).toBe(true);
    await waitFor(() => expect(meCalls).toBe(2));

    await act(async () => {
      pendingGet!.resolve(makeMe());
      await pendingGet!.promise;
    });
    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(meCalls).toBe(2);
    expect(input.value).toBe('giu-nguyen-5s-65s');

    // 2. Ở 65 giây: visibilitychange rồi pageshow -> vẫn đúng 1 GET /me
    vi.setSystemTime(baseTime + 70_000);
    pendingGet = createDeferred<MeDto>();
    act(() => {
      dispatchPageHide(true);
      dispatchVisible();
      dispatchPageShow(true);
    });
    await waitFor(() => expect(meCalls).toBe(3));
    await act(async () => {
      pendingGet!.resolve(makeMe());
      await pendingGet!.promise;
    });
    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(meCalls).toBe(3);
    expect(input.value).toBe('giu-nguyen-5s-65s');

    // 3. Chỉ có visibilitychange (không pageshow) -> vẫn hỏi và bỏ che
    vi.setSystemTime(baseTime + 75_000);
    pendingGet = createDeferred<MeDto>();
    act(() => {
      dispatchPageHide(true);
      dispatchVisible();
    });
    await waitFor(() => expect(meCalls).toBe(4));
    await act(async () => {
      pendingGet!.resolve(makeMe());
      await pendingGet!.promise;
    });
    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(meCalls).toBe(4);
    expect(input.value).toBe('giu-nguyen-5s-65s');

    // 4. Chỉ có pageshow persisted mà không có cờ che trước -> tự che lại rồi hỏi và bỏ che
    vi.setSystemTime(baseTime + 80_000);
    pendingGet = createDeferred<MeDto>();
    act(() => {
      dispatchPageShow(true);
    });
    expect(isCoverActive()).toBe(true);
    await waitFor(() => expect(meCalls).toBe(5));
    await act(async () => {
      pendingGet.resolve(makeMe());
      await pendingGet.promise;
    });
    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(meCalls).toBe(5);
  });
});

describe('T11-10: đổi phiên, 401, BroadcastChannel, đăng xuất, clearScope, replaceSession, anonymous lỗi mạng', () => {
  function renderHarness() {
    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Screen() {
      const session = useSession();
      useEffect(() => {
        sessionRef = session;
      }, [session]);
      if (session.status === 'anonymous') {
        return <div data-testid="anon-screen">LOGIN_SCREEN</div>;
      }
      if (session.status !== 'authenticated' || !session.me) {
        return <div data-testid="loading-screen">LOADING</div>;
      }
      return (
        <div key={session.scopeSeq} data-testid="auth-screen">
          {`SCREEN_USER_${session.me.id}_SCOPE_${session.scopeSeq}`}
        </div>
      );
    }

    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Screen />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    return { view, getSession: () => sessionRef! };
  }

  it.each([
    ['khác người', makeMe({ id: 20, username: 'other.user', csrf_token: 'csrf-other' })],
    ['cùng người khác csrf_token', makeMe({ csrf_token: 'csrf-restore-2' })],
    ['đổi quyền', makeMe({ permissions: ['customer.view'] })],
  ])('bỏ che sau khi dựng màn mới và không lộ màn cũ khi %s', async (_label, nextMe) => {
    let meResponse: MeDto = makeMe();
    let restoreGate: ReturnType<typeof createDeferred<void>> | null = null;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        if (restoreGate) await restoreGate.promise;
        return HttpResponse.json(meResponse);
      }),
    );

    renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const cancelStarted = createDeferred<void>();
    const cancelGate = createDeferred<void>();
    const origCancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      cancelStarted.resolve();
      await cancelGate.promise;
      await origCancel(...args);
    });

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    try {
      meResponse = nextMe;
      restoreGate = createDeferred<void>();
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        restoreGate!.resolve();
        await cancelStarted.promise;
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('auth-screen').textContent).toBe(
        `SCREEN_USER_${nextMe.id}_SCOPE_1`,
      );
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      cancelGate.resolve();
      leak.disconnect();
    }
  });

  it('GET /me trả 401 khi dựng lại -> về anonymous, bỏ che, không lộ màn cũ', async () => {
    let expired = false;
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        expired
          ? HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 })
          : HttpResponse.json(makeMe()),
      ),
    );

    renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    try {
      expired = true;
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      leak.disconnect();
    }
  });

  it.each(['login', 'switch', 'logout'] as const)(
    'tab khác phát %s khi đang hỏi -> luôn bỏ che, không lộ màn cũ',
    async (eventType) => {
      let meCount = 0;
      const firstRestore = createDeferred<MeDto>();
      const secondProbe = createDeferred<Response>();

      server.use(
        mswHttp.get('*/api/v1/me', async () => {
          meCount += 1;
          if (meCount === 1) return HttpResponse.json(makeMe());
          if (meCount === 2) return HttpResponse.json(await firstRestore.promise);
          return secondProbe.promise;
        }),
      );

      renderHarness();
      await waitFor(() =>
        expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
      );

      const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
      const otherTab = new BroadcastChannel('vpm-session');
      try {
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await waitFor(() => expect(meCount).toBe(2));

        act(() => {
          otherTab.postMessage({ type: eventType });
        });
        await waitFor(() => expect(meCount).toBe(3));
        expect(isCoverActive()).toBe(true);

        // Giải phóng GET cũ (thế hệ cũ) không được làm hỏng kết quả
        firstRestore.resolve(makeMe());

        const nextResp =
          eventType === 'logout'
            ? HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Out' }, { status: 401 })
            : HttpResponse.json(makeMe({ id: 22, csrf_token: 'csrf-other-tab' }));
        await act(async () => {
          secondProbe.resolve(nextResp);
          await secondProbe.promise;
        });

        await waitFor(() => expect(isCoverActive()).toBe(false));
        if (eventType === 'logout') {
          expect(screen.getByTestId('anon-screen')).toBeTruthy();
        } else {
          expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_22_SCOPE_1');
        }
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        firstRestore.resolve(makeMe());
        otherTab.close();
        leak.disconnect();
      }
    },
  );

  it('truy vấn khác nhận 401 trước khi lượt hỏi dựng lại về -> luôn bỏ che, không lộ màn cũ', async () => {
    let meCount = 0;
    const restoreDeferred = createDeferred<MeDto>();
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        return HttpResponse.json(await restoreDeferred.promise);
      }),
      mswHttp.get('*/api/v1/other-endpoint', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    try {
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await waitFor(() => expect(meCount).toBe(2));

      await expect(http.request('GET', '/other-endpoint')).rejects.toBeInstanceOf(ApiRequestError);
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      restoreDeferred.resolve(makeMe());
      leak.disconnect();
    }
  });

  it('đang đăng xuất mà lệnh đăng xuất không bao giờ về, /me trả 401 -> về anonymous (logout), bỏ che, không lộ màn cũ', async () => {
    const neverLogout = createDeferred<void>();
    let meCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        return HttpResponse.json(
          { code: 'UNAUTHENTICATED', message: 'Logged out' },
          { status: 401 },
        );
      }),
      mswHttp.post('*/api/v1/auth/logout', async () => {
        await neverLogout.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const { getSession } = renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    try {
      act(() => {
        void getSession().signOut();
      });
      await waitFor(() => expect(getSession().isLoggingOut).toBe(true));

      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });

      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(getSession().endReason).toBe('logout');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      neverLogout.resolve();
      leak.disconnect();
    }
  });

  it('đang dọn phạm vi trong reset lúc dựng lại -> chờ reset xong rồi bỏ che, không lộ màn cũ', async () => {
    let meCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        return HttpResponse.json(makeMe({ id: 30, csrf_token: 'csrf-30' }));
      }),
    );

    renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const cancelGate = createDeferred<void>();
    const cancelStarted = createDeferred<void>();
    const origCancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      cancelStarted.resolve();
      await cancelGate.promise;
      await origCancel(...args);
    });

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    const otherTab = new BroadcastChannel('vpm-session');
    try {
      act(() => {
        otherTab.postMessage({ type: 'switch' });
      });
      await cancelStarted.promise;

      // Lúc này đang trong reset (status='loading', không có epoch.batch)
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_30_SCOPE_1');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      cancelGate.resolve();
      otherTab.close();
      leak.disconnect();
    }
  });

  it('replaceSession chạy khi GET dựng lại còn trên mạng (khác người) -> luôn bỏ che, không lộ màn cũ', async () => {
    let meCount = 0;
    const firstRestore = createDeferred<MeDto>();
    const secondRestore = createDeferred<MeDto>();
    const nextUser = makeMe({ id: 40, csrf_token: 'csrf-40', permissions: ['user.manage'] });

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        if (meCount === 2) return HttpResponse.json(await firstRestore.promise);
        return HttpResponse.json(await secondRestore.promise);
      }),
    );

    const { getSession } = renderHarness();
    await waitFor(() =>
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
    );

    const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
    try {
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await waitFor(() => expect(meCount).toBe(2));

      act(() => {
        getSession().replaceSession(nextUser);
      });
      await waitFor(() => expect(meCount).toBe(3));
      expect(isCoverActive()).toBe(true);

      firstRestore.resolve(makeMe());
      await act(async () => {
        secondRestore.resolve(nextUser);
        await secondRestore.promise;
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_40_SCOPE_1');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      firstRestore.resolve(makeMe());
      secondRestore.resolve(nextUser);
      leak.disconnect();
    }
  });

  it.each([
    [
      'đổi phạm vi cùng người',
      makeMe({ permissions: ['equipment.view'] }),
      'SCREEN_USER_10_SCOPE_1',
    ],
    [
      'khác người',
      makeMe({ id: 42, csrf_token: 'csrf-42', permissions: ['equipment.view'] }),
      'SCREEN_USER_42_SCOPE_1',
    ],
  ])(
    'replaceSession chạy khi GET dựng lại đã về và apply đang chờ clearScope (%s) -> luôn bỏ che, không lộ màn cũ',
    async (_label, replacedMe, expectedScreen) => {
      const scopeOne = makeMe({ permissions: ['customer.view'] });
      let meCount = 0;
      const thirdGet = createDeferred<MeDto>();

      server.use(
        mswHttp.get('*/api/v1/me', async () => {
          meCount += 1;
          if (meCount === 1) return HttpResponse.json(makeMe());
          if (meCount === 2) return HttpResponse.json(scopeOne);
          return HttpResponse.json(await thirdGet.promise);
        }),
      );

      const { getSession } = renderHarness();
      await waitFor(() =>
        expect(screen.getByTestId('auth-screen').textContent).toBe('SCREEN_USER_10_SCOPE_0'),
      );

      const firstCancelStarted = createDeferred<void>();
      const firstCancelGate = createDeferred<void>();
      const secondCancelStarted = createDeferred<void>();
      const secondCancelGate = createDeferred<void>();
      let cancelCount = 0;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        cancelCount += 1;
        if (cancelCount === 1) {
          firstCancelStarted.resolve();
          await firstCancelGate.promise;
        } else if (cancelCount === 2) {
          secondCancelStarted.resolve();
          await secondCancelGate.promise;
        }
        await origCancel(...args);
      });

      const leak = watchOldTextLeak('SCREEN_USER_10_SCOPE_0');
      try {
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await firstCancelStarted.promise;

        act(() => {
          getSession().replaceSession(replacedMe);
        });
        await secondCancelStarted.promise;

        // Nhả clearScope thứ hai trước (replaceSession xong khi lượt dò vẫn đang giữ epoch.batch),
        // rồi mới nhả clearScope thứ nhất (lượt dò nhận applied=null).
        await act(async () => {
          secondCancelGate.resolve();
          await secondCancelGate.promise;
        });
        await act(async () => {
          firstCancelGate.resolve();
          await firstCancelGate.promise;
        });

        await waitFor(() => expect(meCount).toBe(3));
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          thirdGet.resolve(replacedMe);
          await thirdGet.promise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(screen.getByTestId('auth-screen').textContent).toBe(expectedScreen);
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        firstCancelGate.resolve();
        secondCancelGate.resolve();
        thirdGet.resolve(replacedMe);
        leak.disconnect();
      }
    },
  );

  it('anonymous có lượt dò đang chạy mà mất mạng -> luôn bỏ che', async () => {
    let meCount = 0;
    const probeDeferred = createDeferred<Response>();
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) {
          return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 });
        }
        return probeDeferred.promise;
      }),
    );

    const { getSession } = renderHarness();
    await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());

    let refreshPromise!: Promise<MeDto | null>;
    act(() => {
      refreshPromise = getSession().refreshSession();
    });
    await waitFor(() => expect(meCount).toBe(2));

    act(() => {
      dispatchPageHide(true);
      dispatchPageShow(true);
    });
    expect(isCoverActive()).toBe(true);

    await act(async () => {
      probeDeferred.resolve(HttpResponse.error());
      await refreshPromise.catch(() => null);
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(screen.getByTestId('anon-screen')).toBeTruthy();
  });
});

describe('T11-11: lỗi mạng/500 khi dựng lại (tài khoản thường và phải đổi mật khẩu), thử lại đạt, và lỗi khi loading', () => {
  it.each([false, true])(
    'mất mạng và 500 (must_change_password=%s) -> vẫn che, hiện câu lỗi vi/en và nút Thử lại .vpm-touch-control, thử lại đạt giữ chữ đang nhập',
    async (mustChangePassword) => {
      let meCount = 0;
      const baseUser = makeMe({ must_change_password: mustChangePassword });
      server.use(
        mswHttp.get('*/api/v1/me', () => {
          meCount += 1;
          if (meCount === 1) return HttpResponse.json(baseUser);
          if (meCount === 2) return HttpResponse.error();
          if (meCount === 3) {
            return HttpResponse.json(
              { code: 'INTERNAL_ERROR', message: 'Server error' },
              { status: 500 },
            );
          }
          if (meCount === 4) {
            return HttpResponse.json(
              { code: 'UNMAPPED_RESTORE_CODE', message: 'Unknown' },
              { status: 503 },
            );
          }
          return HttpResponse.json(baseUser);
        }),
      );

      function InputScreen() {
        const session = useSession();
        const [draft, setDraft] = useState('');
        if (session.status !== 'authenticated') return null;
        return (
          <input
            aria-label="draft-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        );
      }

      render(
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <InputScreen />
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>,
      );

      await waitFor(() => expect(screen.getByLabelText('draft-input')).toBeTruthy());
      const input = screen.getByLabelText<HTMLInputElement>('draft-input');
      fireEvent.change(input, { target: { value: 'giu-chu-sau-loi' } });

      // Lần 1: mất mạng -> hiện câu lỗi UNKNOWN (vi), không bật bootErrorCode
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await waitFor(() =>
        expect(screen.getByText('Đã xảy ra lỗi không xác định. Vui lòng thử lại.')).toBeTruthy(),
      );
      expect(isCoverActive()).toBe(true);
      expect(screen.queryByText('Không thể kết nối máy chủ')).toBeNull();
      const retryBtn = screen.getByRole('button', { name: 'Thử lại' });
      expect(retryBtn.className).toContain('vpm-touch-control');

      // Đổi sang tiếng Anh -> hiện câu lỗi tiếng Anh và nút Retry
      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeTruthy();
      const retryBtnEn = screen.getByRole('button', { name: 'Retry' });

      // Lần 2: bấm Thử lại -> gặp 500 INTERNAL_ERROR -> câu lỗi INTERNAL_ERROR (en)
      act(() => {
        retryBtnEn.click();
      });
      await waitFor(() =>
        expect(
          screen.getByText('The server encountered an error. Please try again later.'),
        ).toBeTruthy(),
      );
      expect(isCoverActive()).toBe(true);

      // Lần 3: bấm Thử lại -> mã lỗi lạ -> lùi về errors:UNKNOWN (en)
      act(() => {
        screen.getByRole('button', { name: 'Retry' }).click();
      });
      await waitFor(() =>
        expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeTruthy(),
      );
      expect(isCoverActive()).toBe(true);

      // Lần 4: bấm Thử lại -> đạt -> bỏ che và giữ nguyên ô nhập
      act(() => {
        screen.getByRole('button', { name: 'Retry' }).click();
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(input.value).toBe('giu-chu-sau-loi');
    },
  );

  it('lỗi khi đang loading -> hiện màn lỗi khởi động, không che; pagehide khi đang ở màn lỗi khởi động vẫn có màn che phía trên', async () => {
    const bootDeferred = createDeferred<Response>();
    server.use(mswHttp.get('*/api/v1/me', () => bootDeferred.promise));

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="child">Child</div>
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    act(() => {
      dispatchPageHide(true);
      dispatchPageShow(true);
    });
    expect(isCoverActive()).toBe(true);

    await act(async () => {
      bootDeferred.resolve(
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 }),
      );
      await bootDeferred.promise;
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

    // Khi đang ở nhánh bootErrorCode, màn che vẫn tồn tại phía trên nhánh rẽ
    const coverEl = document.body.querySelector<HTMLElement>(':scope > .vpm-restore-cover');
    expect(coverEl).not.toBeNull();
    dispatchPageHide(true);
    expect(isCoverActive()).toBe(true);
    expect(getComputedStyle(coverEl!).display).not.toBe('none');
    expect(getComputedStyle(coverEl!).visibility).toBe('visible');
  });
});

describe('T11-12: che lần hai, GET trước pageshow, xóa lỗi cũ, và clearScope xen kẽ pagehide/pageshow', () => {
  it('chỉ pagehide lần hai khi GET lần một đang chạy -> GET lần một về vẫn che; GET sau pagehide trước pageshow về vẫn che', async () => {
    let meCount = 0;
    const firstRestore = createDeferred<MeDto>();
    const preShowGet = createDeferred<MeDto>();
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        if (meCount === 2) return HttpResponse.json(await firstRestore.promise);
        return HttpResponse.json(await preShowGet.promise);
      }),
    );

    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="status">{session.status}</div>;
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));

    // 1. Restore #1 đang chạy -> chỉ pagehide #2 (chưa pageshow #2) -> GET #1 về -> VẪN CHE
    act(() => {
      dispatchPageHide(true);
      dispatchPageShow(true);
    });
    await waitFor(() => expect(meCount).toBe(2));

    act(() => {
      dispatchPageHide(true);
    });

    await act(async () => {
      firstRestore.resolve(makeMe());
      await firstRestore.promise;
    });
    expect(isCoverActive()).toBe(true);

    // 2. GET bắt đầu SAU pagehide #2 mà TRƯỚC pageshow #2 về đạt -> VẪN CHE
    await act(async () => {
      const p = sessionRef!.refreshSession();
      preShowGet.resolve(makeMe());
      await p;
    });
    expect(isCoverActive()).toBe(true);
  });

  it('lần một lỗi rồi che lần hai -> lúc hỏi lại hiện vòng xoay, không thấy câu lỗi cũ', async () => {
    let meCount = 0;
    const secondRestore = createDeferred<MeDto>();
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        if (meCount === 2) {
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Fail 1' }, { status: 500 });
        }
        return HttpResponse.json(await secondRestore.promise);
      }),
    );

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="ok">OK</div>
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await waitFor(() => expect(meCount).toBe(1));

    act(() => {
      dispatchPageHide(true);
      dispatchPageShow(true);
    });
    await waitFor(() =>
      expect(screen.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy(),
    );

    act(() => {
      dispatchPageHide(true);
      dispatchPageShow(true);
    });
    await waitFor(() => expect(meCount).toBe(3));
    expect(isCoverActive()).toBe(true);
    expect(screen.getByText('Đang kiểm tra phiên đăng nhập…')).toBeTruthy();
    expect(screen.queryByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeNull();

    await act(async () => {
      secondRestore.resolve(makeMe());
      await secondRestore.promise;
    });
    await waitFor(() => expect(isCoverActive()).toBe(false));
  });

  it('GET lần một đổi phạm vi đang chờ clearScope thì có cả pagehide và pageshow lần hai -> clearScope xong mà GET lần hai chưa về vẫn che -> GET lần hai về mới bỏ che', async () => {
    let meCount = 0;
    const secondRestore = createDeferred<MeDto>();
    const changedScope = makeMe({ permissions: ['customer.view'] });
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCount += 1;
        if (meCount === 1) return HttpResponse.json(makeMe());
        if (meCount === 2) return HttpResponse.json(changedScope);
        return HttpResponse.json(await secondRestore.promise);
      }),
    );

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="ok">OK</div>
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await waitFor(() => expect(meCount).toBe(1));

    const cancelStarted = createDeferred<void>();
    const cancelGate = createDeferred<void>();
    let pausedOnce = false;
    const origCancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      if (!pausedOnce) {
        pausedOnce = true;
        cancelStarted.resolve();
        await cancelGate.promise;
      }
      await origCancel(...args);
    });

    try {
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await cancelStarted.promise;

      // Đang chờ clearScope của lần 1 thì có cả pagehide lẫn pageshow lần 2
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });

      // Nhả clearScope lần 1 -> GET lần 2 bắt đầu nhưng chưa về -> VẪN PHẢI CHE
      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await waitFor(() => expect(meCount).toBe(3));
      expect(isCoverActive()).toBe(true);

      // GET lần 2 về -> mới bỏ che
      await act(async () => {
        secondRestore.resolve(changedScope);
        await secondRestore.promise;
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
    } finally {
      cancelGate.resolve();
      secondRestore.resolve(changedScope);
    }
  });
});

describe('T11-13: anonymous hoặc màn lỗi khởi động -> bỏ che, không gọi GET /me', () => {
  it('khi anonymous (không có epoch.batch) thì bỏ che ngay và không gọi GET /me', async () => {
    let meCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCount += 1;
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 });
      }),
    );

    function Probe() {
      const session = useSession();
      return <div data-testid="status">{session.status}</div>;
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    expect(meCount).toBe(1);

    dispatchPageHide(true);
    expect(isCoverActive()).toBe(true);

    act(() => {
      dispatchPageShow(true);
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expectSafe(meCount === 1, 'Không được gọi thêm GET /me khi anonymous');
  });

  it('khi đang ở màn lỗi khởi động thì bỏ che ngay và không gọi GET /me', async () => {
    let meCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCount += 1;
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 });
      }),
    );

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="child">Child</div>
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy());
    expect(meCount).toBe(1);

    dispatchPageHide(true);
    expect(isCoverActive()).toBe(true);

    act(() => {
      dispatchPageShow(true);
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expectSafe(meCount === 1, 'Không được gọi thêm GET /me khi đang ở màn lỗi khởi động');
  });
});
