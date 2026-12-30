import { MantineProvider, Modal } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { useEffect, useLayoutEffect, useState } from 'react';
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

function dispatchVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

function watchDomLeak(forbiddenText: string) {
  let leaked = false;
  const check = () => {
    if (!isCoverActive() && (document.body.textContent ?? '').includes(forbiddenText)) {
      leaked = true;
    }
  };
  const attrObserver = new MutationObserver(check);
  attrObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-vpm-covered'],
  });
  const bodyObserver = new MutationObserver(check);
  bodyObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return {
    checkNow: check,
    hasLeaked: () => leaked,
    disconnect: () => {
      attrObserver.disconnect();
      bodyObserver.disconnect();
    },
  };
}

function flushTurn(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface MeRequestEntry {
  index: number;
  signal: AbortSignal | undefined;
  started: ReturnType<typeof createDeferred<void>>;
  response: ReturnType<typeof createDeferred<Response>>;
  settled: ReturnType<typeof createDeferred<void>>;
}

function setupMeQueue(initialResponse?: () => Response) {
  const entries: MeRequestEntry[] = [];
  let reqIndex = 0;
  let mswIndex = 0;

  function ensure(callNumber: number): MeRequestEntry {
    const idx = callNumber - 1;
    while (entries.length <= idx) {
      entries.push({
        index: entries.length + 1,
        signal: undefined,
        started: createDeferred<void>(),
        response: createDeferred<Response>(),
        settled: createDeferred<void>(),
      });
    }
    return entries[idx]!;
  }

  const origRequest = http.request.bind(http);
  const requestSpy = vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (method === 'GET' && path === '/me') {
      const idx = reqIndex++;
      const entry = ensure(idx + 1);
      entry.signal = opts?.signal;
      const promise = origRequest(method, path, opts);
      promise.then(
        () => entry.settled.resolve(),
        () => entry.settled.resolve(),
      );
      return promise;
    }
    return origRequest(method, path, opts);
  });

  server.use(
    mswHttp.get('*/api/v1/me', async () => {
      const idx = mswIndex++;
      const entry = ensure(idx + 1);
      entry.started.resolve();
      if (idx === 0 && initialResponse) {
        return initialResponse();
      }
      return entry.response.promise;
    }),
  );

  async function settleEntry(callNumber: number, resp: Response) {
    const entry = ensure(callNumber);
    entry.response.resolve(resp);
    await entry.settled.promise;
    await flushTurn();
  }

  function releaseAll() {
    for (const entry of entries) {
      entry.response.resolve(HttpResponse.json(makeMe()));
    }
  }

  return {
    entries,
    requestSpy,
    getCount: () =>
      requestSpy.mock.calls.filter(([method, path]) => method === 'GET' && path === '/me').length,
    ensure,
    settleEntry,
    releaseAll,
  };
}

function getCoverEl(): HTMLElement {
  const el = document.body.querySelector<HTMLElement>(':scope > .vpm-restore-cover');
  expect(el).not.toBeNull();
  return el!;
}

function querySpinnerInCover(): HTMLElement | null {
  return getCoverEl().querySelector<HTMLElement>('[data-testid="restore-cover-spinner"]');
}

function DraftForm({ withModal = false }: { withModal?: boolean }) {
  const [draft, setDraft] = useState('');
  return (
    <div data-testid="app-content">
      <input aria-label="draft-input" value={draft} onChange={(e) => setDraft(e.target.value)} />
      {withModal && (
        <Modal opened onClose={() => {}} title="Dialog">
          <div data-testid="modal-body">Modal content</div>
        </Modal>
      )}
    </div>
  );
}

// Mô phỏng đúng điều kiện gỡ cây của ProtectedShell (router.tsx:315-321)
function ProtectedDraftScreen({ withModal = false }: { withModal?: boolean }) {
  const session = useSession();
  if (
    session.status === 'loading' ||
    session.isLoggingOut ||
    session.isRevalidating ||
    session.status === 'anonymous' ||
    !session.me
  ) {
    return <div data-testid="shell-loading">loading</div>;
  }
  return <DraftForm key={session.scopeSeq} withModal={withModal} />;
}

function getAttachedDraftInput(): HTMLInputElement {
  const el = screen.getByLabelText<HTMLInputElement>('draft-input');
  expect(el.isConnected).toBe(true);
  return el;
}

function renderAuthHarness(opts?: { isConfirmed?: () => boolean }) {
  let sessionRef: ReturnType<typeof useSession> | null = null;
  let unverifiedRender = false;

  function AuthContent({
    userId,
    perms,
    initialTag,
  }: {
    userId: number;
    perms: string[];
    initialTag: string;
  }) {
    const [draft, setDraft] = useState(initialTag);
    return (
      <div data-testid="auth-screen">
        <span data-testid="auth-id">{`ID:${userId}`}</span>
        <span data-testid="auth-perms">{perms.join(',')}</span>
        <span data-testid="auth-draft-text">{draft}</span>
        <input
          aria-label="session-draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </div>
    );
  }

  function Shell() {
    const session = useSession();
    const showsAuth =
      session.status === 'authenticated' &&
      !session.isLoggingOut &&
      !session.isRevalidating &&
      session.me !== null;

    // Kiểm đồng bộ ngay mỗi lần dựng (cả trước và sau useLayoutEffect bỏ che của SessionProvider).
    useLayoutEffect(() => {
      if (showsAuth && !isCoverActive() && opts?.isConfirmed && !opts.isConfirmed()) {
        unverifiedRender = true;
      }
    });

    useEffect(() => {
      sessionRef = session;
      if (showsAuth && !isCoverActive() && opts?.isConfirmed && !opts.isConfirmed()) {
        unverifiedRender = true;
      }
    });

    if (session.status === 'anonymous') {
      return <div data-testid="anon-screen">LOGIN_SCREEN</div>;
    }
    if (!showsAuth || !session.me) {
      return <div data-testid="loading-screen">LOADING</div>;
    }
    return (
      <AuthContent
        key={session.scopeSeq}
        userId={session.me.id}
        perms={session.me.permissions}
        initialTag=""
      />
    );
  }

  const view = render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <Shell />
        </SessionProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );

  return {
    view,
    getSession: () => sessionRef!,
    hasUnverifiedRender: () => unverifiedRender,
    resetUnverifiedRender: () => {
      unverifiedRender = false;
    },
  };
}

function sameMeDto(actual: MeDto | null | undefined, expected: MeDto): boolean {
  if (!actual) return false;
  return (
    actual.id === expected.id &&
    actual.username === expected.username &&
    actual.full_name === expected.full_name &&
    actual.email === expected.email &&
    actual.phone === expected.phone &&
    actual.locale === expected.locale &&
    actual.must_change_password === expected.must_change_password &&
    actual.team_id === expected.team_id &&
    actual.csrf_token === expected.csrf_token &&
    actual.stations.all === expected.stations.all &&
    JSON.stringify(actual.stations.ids) === JSON.stringify(expected.stations.ids) &&
    JSON.stringify(actual.roles) === JSON.stringify(expected.roles) &&
    JSON.stringify(actual.permissions) === JSON.stringify(expected.permissions)
  );
}

function assertMeEqual(session: ReturnType<typeof useSession>, expected: MeDto) {
  expectSafe(session.status === 'authenticated', 'Trạng thái phiên phải là authenticated');
  expectSafe(sameMeDto(session.me, expected), 'Toàn bộ trường MeDto phải khớp kỳ vọng');
  expect(screen.getByTestId('auth-id').textContent).toBe(`ID:${expected.id}`);
  expect(screen.getByTestId('auth-perms').textContent).toBe(expected.permissions.join(','));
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
  it('ẩn gốc ứng dụng và hộp thoại Mantine ngay đồng bộ, màn che hiển thị vòng xoay, ô nhập giữ chữ và gỡ khi unmount', async () => {
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())));

    const rootDiv = document.createElement('div');
    rootDiv.id = 'root';
    document.body.appendChild(rootDiv);
    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <ProtectedDraftScreen withModal />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
      { container: rootDiv },
    );

    await waitFor(() => expect(screen.getByTestId('app-content')).toBeTruthy());
    const initialInput = getAttachedDraftInput();
    fireEvent.change(initialInput, { target: { value: 'ban-nhap-dang-go' } });
    expect(getAttachedDraftInput().value).toBe('ban-nhap-dang-go');

    const coverEl = getCoverEl();
    expect(getComputedStyle(coverEl).display).toBe('none');

    const modalEl = screen.getByTestId('modal-body');
    expect(getComputedStyle(view.container).visibility).not.toBe('hidden');
    expect(getComputedStyle(modalEl).visibility).not.toBe('hidden');

    // Phát pagehide KHÔNG qua act để xác nhận che đồng bộ ngay trong cùng nhịp
    dispatchPageHide(false);

    expect(isCoverActive()).toBe(true);
    expect(getComputedStyle(view.container).visibility).toBe('hidden');
    expect(getComputedStyle(modalEl).visibility).toBe('hidden');
    expect(getComputedStyle(coverEl).display).not.toBe('none');
    expect(getComputedStyle(coverEl).visibility).toBe('visible');
    expect(querySpinnerInCover()).not.toBeNull();
    const afterHideInput = getAttachedDraftInput();
    expect(afterHideInput).toBe(initialInput);
    expect(afterHideInput.value).toBe('ban-nhap-dang-go');

    // Gỡ SessionProvider phải xóa thuộc tính che và ngừng nghe pagehide
    view.unmount();
    rootDiv.remove();
    expect(isCoverActive()).toBe(false);
    dispatchPageHide(true);
    expect(isCoverActive()).toBe(false);
  });
});

describe('T11-09: visibilitychange và pageshow chỉ hỏi đúng một GET /me, bỏ qua mốc 60 giây', () => {
  it('ở 5 giây và 65 giây: GET xong sau hoặc trước pageshow đều đúng 1 GET; hidden và pageshow(false) không GET; chỉ visibilitychange và pageshow(true) đứng riêng đều hoạt động và giữ ô nhập đang gắn', async () => {
    const baseTime = 1_800_000_000_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(baseTime);

    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    try {
      render(
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <ProtectedDraftScreen />
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>,
      );

      await waitFor(() => expect(screen.getByLabelText('draft-input')).toBeTruthy());
      const initialInput = getAttachedDraftInput();
      fireEvent.change(initialInput, { target: { value: 'giu-nguyen-5s-65s' } });
      expect(queue.getCount()).toBe(1);

      const assertDraftKept = () => {
        const currentInput = getAttachedDraftInput();
        expect(currentInput).toBe(initialInput);
        expect(currentInput.value).toBe('giu-nguyen-5s-65s');
      };

      // 1. Ở 5 giây: GET xong SAU pageshow -> đúng 1 GET
      vi.setSystemTime(baseTime + 5_000);
      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchVisibility('visible');
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);
      await get2.started.promise;
      expect(queue.getCount()).toBe(2);

      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(2);
      assertDraftKept();

      // 2. Ở 5 giây: GET xong TRƯỚC pageshow -> pageshow đến sau KHÔNG phát GET thứ hai
      vi.setSystemTime(baseTime + 10_000);
      const get3 = queue.ensure(3);
      act(() => {
        dispatchPageHide(true);
        dispatchVisibility('visible');
      });
      await get3.started.promise;
      expect(queue.getCount()).toBe(3);

      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));

      act(() => {
        dispatchPageShow(true);
      });
      await act(async () => {
        await flushTurn();
      });
      expect(isCoverActive()).toBe(false);
      expect(queue.getCount()).toBe(3);
      assertDraftKept();

      // 3. Ở 65 giây: GET xong SAU pageshow -> đúng 1 GET
      vi.setSystemTime(baseTime + 75_000);
      const get4 = queue.ensure(4);
      act(() => {
        dispatchPageHide(true);
        dispatchVisibility('visible');
        dispatchPageShow(true);
      });
      await get4.started.promise;
      expect(queue.getCount()).toBe(4);
      await act(async () => {
        await queue.settleEntry(4, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(4);
      assertDraftKept();

      // 4. Ở 65 giây: GET xong TRƯỚC pageshow -> pageshow đến sau KHÔNG phát GET thứ hai
      vi.setSystemTime(baseTime + 140_000);
      const get5 = queue.ensure(5);
      act(() => {
        dispatchPageHide(true);
        dispatchVisibility('visible');
      });
      await get5.started.promise;
      await act(async () => {
        await queue.settleEntry(5, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));

      act(() => {
        dispatchPageShow(true);
      });
      await act(async () => {
        await flushTurn();
      });
      expect(isCoverActive()).toBe(false);
      expect(queue.getCount()).toBe(5);
      assertDraftKept();

      // 5. visibilitychange('hidden') và pageshow(false) KHÔNG phát GET
      vi.setSystemTime(baseTime + 205_000);
      act(() => {
        dispatchVisibility('hidden');
        dispatchPageShow(false);
      });
      expect(isCoverActive()).toBe(false);
      expect(queue.getCount()).toBe(5);

      // Đang che mà nhận visibilitychange('hidden') hoặc pageshow(false) -> vẫn che, KHÔNG phát GET
      act(() => {
        dispatchPageHide(true);
        dispatchVisibility('hidden');
        dispatchPageShow(false);
      });
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(5);

      // 6. Chỉ có visibilitychange('visible') (không pageshow) -> hỏi và bỏ che
      const get6 = queue.ensure(6);
      act(() => {
        dispatchVisibility('visible');
      });
      await get6.started.promise;
      await act(async () => {
        await queue.settleEntry(6, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(6);
      assertDraftKept();

      // Tiêu thụ pageshow khớp với pagehide ở bước 5 -> không phát GET thứ hai
      act(() => {
        dispatchPageShow(true);
      });
      expect(queue.getCount()).toBe(6);

      // 7. pageshow(true) đứng riêng (không có pagehide trước) -> vẫn che và hỏi 1 GET
      vi.setSystemTime(baseTime + 210_000);
      const get7 = queue.ensure(7);
      act(() => {
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);
      await get7.started.promise;
      expect(queue.getCount()).toBe(7);
      await act(async () => {
        await queue.settleEntry(7, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(7);
      assertDraftKept();
    } finally {
      queue.releaseAll();
    }
  });
});

describe('T11-10: đổi phiên, 401, BroadcastChannel, đăng xuất, clearScope, replaceSession, anonymous lỗi mạng', () => {
  it.each([
    ['chỉ khác id', makeMe({ id: 21 })],
    ['chỉ khác csrf_token', makeMe({ csrf_token: 'csrf-restore-2' })],
    ['chỉ khác quyền', makeMe({ permissions: ['customer.view'] })],
  ])(
    'bỏ che sau khi dựng màn mới, tăng scopeSeq từ 0 lên đúng 1 và không lộ nội dung cũ khi %s',
    async (_label, nextMe) => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;
      expect(getSession().scopeSeq).toBe(0);
      fireEvent.change(screen.getByLabelText('session-draft'), {
        target: { value: 'OLD_SESSION_DRAFT' },
      });
      expect(screen.getByTestId('auth-draft-text').textContent).toBe('OLD_SESSION_DRAFT');

      const cancelStarted = createDeferred<void>();
      const cancelGate = createDeferred<void>();
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        cancelStarted.resolve();
        await cancelGate.promise;
        await origCancel(...args);
      });

      const leak = watchDomLeak('OLD_SESSION_DRAFT');
      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        expect(isCoverActive()).toBe(true);
        await get2.started.promise;

        await act(async () => {
          get2.response.resolve(HttpResponse.json(nextMe));
          await cancelStarted.promise;
        });
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          cancelGate.resolve();
          await get2.settled.promise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(getSession().scopeSeq).toBe(1);
        assertMeEqual(getSession(), nextMe);
        expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        cancelGate.resolve();
        queue.releaseAll();
        leak.disconnect();
      }
    },
  );

  it('GET /me trả 401 khi dựng lại -> về anonymous, bỏ che, không lộ nội dung cũ', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
    fireEvent.change(screen.getByLabelText('session-draft'), {
      target: { value: 'OLD_SESSION_DRAFT' },
    });

    const leak = watchDomLeak('OLD_SESSION_DRAFT');
    try {
      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;

      await act(async () => {
        await queue.settleEntry(
          2,
          HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
        );
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      leak.checkNow();
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expectSafe(getSession().status === 'anonymous', 'Phiên phải chuyển về anonymous');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      queue.releaseAll();
      leak.disconnect();
    }
  });

  it.each(['login', 'switch', 'logout'] as const)(
    'tab khác phát %s khi đang hỏi -> hủy GET cũ, tăng scopeSeq lên 1, chờ GET mới quyết định, không lộ nội dung cũ',
    async (eventType) => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
      const nextUser = makeMe({ id: 23, permissions: ['user.manage'], full_name: 'Other Tab' });

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;
      expect(getSession().scopeSeq).toBe(0);
      fireEvent.change(screen.getByLabelText('session-draft'), {
        target: { value: 'OLD_SESSION_DRAFT' },
      });

      const leak = watchDomLeak('OLD_SESSION_DRAFT');
      const otherTab = new BroadcastChannel('vpm-session');
      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;
        expect(queue.getCount()).toBe(2);

        const get3 = queue.ensure(3);
        act(() => {
          otherTab.postMessage({ type: eventType });
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(get2.signal?.aborted).toBe(true);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(makeMe()));
        });
        expect(isCoverActive()).toBe(true);

        const nextResp =
          eventType === 'logout'
            ? HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Out' }, { status: 401 })
            : HttpResponse.json(nextUser);
        await act(async () => {
          await queue.settleEntry(3, nextResp);
        });

        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(getSession().scopeSeq).toBe(1);
        expect(queue.getCount()).toBe(3);
        if (eventType === 'logout') {
          expect(screen.getByTestId('anon-screen')).toBeTruthy();
          expectSafe(getSession().status === 'anonymous', 'Phải về anonymous');
        } else {
          assertMeEqual(getSession(), nextUser);
          expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
        }
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        queue.releaseAll();
        otherTab.close();
        leak.disconnect();
      }
    },
  );

  it('HTTP bỏ qua tín hiệu hủy và trả 200 muộn cho GET cũ -> drain thật sự nhận 200 muộn vẫn bỏ qua, không bỏ che sớm và không quay về người cũ (M4)', async () => {
    const bootUser = makeMe();
    const freshUser = makeMe({ id: 24, full_name: 'Fresh After Late 200' });
    const late200Deferred = createDeferred<MeDto>();
    const late200Started = createDeferred<void>();
    const freshStarted = createDeferred<void>();
    const freshDeferred = createDeferred<MeDto>();

    const origRequest = http.request.bind(http);
    let meCall = 0;
    let lateSignal: AbortSignal | undefined;
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (method === 'GET' && path === '/me') {
        meCall += 1;
        if (meCall === 1) {
          return Promise.resolve(bootUser as never);
        }
        if (meCall === 2) {
          lateSignal = opts?.signal;
          late200Started.resolve();
          // Cố tình bỏ qua opts.signal để mô phỏng lớp HTTP trả 200 muộn dù đã abort
          return late200Deferred.promise;
        }
        if (meCall === 3) {
          freshStarted.resolve();
          return freshDeferred.promise;
        }
      }
      return origRequest(method, path, opts);
    });

    let confirmed = true;
    const { getSession, hasUnverifiedRender } = renderAuthHarness({
      isConfirmed: () => confirmed,
    });
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
    expect(getSession().scopeSeq).toBe(0);
    fireEvent.change(screen.getByLabelText('session-draft'), {
      target: { value: 'OLD_SESSION_DRAFT' },
    });

    const leak = watchDomLeak('OLD_SESSION_DRAFT');
    const otherTab = new BroadcastChannel('vpm-session');
    try {
      confirmed = false;
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await late200Started.promise;
      expect(meCall).toBe(2);

      act(() => {
        otherTab.postMessage({ type: 'switch' });
      });
      await freshStarted.promise;
      expect(meCall).toBe(3);
      expect(lateSignal?.aborted).toBe(true);

      // Trả 200 muộn cho GET #2 và chờ chính chuỗi await của drain nhận được giá trị đó
      await act(async () => {
        late200Deferred.resolve(bootUser);
        await late200Deferred.promise;
        await flushTurn();
      });
      expect(isCoverActive()).toBe(true);
      expect(meCall).toBe(3);
      expect(hasUnverifiedRender()).toBe(false);

      confirmed = true;
      await act(async () => {
        freshDeferred.resolve(freshUser);
        await freshDeferred.promise;
        await flushTurn();
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(meCall).toBe(3);
      expect(getSession().scopeSeq).toBe(1);
      assertMeEqual(getSession(), freshUser);
      expect(hasUnverifiedRender()).toBe(false);
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      late200Deferred.resolve(bootUser);
      freshDeferred.resolve(freshUser);
      otherTab.close();
      leak.disconnect();
    }
  });

  it('truy vấn khác nhận 401 trước khi lượt hỏi dựng lại về -> hủy GET cũ, về anonymous, không lộ nội dung cũ', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
    server.use(
      mswHttp.get('*/api/v1/other-endpoint', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
    expect(getSession().scopeSeq).toBe(0);
    fireEvent.change(screen.getByLabelText('session-draft'), {
      target: { value: 'OLD_SESSION_DRAFT' },
    });

    const leak = watchDomLeak('OLD_SESSION_DRAFT');
    try {
      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;

      await expect(http.request('GET', '/other-endpoint')).rejects.toBeInstanceOf(ApiRequestError);
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(get2.signal?.aborted).toBe(true);

      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      leak.checkNow();
      expect(getSession().scopeSeq).toBe(1);
      expect(queue.getCount()).toBe(2);
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      queue.releaseAll();
      leak.disconnect();
    }
  });

  it('đang đăng xuất mà lệnh đăng xuất không bao giờ về, /me trả 401 -> về anonymous (logout), phát logout qua kênh thứ hai, đúng tổng số GET, bỏ che, không lộ nội dung cũ', async () => {
    const neverLogout = createDeferred<void>();
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
    server.use(
      mswHttp.post('*/api/v1/auth/logout', async () => {
        await neverLogout.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
    expect(getSession().scopeSeq).toBe(0);
    fireEvent.change(screen.getByLabelText('session-draft'), {
      target: { value: 'OLD_SESSION_DRAFT' },
    });

    const broadcastTypes: string[] = [];
    const listenerTab = new BroadcastChannel('vpm-session');
    listenerTab.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type) broadcastTypes.push(event.data.type);
    });

    const leak = watchDomLeak('OLD_SESSION_DRAFT');
    try {
      act(() => {
        void getSession().signOut();
      });
      await waitFor(() => expect(getSession().isLoggingOut).toBe(true));

      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;

      await act(async () => {
        await queue.settleEntry(
          2,
          HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Logged out' }, { status: 401 }),
        );
      });

      await waitFor(() => expect(isCoverActive()).toBe(false));
      leak.checkNow();
      expect(queue.getCount()).toBe(2);
      expect(getSession().scopeSeq).toBe(1);
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(getSession().endReason).toBe('logout');
      await waitFor(() => expect(broadcastTypes).toEqual(['logout']));
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      neverLogout.resolve();
      queue.releaseAll();
      listenerTab.close();
      leak.disconnect();
    }
  });

  it('đang dọn phạm vi trong reset lúc dựng lại -> không phát GET khi đang dọn, chờ reset xong rồi phát đúng 1 GET, tăng scopeSeq lên 1 và bỏ che', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
    const nextUser = makeMe({ id: 31, full_name: 'After Reset' });

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
    expect(getSession().scopeSeq).toBe(0);
    fireEvent.change(screen.getByLabelText('session-draft'), {
      target: { value: 'OLD_SESSION_DRAFT' },
    });

    const cancelGate = createDeferred<void>();
    const cancelStarted = createDeferred<void>();
    const origCancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      cancelStarted.resolve();
      await cancelGate.promise;
      await origCancel(...args);
    });

    const leak = watchDomLeak('OLD_SESSION_DRAFT');
    const otherTab = new BroadcastChannel('vpm-session');
    try {
      act(() => {
        otherTab.postMessage({ type: 'switch' });
      });
      await cancelStarted.promise;

      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(1);

      const get2 = queue.ensure(2);
      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await get2.started.promise;
      expect(queue.getCount()).toBe(2);
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(nextUser));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      leak.checkNow();
      expect(queue.getCount()).toBe(2);
      expect(getSession().scopeSeq).toBe(1);
      assertMeEqual(getSession(), nextUser);
      expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      cancelGate.resolve();
      queue.releaseAll();
      otherTab.close();
      leak.disconnect();
    }
  });

  it.each([
    [
      'khác người',
      makeMe({ id: 41, full_name: 'Replaced User 41' }),
      makeMe({ id: 41, full_name: 'Confirmed User 41 From GET' }),
    ],
    [
      'đổi phạm vi cùng người',
      makeMe({ permissions: ['equipment.view'], full_name: 'Replaced Same User' }),
      makeMe({ permissions: ['equipment.view'], full_name: 'Confirmed Same User From GET' }),
    ],
  ])(
    'replaceSession chạy khi GET dựng lại còn trên mạng (%s) -> GET cũ không bỏ che, GET mới trả dữ liệu phân biệt quyết định và tăng scopeSeq lên 1',
    async (_label, replacedMe, confirmedMe) => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;
      expect(getSession().scopeSeq).toBe(0);
      fireEvent.change(screen.getByLabelText('session-draft'), {
        target: { value: 'OLD_SESSION_DRAFT' },
      });

      const leak = watchDomLeak('OLD_SESSION_DRAFT');
      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;
        expect(queue.getCount()).toBe(2);

        const get3 = queue.ensure(3);
        act(() => {
          getSession().replaceSession(replacedMe);
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(get2.signal?.aborted).toBe(true);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(makeMe()));
        });
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedMe));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);
        assertMeEqual(getSession(), confirmedMe);
        expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        queue.releaseAll();
        leak.disconnect();
      }
    },
  );

  it.each([
    [
      'đổi phạm vi cùng người',
      makeMe({ permissions: ['equipment.view'], full_name: 'Replaced Scope' }),
      makeMe({ permissions: ['equipment.view'], full_name: 'Confirmed Scope From GET' }),
    ],
    [
      'khác người',
      makeMe({ id: 43, full_name: 'Replaced User 43' }),
      makeMe({ id: 43, full_name: 'Confirmed User 43 From GET' }),
    ],
  ])(
    'replaceSession chạy khi GET dựng lại đã về và apply đang chờ clearScope (%s) -> luôn bỏ che sau GET mới trả dữ liệu phân biệt, tăng scopeSeq lên 1',
    async (_label, replacedMe, confirmedMe) => {
      const scopeOne = makeMe({ permissions: ['customer.view'] });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;
      expect(getSession().scopeSeq).toBe(0);
      fireEvent.change(screen.getByLabelText('session-draft'), {
        target: { value: 'OLD_SESSION_DRAFT' },
      });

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

      const leak = watchDomLeak('OLD_SESSION_DRAFT');
      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;
        get2.response.resolve(HttpResponse.json(scopeOne));
        await firstCancelStarted.promise;

        act(() => {
          getSession().replaceSession(replacedMe);
        });
        await secondCancelStarted.promise;

        const get3 = queue.ensure(3);
        await act(async () => {
          secondCancelGate.resolve();
          await secondCancelGate.promise;
        });
        await act(async () => {
          firstCancelGate.resolve();
          await firstCancelGate.promise;
        });

        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedMe));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);
        assertMeEqual(getSession(), confirmedMe);
        expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        firstCancelGate.resolve();
        secondCancelGate.resolve();
        queue.releaseAll();
        leak.disconnect();
      }
    },
  );

  it('anonymous có lượt dò đang chạy mà mất mạng -> hủy GET cũ, bắt đầu GET mới, lỗi mạng thì bỏ che', async () => {
    const queue = setupMeQueue(() =>
      HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
    );

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
    expect(queue.getCount()).toBe(1);

    try {
      const get2 = queue.ensure(2);
      let refreshPromise!: Promise<MeDto | null>;
      act(() => {
        refreshPromise = getSession().refreshSession();
      });
      await get2.started.promise;
      expect(queue.getCount()).toBe(2);

      const get3 = queue.ensure(3);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get3.started.promise;
      expect(queue.getCount()).toBe(3);
      expect(get2.signal?.aborted).toBe(true);
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(3, HttpResponse.error());
        await refreshPromise.catch(() => null);
      });

      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(3);
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expectSafe(getSession().status === 'anonymous', 'Phải ở lại anonymous sau lỗi mạng');
    } finally {
      queue.releaseAll();
    }
  });
});

describe('T11-11: lỗi mạng/500 khi dựng lại (tài khoản thường và phải đổi mật khẩu), thử lại đạt, và lỗi khi loading', () => {
  it.each([false, true])(
    'mất mạng và 500 (must_change_password=%s) -> vẫn che, hiện câu lỗi vi/en không có vòng xoay, lúc thử lại có vòng xoay và câu tiếng Anh, thử lại đạt giữ đúng ô nhập đang gắn',
    async (mustChangePassword) => {
      const baseUser = makeMe({ must_change_password: mustChangePassword });
      const queue = setupMeQueue(() => HttpResponse.json(baseUser));

      try {
        render(
          <MantineProvider theme={vpmTheme}>
            <QueryClientProvider client={queryClient}>
              <SessionProvider>
                <ProtectedDraftScreen />
              </SessionProvider>
            </QueryClientProvider>
          </MantineProvider>,
        );

        await waitFor(() => expect(screen.getByLabelText('draft-input')).toBeTruthy());
        const initialInput = getAttachedDraftInput();
        fireEvent.change(initialInput, { target: { value: 'giu-chu-sau-loi' } });

        // Lần 1: mất mạng -> trong lúc chờ có vòng xoay, lỗi thì không có vòng xoay và hiện câu lỗi UNKNOWN (vi)
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(querySpinnerInCover()).not.toBeNull();
        expect(screen.getByText('Đang kiểm tra phiên đăng nhập…')).toBeTruthy();

        await act(async () => {
          await queue.settleEntry(2, HttpResponse.error());
        });
        await waitFor(() =>
          expect(screen.getByText('Đã xảy ra lỗi không xác định. Vui lòng thử lại.')).toBeTruthy(),
        );
        expect(isCoverActive()).toBe(true);
        expect(querySpinnerInCover()).toBeNull();
        expect(screen.queryByText('Không thể kết nối máy chủ')).toBeNull();
        const retryBtn = screen.getByRole('button', { name: 'Thử lại' });
        expect(retryBtn.className).toContain('vpm-touch-control');

        // Đổi sang tiếng Anh -> hiện câu lỗi tiếng Anh và nút Retry
        await act(async () => {
          await i18n.changeLanguage('en');
        });
        expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeTruthy();
        expect(querySpinnerInCover()).toBeNull();
        const retryBtnEn = screen.getByRole('button', { name: 'Retry' });

        // Lần 2: bấm Thử lại -> trong lúc chờ có vòng xoay + câu tiếng Anh; gặp 500 INTERNAL_ERROR -> ẩn vòng xoay
        const get3 = queue.ensure(3);
        act(() => {
          retryBtnEn.click();
        });
        await get3.started.promise;
        expect(querySpinnerInCover()).not.toBeNull();
        expect(screen.getByText('Checking your session…')).toBeTruthy();

        await act(async () => {
          await queue.settleEntry(
            3,
            HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Server error' }, { status: 500 }),
          );
        });
        await waitFor(() =>
          expect(
            screen.getByText('The server encountered an error. Please try again later.'),
          ).toBeTruthy(),
        );
        expect(isCoverActive()).toBe(true);
        expect(querySpinnerInCover()).toBeNull();

        // Lần 3: bấm Thử lại -> mã lỗi lạ -> lùi về errors:UNKNOWN (en)
        const get4 = queue.ensure(4);
        act(() => {
          screen.getByRole('button', { name: 'Retry' }).click();
        });
        await get4.started.promise;
        expect(querySpinnerInCover()).not.toBeNull();
        await act(async () => {
          await queue.settleEntry(
            4,
            HttpResponse.json(
              { code: 'UNMAPPED_RESTORE_CODE', message: 'Unknown' },
              { status: 503 },
            ),
          );
        });
        await waitFor(() =>
          expect(screen.getByText('An unexpected error occurred. Please try again.')).toBeTruthy(),
        );
        expect(isCoverActive()).toBe(true);
        expect(querySpinnerInCover()).toBeNull();

        // Lần 4: bấm Thử lại -> đạt -> bỏ che và giữ đúng ô nhập đang gắn trên DOM
        const get5 = queue.ensure(5);
        act(() => {
          screen.getByRole('button', { name: 'Retry' }).click();
        });
        await get5.started.promise;
        expect(querySpinnerInCover()).not.toBeNull();
        await act(async () => {
          await queue.settleEntry(5, HttpResponse.json(baseUser));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        const afterRetryInput = getAttachedDraftInput();
        expect(afterRetryInput).toBe(initialInput);
        expect(afterRetryInput.value).toBe('giu-chu-sau-loi');
      } finally {
        queue.releaseAll();
      }
    },
  );

  it('lỗi khi đang loading -> đợi GET boot thật sự bắt đầu, hủy GET boot, GET mới lỗi 500 thì hiện màn lỗi khởi động và bỏ che', async () => {
    const queue = setupMeQueue();
    const get1 = queue.ensure(1);
    const get2 = queue.ensure(2);

    try {
      render(
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <div data-testid="child">Child</div>
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>,
      );

      await get1.started.promise;
      expect(queue.getCount()).toBe(1);

      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      expect(isCoverActive()).toBe(true);
      await get2.started.promise;
      expect(queue.getCount()).toBe(2);
      expect(get1.signal?.aborted).toBe(true);

      await act(async () => {
        await queue.settleEntry(1, HttpResponse.json(makeMe()));
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(
          2,
          HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 }),
        );
      });

      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

      const coverEl = getCoverEl();
      dispatchPageHide(true);
      expect(isCoverActive()).toBe(true);
      expect(getComputedStyle(coverEl).display).not.toBe('none');
      expect(getComputedStyle(coverEl).visibility).toBe('visible');
    } finally {
      queue.releaseAll();
    }
  });
});

describe('T11-12: che lần hai, GET trước pageshow, xóa lỗi cũ, vòng xoay, và clearScope xen kẽ pagehide/pageshow', () => {
  it('chỉ pagehide lần hai khi GET lần một đang chạy -> GET lần một và GET trước pageshow đều vẫn che -> đi tiếp tới pageshow lần hai mới bỏ che', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="status">{session.status}</div>;
    }

    try {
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
      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;

      act(() => {
        dispatchPageHide(true);
      });

      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      expect(isCoverActive()).toBe(true);

      // 2. GET bắt đầu SAU pagehide #2 mà TRƯỚC pageshow #2 về đạt -> VẪN CHE và không tự gọi thêm GET trước pageshow
      const get3 = queue.ensure(3);
      let preShowPromise!: Promise<MeDto | null>;
      act(() => {
        preShowPromise = sessionRef!.refreshSession();
      });
      await get3.started.promise;
      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(makeMe()));
        await preShowPromise;
      });
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(3);

      // 3. Đi tiếp tới pageshow #2 -> hỏi đúng 1 GET mới rồi mới bỏ che
      const get4 = queue.ensure(4);
      act(() => {
        dispatchPageShow(true);
      });
      await get4.started.promise;
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(4);

      await act(async () => {
        await queue.settleEntry(4, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(4);
    } finally {
      queue.releaseAll();
    }
  });

  it('lần một lỗi rồi che lần hai -> lúc hỏi lại có vòng xoay (vi và en), không thấy câu lỗi cũ', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    try {
      render(
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <div data-testid="ok">OK</div>
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>,
      );
      await waitFor(() => expect(queue.getCount()).toBe(1));

      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;
      expect(querySpinnerInCover()).not.toBeNull();

      await act(async () => {
        await queue.settleEntry(
          2,
          HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Fail 1' }, { status: 500 }),
        );
      });
      await waitFor(() =>
        expect(screen.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy(),
      );
      expect(querySpinnerInCover()).toBeNull();

      const get3 = queue.ensure(3);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get3.started.promise;
      expect(isCoverActive()).toBe(true);
      expect(querySpinnerInCover()).not.toBeNull();
      expect(screen.getByText('Đang kiểm tra phiên đăng nhập…')).toBeTruthy();
      expect(screen.queryByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeNull();

      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expect(querySpinnerInCover()).not.toBeNull();
      expect(screen.getByText('Checking your session…')).toBeTruthy();

      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(makeMe()));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
    } finally {
      queue.releaseAll();
    }
  });

  it('GET lần một đổi phạm vi đang chờ clearScope thì có cả pagehide và pageshow lần hai -> clearScope xong mà GET lần hai chưa về vẫn che -> GET lần hai về mới bỏ che', async () => {
    const changedScope = makeMe({ permissions: ['customer.view'] });
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="ok">OK</div>
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await waitFor(() => expect(queue.getCount()).toBe(1));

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
      const get2 = queue.ensure(2);
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });
      await get2.started.promise;
      get2.response.resolve(HttpResponse.json(changedScope));
      await cancelStarted.promise;

      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });

      const get3 = queue.ensure(3);
      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await get3.started.promise;
      expect(queue.getCount()).toBe(3);
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(changedScope));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(3);
    } finally {
      cancelGate.resolve();
      queue.releaseAll();
    }
  });
});

describe('T11-13 & Cổng công bố duy nhất (M1, M2, M13, M14, A1, A3)', () => {
  async function bootIntoAuthenticatedBootError(
    queue: ReturnType<typeof setupMeQueue>,
    isConfirmed?: () => boolean,
  ) {
    server.use(
      mswHttp.get('*/api/v1/trigger-pw-lock', () =>
        HttpResponse.json(
          { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change password' },
          { status: 403 },
        ),
      ),
    );
    const harness = renderAuthHarness(isConfirmed ? { isConfirmed } : undefined);
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

    const get2 = queue.ensure(2);
    await expect(http.request('GET', '/trigger-pw-lock')).rejects.toBeInstanceOf(ApiRequestError);
    await get2.started.promise;
    await act(async () => {
      await queue.settleEntry(
        2,
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
      );
    });
    await waitFor(() => expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy());
    return harness;
  }

  it('T11-13: anonymous (không có việc chờ) -> bỏ che ngay, không gọi GET /me', async () => {
    const queue = setupMeQueue(() =>
      HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
    );

    renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
    expect(queue.getCount()).toBe(1);

    dispatchPageHide(true);
    expect(isCoverActive()).toBe(true);

    act(() => {
      dispatchPageShow(true);
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expectSafe(queue.getCount() === 1, 'Không được gọi thêm GET /me khi anonymous');
  });

  it('T11-13: màn lỗi khởi động (không có việc chờ) -> bỏ che ngay, không gọi GET /me', async () => {
    const queue = setupMeQueue(() =>
      HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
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
    expect(queue.getCount()).toBe(1);

    dispatchPageHide(true);
    expect(isCoverActive()).toBe(true);

    act(() => {
      dispatchPageShow(true);
    });

    await waitFor(() => expect(isCoverActive()).toBe(false));
    expectSafe(queue.getCount() === 1, 'Không được gọi thêm GET /me khi đang ở màn lỗi khởi động');
  });

  describe('Nguồn probe: GET đang bay và trong lúc chờ clearScope', () => {
    it.each([
      ['sau khi React bỏ che', 'after'] as const,
      ['trước khi React bỏ che', 'before'] as const,
    ])(
      'GET cũ ở màn lỗi khởi động trả cùng người / khác người / 401 / 500 (%s) đều bị bỏ, GET mới quyết định và không lộ dữ liệu cũ',
      async (_timingLabel, timing) => {
        const scenarios: Array<{
          name: string;
          staleResponse: () => Response;
          freshResponse: () => Response;
          forbiddenId: string;
          expected: 'anon' | MeDto;
        }> = [
          {
            name: 'cùng người',
            staleResponse: () => HttpResponse.json(makeMe()),
            freshResponse: () =>
              HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Revoked' }, { status: 401 }),
            forbiddenId: 'ID:10',
            expected: 'anon',
          },
          {
            name: 'khác người',
            staleResponse: () => HttpResponse.json(makeMe({ id: 77, csrf_token: 'csrf-77' })),
            freshResponse: () => HttpResponse.json(makeMe({ id: 88, csrf_token: 'csrf-88' })),
            forbiddenId: 'ID:77',
            expected: makeMe({ id: 88, csrf_token: 'csrf-88' }),
          },
          {
            name: '401',
            staleResponse: () =>
              HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Old 401' }, { status: 401 }),
            freshResponse: () => HttpResponse.json(makeMe({ id: 89, csrf_token: 'csrf-89' })),
            forbiddenId: 'LOGIN_SCREEN',
            expected: makeMe({ id: 89, csrf_token: 'csrf-89' }),
          },
          {
            name: '500',
            staleResponse: () =>
              HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Old 500' }, { status: 500 }),
            freshResponse: () => HttpResponse.json(makeMe({ id: 90, csrf_token: 'csrf-90' })),
            forbiddenId: 'ID:999',
            expected: makeMe({ id: 90, csrf_token: 'csrf-90' }),
          },
        ];

        for (const scenario of scenarios) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          let confirmed = true;
          const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
          const { view, getSession, hasUnverifiedRender } = await bootIntoAuthenticatedBootError(
            queue,
            () => confirmed,
          );
          const otherTab = new BroadcastChannel('vpm-session');
          const leak = watchDomLeak(scenario.forbiddenId);

          try {
            const get3 = queue.ensure(3);
            act(() => {
              otherTab.postMessage({ type: 'refresh' });
            });
            await get3.started.promise;
            expect(queue.getCount()).toBe(3);

            confirmed = false;
            const get4 = queue.ensure(4);
            if (timing === 'after') {
              act(() => {
                dispatchPageHide(true);
                dispatchPageShow(true);
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

              await act(async () => {
                await queue.settleEntry(3, scenario.staleResponse());
              });
            } else {
              dispatchPageHide(true);
              dispatchPageShow(true);
              // Xác nhận thuộc tính che vẫn còn trên DOM đúng lúc phản hồi cũ tới
              expect(isCoverActive()).toBe(true);
              await act(async () => {
                await queue.settleEntry(3, scenario.staleResponse());
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
            }

            await get4.started.promise;
            expect(queue.getCount(), scenario.name).toBe(4);
            expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();
            expect(hasUnverifiedRender(), scenario.name).toBe(false);
            leak.checkNow();
            expect(leak.hasLeaked(), scenario.name).toBe(false);

            confirmed = true;
            await act(async () => {
              await queue.settleEntry(4, scenario.freshResponse());
            });
            await waitFor(() => {
              if (scenario.expected === 'anon') {
                expect(screen.getByTestId('anon-screen')).toBeTruthy();
              } else {
                expect(screen.getByTestId('auth-id').textContent).toBe(
                  `ID:${scenario.expected.id}`,
                );
              }
            });
            expect(isCoverActive()).toBe(false);
            if (scenario.expected !== 'anon') {
              assertMeEqual(getSession(), scenario.expected);
            }
            expect(hasUnverifiedRender(), scenario.name).toBe(false);
            leak.checkNow();
            expect(leak.hasLeaked(), scenario.name).toBe(false);
          } finally {
            queue.releaseAll();
            otherTab.close();
            leak.disconnect();
            view.unmount();
          }
        }
      },
    );

    it('GET cũ trả lỗi 500 giữa pagehide và pageshow (trang chưa phục hồi) -> không tự gọi GET trước pageshow, pageshow mới gọi và quyết định', async () => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
      const { getSession } = await bootIntoAuthenticatedBootError(queue);
      const otherTab = new BroadcastChannel('vpm-session');

      try {
        const get3 = queue.ensure(3);
        act(() => {
          otherTab.postMessage({ type: 'refresh' });
        });
        await get3.started.promise;

        // Chỉ pagehide, CHƯA pageshow
        act(() => {
          dispatchPageHide(true);
        });
        expect(isCoverActive()).toBe(true);

        // GET #3 lỗi 500 khi trang đang bị cất -> KHÔNG được lặp gọi GET #4 trước pageshow
        await act(async () => {
          await queue.settleEntry(
            3,
            HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'While hidden' }, { status: 500 }),
          );
        });
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        // pageshow -> ở màn lỗi khởi động nên bỏ che không GET
        act(() => {
          dispatchPageShow(true);
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();
        expectSafe(getSession().status === 'authenticated', 'Vẫn giữ trạng thái lỗi khởi động');
      } finally {
        queue.releaseAll();
        otherTab.close();
      }
    });

    it.each([
      ['epoch chưa đổi (cùng người đổi phạm vi)', makeMe({ permissions: ['user.manage'] })],
      ['epoch đã đổi (khác người)', makeMe({ id: 78, csrf_token: 'csrf-stale-78' })],
    ])(
      'GET cũ ở màn lỗi khởi động đang chờ clearScope (%s) -> cổng tự bật che trước patch, GET mới xác nhận lại A giữ đúng CSRF của A (M1, M13)',
      async (_label, staleUser) => {
        const userA = makeMe();
        let capturedWriteCsrf: string | null = null;
        const queue = setupMeQueue(() => HttpResponse.json(userA));
        server.use(
          mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
            capturedWriteCsrf = request.headers.get('x-csrf-token');
            return HttpResponse.json({ ok: true });
          }),
        );

        let confirmed = true;
        const { getSession, hasUnverifiedRender } = await bootIntoAuthenticatedBootError(
          queue,
          () => confirmed,
        );
        const otherTab = new BroadcastChannel('vpm-session');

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

        const leakStale = watchDomLeak('ID:78');
        try {
          const get3 = queue.ensure(3);
          act(() => {
            otherTab.postMessage({ type: 'refresh' });
          });
          await get3.started.promise;

          get3.response.resolve(HttpResponse.json(staleUser));
          await cancelStarted.promise;

          confirmed = false;
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

          // Nhả clearScope -> cổng bật lại thuộc tính che TRƯỚC patch, phát đúng 1 GET #4
          const get4 = queue.ensure(4);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get4.started.promise;
          expect(queue.getCount()).toBe(4);
          expect(isCoverActive()).toBe(true);
          expect(hasUnverifiedRender()).toBe(false);
          leakStale.checkNow();
          expect(leakStale.hasLeaked()).toBe(false);

          // GET #4 xác nhận lại chính userA -> bỏ che và lệnh ghi kế tiếp phải gửi đúng CSRF của A
          confirmed = true;
          await act(async () => {
            await queue.settleEntry(4, HttpResponse.json(userA));
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(queue.getCount()).toBe(4);
          assertMeEqual(getSession(), userA);
          expect(hasUnverifiedRender()).toBe(false);
          expect(leakStale.hasLeaked()).toBe(false);

          await http.request('POST', '/csrf-check', { body: { ok: true } });
          expectSafe(
            capturedWriteCsrf === userA.csrf_token,
            'Header X-CSRF-Token của lệnh ghi kế tiếp phải thuộc người A sau khi GET xác nhận lại A',
          );
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          otherTab.close();
          leakStale.disconnect();
        }
      },
    );

    it('GET cũ đang chờ clearScope ở màn lỗi khởi động -> GET sau cổng trả 401 và 500 đều an toàn, không lộ dữ liệu cũ', async () => {
      for (const outcome of ['401', '500'] as const) {
        server.resetHandlers();
        queryClient.clear();
        http.setCsrfToken(null);
        delete document.documentElement.dataset.vpmCovered;
        vi.restoreAllMocks();

        let confirmed = true;
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
        const { view, getSession, hasUnverifiedRender } = await bootIntoAuthenticatedBootError(
          queue,
          () => confirmed,
        );
        const otherTab = new BroadcastChannel('vpm-session');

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

        const leak = watchDomLeak('ID:79');
        try {
          const get3 = queue.ensure(3);
          act(() => {
            otherTab.postMessage({ type: 'refresh' });
          });
          await get3.started.promise;
          get3.response.resolve(HttpResponse.json(makeMe({ id: 79, csrf_token: 'csrf-79' })));
          await cancelStarted.promise;

          confirmed = false;
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));

          const get4 = queue.ensure(4);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get4.started.promise;
          expect(isCoverActive()).toBe(true);

          if (outcome === '401') {
            await act(async () => {
              await queue.settleEntry(
                4,
                HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Revoked' }, { status: 401 }),
              );
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            expect(screen.getByTestId('anon-screen')).toBeTruthy();
            expectSafe(getSession().status === 'anonymous', '401 phải đưa về anonymous');
          } else {
            await act(async () => {
              await queue.settleEntry(
                4,
                HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
              );
            });
            await waitFor(() =>
              expect(screen.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy(),
            );
            expect(isCoverActive()).toBe(true);
            expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
          }
          expect(hasUnverifiedRender()).toBe(false);
          leak.checkNow();
          expect(leak.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          otherTab.close();
          leak.disconnect();
          view.unmount();
        }
      }
    });
  });

  describe('Nguồn login: trước khi POST về, POST giữa pagehide/pageshow, trong clearScope, che lần hai lúc GET xác nhận, và current(owner)', () => {
    it.each(['same', 'other', '401', '500'] as const)(
      'che trước khi POST về -> cổng bật che trước patch, GET xác nhận trả %s quyết định, không lộ người chưa xác nhận, đúng 1 signInSeq',
      async (outcome) => {
        const postUser = makeMe({ id: 50, csrf_token: 'csrf-post-50', full_name: 'Post User 50' });
        const freshOther = makeMe({
          id: 51,
          csrf_token: 'csrf-fresh-51',
          full_name: 'Fresh User 51',
        });

        const queue = setupMeQueue(() =>
          HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
        );
        const loginStarted = createDeferred<void>();
        const loginDeferred = createDeferred<Response>();
        server.use(
          mswHttp.post('*/api/v1/auth/login', async () => {
            loginStarted.resolve();
            return loginDeferred.promise;
          }),
        );

        let confirmed = false;
        const { getSession, hasUnverifiedRender } = renderAuthHarness({
          isConfirmed: () => confirmed,
        });
        await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
        const leakPost = watchDomLeak('ID:50');

        try {
          let signInPromise!: Promise<void>;
          act(() => {
            signInPromise = getSession().signIn({
              username: 'tester',
              password: 'test-password',
            });
          });
          await loginStarted.promise;

          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(queue.getCount()).toBe(1);

          // POST về sau khi đã bỏ che màn đăng nhập -> cổng tự bật che TRƯỚC patch và phát GET #2
          const get2 = queue.ensure(2);
          await act(async () => {
            loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            await signInPromise;
          });
          await get2.started.promise;
          expect(isCoverActive()).toBe(true);
          expect(queue.getCount()).toBe(2);
          expect(hasUnverifiedRender()).toBe(false);
          if (outcome !== 'same') {
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          }

          if (outcome === 'same') {
            confirmed = true;
            await act(async () => {
              await queue.settleEntry(2, HttpResponse.json(postUser));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), postUser);
            expect(getSession().signInSeq).toBe(1);
          } else if (outcome === 'other') {
            confirmed = true;
            await act(async () => {
              await queue.settleEntry(2, HttpResponse.json(freshOther));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), freshOther);
            expect(getSession().signInSeq).toBe(1);
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          } else if (outcome === '401') {
            await act(async () => {
              await queue.settleEntry(
                2,
                HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Revoked' }, { status: 401 }),
              );
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            expect(screen.getByTestId('anon-screen')).toBeTruthy();
            expect(getSession().endReason).toBe('expired');
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          } else {
            await act(async () => {
              await queue.settleEntry(
                2,
                HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
              );
            });
            await waitFor(() =>
              expect(screen.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy(),
            );
            expect(isCoverActive()).toBe(true);

            // Thử lại đạt -> bỏ che
            const get3 = queue.ensure(3);
            act(() => {
              screen.getByRole('button', { name: 'Thử lại' }).click();
            });
            await get3.started.promise;
            confirmed = true;
            await act(async () => {
              await queue.settleEntry(3, HttpResponse.json(freshOther));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), freshOther);
            expect(getSession().signInSeq).toBe(1);
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          }
          expect(hasUnverifiedRender()).toBe(false);
        } finally {
          loginDeferred.resolve(HttpResponse.json({ user: postUser }));
          queue.releaseAll();
          leakPost.disconnect();
        }
      },
    );

    it.each([
      ['POST về TRƯỚC pageshow', 'beforeShow'] as const,
      ['POST về SAU pageshow', 'afterShow'] as const,
    ])(
      'POST gửi giữa pagehide và pageshow (%s) -> không dựng không che, GET sau pageshow quyết định (khác người / 401)',
      async (_label, timing) => {
        const postUser = makeMe({ id: 52, csrf_token: 'csrf-post-52' });
        const freshUser = makeMe({ id: 54, csrf_token: 'csrf-fresh-54' });

        for (const outcome of ['other', '401'] as const) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          const queue = setupMeQueue(() =>
            HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
          );
          const loginStarted = createDeferred<void>();
          const loginDeferred = createDeferred<Response>();
          server.use(
            mswHttp.post('*/api/v1/auth/login', async () => {
              loginStarted.resolve();
              return loginDeferred.promise;
            }),
          );

          let confirmed = false;
          const { view, getSession, hasUnverifiedRender } = renderAuthHarness({
            isConfirmed: () => confirmed,
          });
          await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
          const leakPost = watchDomLeak('ID:52');

          try {
            // pagehide trước -> trang đang che (coverSeq=1, restoredSeq=0) -> gửi POST
            act(() => {
              dispatchPageHide(true);
            });
            expect(isCoverActive()).toBe(true);

            let signInPromise!: Promise<void>;
            act(() => {
              signInPromise = getSession().signIn({
                username: 'tester',
                password: 'test-password',
              });
            });
            await loginStarted.promise;

            const get2 = queue.ensure(2);
            if (timing === 'beforeShow') {
              await act(async () => {
                loginDeferred.resolve(HttpResponse.json({ user: postUser }));
                await signInPromise;
              });
              // Trang chưa phục hồi -> vẫn che, chưa gọi GET
              expect(isCoverActive()).toBe(true);
              expect(queue.getCount()).toBe(1);

              act(() => {
                dispatchPageShow(true);
              });
            } else {
              act(() => {
                dispatchPageShow(true);
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              await act(async () => {
                loginDeferred.resolve(HttpResponse.json({ user: postUser }));
                await signInPromise;
              });
            }

            await get2.started.promise;
            expect(isCoverActive()).toBe(true);
            expect(queue.getCount()).toBe(2);
            expect(hasUnverifiedRender()).toBe(false);

            if (outcome === 'other') {
              confirmed = true;
              await act(async () => {
                await queue.settleEntry(2, HttpResponse.json(freshUser));
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              assertMeEqual(getSession(), freshUser);
              expect(getSession().signInSeq).toBe(1);
            } else {
              await act(async () => {
                await queue.settleEntry(
                  2,
                  HttpResponse.json(
                    { code: 'UNAUTHENTICATED', message: 'Revoked' },
                    { status: 401 },
                  ),
                );
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(screen.getByTestId('anon-screen')).toBeTruthy();
            }
            expect(hasUnverifiedRender()).toBe(false);
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          } finally {
            loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            queue.releaseAll();
            leakPost.disconnect();
            view.unmount();
          }
        }
      },
    );

    it('che trong lúc chờ clearScope của login (đã có phiên A ở màn lỗi khởi động -> đăng nhập B) -> cổng bật che trước patch, GET mới quyết định (401 và người khác) (A1)', async () => {
      const loginB = makeMe({ id: 55, csrf_token: 'csrf-login-55', full_name: 'Login B' });
      const freshC = makeMe({ id: 56, csrf_token: 'csrf-fresh-56', full_name: 'Fresh C' });

      for (const outcome of ['401', 'other'] as const) {
        server.resetHandlers();
        queryClient.clear();
        http.setCsrfToken(null);
        delete document.documentElement.dataset.vpmCovered;
        vi.restoreAllMocks();

        let confirmed = true;
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
        server.use(mswHttp.post('*/api/v1/auth/login', () => HttpResponse.json({ user: loginB })));

        const { view, getSession, hasUnverifiedRender } = await bootIntoAuthenticatedBootError(
          queue,
          () => confirmed,
        );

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

        const leakB = watchDomLeak('ID:55');
        try {
          let signInPromise!: Promise<void>;
          act(() => {
            signInPromise = getSession().signIn({
              username: 'tester',
              password: 'test-password',
            });
          });
          await cancelStarted.promise;

          // Đang dừng trong clearScope của login B thì pagehide + pageshow -> màn lỗi khởi động bỏ che
          confirmed = false;
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));

          // Nhả clearScope -> cổng phải tự bật che TRƯỚC patch và phát GET #3
          const get3 = queue.ensure(3);
          await act(async () => {
            cancelGate.resolve();
            await signInPromise;
          });
          await get3.started.promise;
          expect(isCoverActive()).toBe(true);
          expect(queue.getCount()).toBe(3);
          expect(hasUnverifiedRender()).toBe(false);
          leakB.checkNow();
          expect(leakB.hasLeaked()).toBe(false);

          if (outcome === '401') {
            await act(async () => {
              await queue.settleEntry(
                3,
                HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Revoked' }, { status: 401 }),
              );
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            expect(screen.getByTestId('anon-screen')).toBeTruthy();
          } else {
            confirmed = true;
            await act(async () => {
              await queue.settleEntry(3, HttpResponse.json(freshC));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), freshC);
            expect(getSession().signInSeq).toBe(1);
          }
          expect(hasUnverifiedRender()).toBe(false);
          leakB.checkNow();
          expect(leakB.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          leakB.disconnect();
          view.unmount();
        }
      }
    });

    it.each([
      ['nhả GET #1 TRƯỚC pageshow #2', 'beforeShow2'] as const,
      ['nhả GET #1 SAU pageshow #2', 'afterShow2'] as const,
    ])(
      'che lần hai trong lúc GET xác nhận sau login đang bay (%s) -> kiểm đủ 200, 401, 500 không lộ người cũ và không kẹt (M14)',
      async (_label, timing) => {
        const postUser = makeMe({ id: 57, csrf_token: 'csrf-post-57' });
        const freshFinal = makeMe({ id: 58, csrf_token: 'csrf-fresh-58' });

        for (const staleOutcome of ['200', '401', '500'] as const) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          const queue = setupMeQueue(() =>
            HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
          );
          const loginStarted = createDeferred<void>();
          const loginDeferred = createDeferred<Response>();
          server.use(
            mswHttp.post('*/api/v1/auth/login', async () => {
              loginStarted.resolve();
              return loginDeferred.promise;
            }),
          );

          let confirmed = false;
          const { view, getSession, hasUnverifiedRender } = renderAuthHarness({
            isConfirmed: () => confirmed,
          });
          await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
          const leakPost = watchDomLeak('ID:57');

          try {
            let signInPromise!: Promise<void>;
            act(() => {
              signInPromise = getSession().signIn({
                username: 'tester',
                password: 'test-password',
              });
            });
            await loginStarted.promise;

            // Lần che #1
            act(() => {
              dispatchPageHide(true);
              dispatchPageShow(true);
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));

            const get2 = queue.ensure(2);
            await act(async () => {
              loginDeferred.resolve(HttpResponse.json({ user: postUser }));
              await signInPromise;
            });
            await get2.started.promise;
            expect(isCoverActive()).toBe(true);

            // Lần che #2 trong lúc GET #2 đang bay
            act(() => {
              dispatchPageHide(true);
            });
            expect(isCoverActive()).toBe(true);

            const staleResp =
              staleOutcome === '200'
                ? HttpResponse.json(postUser)
                : HttpResponse.json(
                    { code: staleOutcome === '401' ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR' },
                    { status: staleOutcome === '401' ? 401 : 500 },
                  );

            if (timing === 'beforeShow2') {
              // GET #2 về TRƯỚC pageshow #2 -> vẫn che!
              await act(async () => {
                await queue.settleEntry(2, staleResp);
              });
              expect(isCoverActive()).toBe(true);
              expect(hasUnverifiedRender()).toBe(false);

              if (staleOutcome === '401') {
                // Đã về anonymous dưới màn che -> pageshow #2 bỏ che ra màn đăng nhập (0 GET thêm)
                act(() => {
                  dispatchPageShow(true);
                });
                await waitFor(() => expect(isCoverActive()).toBe(false));
                expect(screen.getByTestId('anon-screen')).toBeTruthy();
                expect(queue.getCount()).toBe(2);
              } else {
                // 200 hoặc 500: pageshow #2 phải hỏi GET #3 mới quyết định
                const get3 = queue.ensure(3);
                act(() => {
                  dispatchPageShow(true);
                });
                await get3.started.promise;
                expect(isCoverActive()).toBe(true);
                confirmed = true;
                await act(async () => {
                  await queue.settleEntry(3, HttpResponse.json(freshFinal));
                });
                await waitFor(() => expect(isCoverActive()).toBe(false));
                assertMeEqual(getSession(), freshFinal);
                expect(getSession().signInSeq).toBe(1);
              }
            } else {
              // pageshow #2 chạy khi GET #2 vẫn đang bay -> hủy GET #2, mở GET #3
              const get3 = queue.ensure(3);
              act(() => {
                dispatchPageShow(true);
              });
              await get3.started.promise;
              expect(get2.signal?.aborted).toBe(true);
              expect(isCoverActive()).toBe(true);

              await act(async () => {
                await queue.settleEntry(2, staleResp);
              });
              expect(isCoverActive()).toBe(true);

              confirmed = true;
              await act(async () => {
                await queue.settleEntry(3, HttpResponse.json(freshFinal));
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              assertMeEqual(getSession(), freshFinal);
              expect(getSession().signInSeq).toBe(1);
            }

            expect(hasUnverifiedRender()).toBe(false);
            leakPost.checkNow();
            expect(leakPost.hasLeaked()).toBe(false);
          } finally {
            loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            queue.releaseAll();
            leakPost.disconnect();
            view.unmount();
          }
        }
      },
    );

    it('current(owner) sau POST đăng nhập: tab khác phát logout lúc POST đang chờ -> bỏ qua kết quả POST, signInSeq giữ 0, không phát login', async () => {
      const postUser = makeMe({ id: 59, csrf_token: 'csrf-post-59' });
      const queue = setupMeQueue(() =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
      );
      const loginStarted = createDeferred<void>();
      const loginDeferred = createDeferred<Response>();
      server.use(
        mswHttp.post('*/api/v1/auth/login', async () => {
          loginStarted.resolve();
          return loginDeferred.promise;
        }),
      );

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());

      const otherTab = new BroadcastChannel('vpm-session');
      const receivedEvents: string[] = [];
      otherTab.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type) receivedEvents.push(event.data.type);
      });

      try {
        let signInPromise!: Promise<void>;
        act(() => {
          signInPromise = getSession().signIn({
            username: 'tester',
            password: 'test-password',
          });
        });
        await loginStarted.promise;

        const get2 = queue.ensure(2);
        act(() => {
          otherTab.postMessage({ type: 'logout' });
        });
        await get2.started.promise;
        await act(async () => {
          await queue.settleEntry(
            2,
            HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Out' }, { status: 401 }),
          );
        });

        await act(async () => {
          loginDeferred.resolve(HttpResponse.json({ user: postUser }));
          await signInPromise;
        });

        expect(screen.getByTestId('anon-screen')).toBeTruthy();
        expect(getSession().signInSeq).toBe(0);
        expect(receivedEvents).toEqual([]);
      } finally {
        loginDeferred.resolve(HttpResponse.json({ user: postUser }));
        queue.releaseAll();
        otherTab.close();
      }
    });
  });

  describe('Nguồn replace & put: trước React bỏ che, trong clearScope, và clearScope hỏng (M2, M13, A3)', () => {
    it.each([
      [
        'đổi người',
        makeMe({ id: 61, csrf_token: 'csrf-61', full_name: 'Replaced B' }),
        makeMe({ id: 61, csrf_token: 'csrf-61', full_name: 'Confirmed B From GET' }),
      ],
      [
        'cùng người đổi phạm vi',
        makeMe({ permissions: ['equipment.view'], full_name: 'Replaced Scope' }),
        makeMe({ permissions: ['equipment.view'], full_name: 'Confirmed Scope From GET' }),
      ],
    ])(
      'GET A vừa về, replaceSession(%s) chen trước lần dựng React -> giữ che qua cả clearScope tới khi GET B xác nhận',
      async (_label, userB, confirmedB) => {
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

        let confirmed = true;
        const { getSession, hasUnverifiedRender } = renderAuthHarness({
          isConfirmed: () => confirmed,
        });
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
        expect(getSession().scopeSeq).toBe(0);
        fireEvent.change(screen.getByLabelText('session-draft'), {
          target: { value: 'OLD_SESSION_DRAFT' },
        });

        const cancelStarted = createDeferred<void>();
        const cancelGate = createDeferred<void>();
        const origCancel = queryClient.cancelQueries.bind(queryClient);
        vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
          cancelStarted.resolve();
          await cancelGate.promise;
          await origCancel(...args);
        });

        const leakOld = watchDomLeak('OLD_SESSION_DRAFT');
        try {
          confirmed = false;
          const get2 = queue.ensure(2);
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await get2.started.promise;

          get2.response.resolve(HttpResponse.json(makeMe()));
          await get2.settled.promise;
          await Promise.resolve();
          expect(isCoverActive()).toBe(true);

          getSession().replaceSession(userB);
          await cancelStarted.promise;

          // Ép React commit trong lúc clearScope đang chạy -> KHÔNG được gỡ thuộc tính che
          await act(async () => {
            await flushTurn();
          });
          expect(isCoverActive()).toBe(true);
          expect(hasUnverifiedRender()).toBe(false);

          const get3 = queue.ensure(3);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get3.started.promise;
          expect(queue.getCount()).toBe(3);
          expect(isCoverActive()).toBe(true);

          confirmed = true;
          await act(async () => {
            await queue.settleEntry(3, HttpResponse.json(confirmedB));
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(queue.getCount()).toBe(3);
          expect(getSession().scopeSeq).toBe(1);
          assertMeEqual(getSession(), confirmedB);
          expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
          expect(hasUnverifiedRender()).toBe(false);
          leakOld.checkNow();
          expect(leakOld.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          leakOld.disconnect();
        }
      },
    );

    it('replaceSession cùng người cùng phạm vi chen trước React bỏ che -> đặt verifiedCover=-1 ở cổng cuối, giữ che tới đúng 1 GET xác nhận (M2)', async () => {
      const updatedSameScope = makeMe({ full_name: 'Same Scope Replaced' });
      const confirmedSameScope = makeMe({ full_name: 'Same Scope Confirmed' });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      let confirmed = true;
      const { getSession, hasUnverifiedRender } = renderAuthHarness({
        isConfirmed: () => confirmed,
      });
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      try {
        confirmed = false;
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;

        // GET #2 trả A nhưng chưa React commit -> thuộc tính che vẫn trên DOM
        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        // replaceSession cùng người cùng phạm vi (KHÔNG qua clearScope) chen vào trước commit
        const get3 = queue.ensure(3);
        act(() => {
          getSession().replaceSession(updatedSameScope);
        });
        await get3.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(queue.getCount()).toBe(3);
        expect(hasUnverifiedRender()).toBe(false);

        confirmed = true;
        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedSameScope));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        assertMeEqual(getSession(), confirmedSameScope);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        queue.releaseAll();
      }
    });

    it('PUT hồ sơ cùng phạm vi về đúng lúc chờ React bỏ che -> giữ che tới khi xác nhận xong (tối đa 2 GET sau PUT, đúng số 4 tổng) (M2)', async () => {
      const putUpdated = makeMe({ full_name: 'Profile Updated Name' });
      const putDeferred = createDeferred<Response>();
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
      server.use(mswHttp.put('*/api/v1/me', () => putDeferred.promise));

      let confirmed = true;
      const { getSession, hasUnverifiedRender } = renderAuthHarness({
        isConfirmed: () => confirmed,
      });
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      try {
        let putPromise!: Promise<MeDto | null>;
        act(() => {
          putPromise = getSession().updateProfile({
            full_name: 'Profile Updated Name',
            email: 'restore@example.com',
            phone: null,
            locale: 'vi',
          });
        });

        confirmed = false;
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;

        // GET #2 trả A (chưa React commit -> thuộc tính che vẫn còn trên DOM)
        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        // PUT về ngay trước React commit -> cổng đặt verifiedCover=-1 và gọi restore, afterWrite nối thêm lượt write
        const get3 = queue.ensure(3);
        const get4 = queue.ensure(4);
        putDeferred.resolve(HttpResponse.json(putUpdated));
        await get3.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(putUpdated));
        });
        await get4.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        confirmed = true;
        await act(async () => {
          await queue.settleEntry(4, HttpResponse.json(putUpdated));
          await putPromise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        // 1 boot + 1 restore đầu + 2 GET sau PUT (restore + write) = 4
        expect(queue.getCount()).toBe(4);
        assertMeEqual(getSession(), putUpdated);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        putDeferred.resolve(HttpResponse.json(putUpdated));
        queue.releaseAll();
      }
    });

    it('che trong lúc chờ clearScope của replaceSession (lúc bắt đầu đang không che) -> cổng bật che và phát GET xác nhận (khác người / 401)', async () => {
      const userB = makeMe({ id: 65, csrf_token: 'csrf-65', full_name: 'Replaced B65' });
      const userC = makeMe({ id: 66, csrf_token: 'csrf-66', full_name: 'Confirmed C66' });

      for (const outcome of ['other', '401'] as const) {
        server.resetHandlers();
        queryClient.clear();
        http.setCsrfToken(null);
        delete document.documentElement.dataset.vpmCovered;
        vi.restoreAllMocks();

        let confirmed = true;
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
        const { view, getSession, hasUnverifiedRender } = renderAuthHarness({
          isConfirmed: () => confirmed,
        });
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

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

        const leakB = watchDomLeak('ID:65');
        try {
          act(() => {
            getSession().replaceSession(userB);
          });
          await cancelStarted.promise;

          // pagehide + pageshow xảy ra TRONG lúc clearScope của replaceSession(B) đang chạy
          confirmed = false;
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          expect(isCoverActive()).toBe(true);

          const get2 = queue.ensure(2);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get2.started.promise;
          expect(isCoverActive()).toBe(true);
          expect(queue.getCount()).toBe(2);
          expect(hasUnverifiedRender()).toBe(false);

          if (outcome === 'other') {
            confirmed = true;
            await act(async () => {
              await queue.settleEntry(2, HttpResponse.json(userC));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), userC);
          } else {
            await act(async () => {
              await queue.settleEntry(
                2,
                HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Revoked' }, { status: 401 }),
              );
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            expect(screen.getByTestId('anon-screen')).toBeTruthy();
          }
          expect(hasUnverifiedRender()).toBe(false);
          leakB.checkNow();
          expect(leakB.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          leakB.disconnect();
          view.unmount();
        }
      }
    });

    it('replaceSession(B) đặt verifiedCover=-1 rồi bị replaceSession(C) thay giữa chừng trong clearScope -> dẫn tới đúng 1 GET restore cho C, không kẹt che', async () => {
      const userB = makeMe({ id: 62, csrf_token: 'csrf-62' });
      const userC = makeMe({ id: 63, csrf_token: 'csrf-63', full_name: 'Replaced C' });
      const confirmedC = makeMe({ id: 63, csrf_token: 'csrf-63', full_name: 'Confirmed C' });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;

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

      const leakB = watchDomLeak('ID:62');
      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;

        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        getSession().replaceSession(userB);
        await firstCancelStarted.promise;
        expect(isCoverActive()).toBe(true);

        getSession().replaceSession(userC);
        await secondCancelStarted.promise;
        expect(isCoverActive()).toBe(true);

        const get3 = queue.ensure(3);
        await act(async () => {
          firstCancelGate.resolve();
          secondCancelGate.resolve();
          await Promise.all([firstCancelGate.promise, secondCancelGate.promise]);
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedC));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        assertMeEqual(getSession(), confirmedC);
        leakB.checkNow();
        expect(leakB.hasLeaked()).toBe(false);
      } finally {
        firstCancelGate.resolve();
        secondCancelGate.resolve();
        queue.releaseAll();
        leakB.disconnect();
      }
    });

    it.each(['200', '500'] as const)(
      'clearScope hỏng trong lúc có lượt dò drain đang chờ owner.clearing (M2 0 GET / A3 / M13) -> drain không thoát im lặng, phát đúng 1 GET, trả %s xử lý đúng và giữ CSRF của A',
      async (getOutcome) => {
        const userA = makeMe();
        const userB = makeMe({ id: 64, csrf_token: 'csrf-64' });
        let capturedWriteCsrf: string | null = null;
        const queue = setupMeQueue(() => HttpResponse.json(userA));
        server.use(
          mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
            capturedWriteCsrf = request.headers.get('x-csrf-token');
            return HttpResponse.json({ ok: true });
          }),
        );

        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

        const cancelStarted = createDeferred<void>();
        const cancelGate = createDeferred<void>();
        let failFirst = true;
        const origCancel = queryClient.cancelQueries.bind(queryClient);
        vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
          if (failFirst) {
            failFirst = false;
            cancelStarted.resolve();
            await cancelGate.promise;
            throw new Error('cancelQueries failed');
          }
          await origCancel(...args);
        });

        try {
          const get2 = queue.ensure(2);
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await get2.started.promise;

          // GET #2 trả A (chưa React commit)
          get2.response.resolve(HttpResponse.json(userA));
          await get2.settled.promise;
          await Promise.resolve();
          expect(isCoverActive()).toBe(true);

          // replaceSession(B) đặt verifiedCover=-1, đổi CSRF sang B rồi dừng trong clearScope
          getSession().replaceSession(userB);
          await cancelStarted.promise;

          // pagehide #2 + pageshow #2 tạo lượt dò drain chờ đúng owner.clearing này
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          expect(queue.getCount()).toBe(2);

          // Cho clearScope ném lỗi -> drain KHÔNG được thoát im lặng mà phải phát đúng 1 GET #3
          const get3 = queue.ensure(3);
          cancelGate.resolve();
          await get3.started.promise;
          expect(queue.getCount()).toBe(3);
          expect(isCoverActive()).toBe(true);

          if (getOutcome === '200') {
            await act(async () => {
              await queue.settleEntry(3, HttpResponse.json(userA));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            expect(queue.getCount()).toBe(3);
            assertMeEqual(getSession(), userA);

            // Lệnh ghi kế tiếp PHẢI gửi đúng CSRF của A (không bị dính token của B)
            await http.request('POST', '/csrf-check', { body: { ok: true } });
            expectSafe(
              capturedWriteCsrf === userA.csrf_token,
              'Header X-CSRF-Token phải được trả về mã của A sau khi clearScope(B) lỗi và GET xác nhận lại A',
            );
          } else {
            await act(async () => {
              await queue.settleEntry(
                3,
                HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
              );
            });
            await waitFor(() =>
              expect(screen.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeTruthy(),
            );
            expect(isCoverActive()).toBe(true);
            expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();

            // Bấm Thử lại -> GET #4 xác nhận A -> thoát màn che và CSRF đúng của A
            const get4 = queue.ensure(4);
            act(() => {
              screen.getByRole('button', { name: 'Thử lại' }).click();
            });
            await get4.started.promise;
            await act(async () => {
              await queue.settleEntry(4, HttpResponse.json(userA));
            });
            await waitFor(() => expect(isCoverActive()).toBe(false));
            assertMeEqual(getSession(), userA);

            await http.request('POST', '/csrf-check', { body: { ok: true } });
            expectSafe(
              capturedWriteCsrf === userA.csrf_token,
              'Header X-CSRF-Token phải đúng mã của A sau khi thử lại thành công',
            );
          }
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
        }
      },
    );

    it('clearScope hỏng khi KHÔNG có lượt dò chờ sẵn -> vẫn phát 1 GET restore và giữ đúng CSRF của A (M13)', async () => {
      const userA = makeMe();
      const userB = makeMe({ id: 67, csrf_token: 'csrf-67' });
      let capturedWriteCsrf: string | null = null;
      const queue = setupMeQueue(() => HttpResponse.json(userA));
      server.use(
        mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
          capturedWriteCsrf = request.headers.get('x-csrf-token');
          return HttpResponse.json({ ok: true });
        }),
      );

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;

      let shouldFailCancel = true;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        if (shouldFailCancel) {
          shouldFailCancel = false;
          throw new Error('cancelQueries failed');
        }
        await origCancel(...args);
      });

      try {
        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await get2.started.promise;

        get2.response.resolve(HttpResponse.json(userA));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        const get3 = queue.ensure(3);
        getSession().replaceSession(userB);
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(userA));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        assertMeEqual(getSession(), userA);

        await http.request('POST', '/csrf-check', { body: { ok: true } });
        expectSafe(
          capturedWriteCsrf === userA.csrf_token,
          'Header X-CSRF-Token phải là mã của A sau khi clearScope(B) lỗi',
        );
      } finally {
        queue.releaseAll();
      }
    });

    it('clearScope hỏng khi KHÔNG che (không có GET sau đó) -> vẫn trả CSRF ngay về mã của A (M13)', async () => {
      const userA = makeMe();
      const userB = makeMe({ id: 68, csrf_token: 'csrf-68' });
      let capturedWriteCsrf: string | null = null;
      const queue = setupMeQueue(() => HttpResponse.json(userA));
      server.use(
        mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
          capturedWriteCsrf = request.headers.get('x-csrf-token');
          return HttpResponse.json({ ok: true });
        }),
      );

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Ngay sau khi công bố phiên ban đầu (không qua clearScope), cổng công bố phải đặt đúng CSRF của A
      await http.request('POST', '/csrf-check', { body: { ok: true } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Header X-CSRF-Token ngay sau khi công bố phiên A phải là mã của A',
      );
      capturedWriteCsrf = null;

      let shouldFailCancel = true;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        if (shouldFailCancel) {
          shouldFailCancel = false;
          throw new Error('cancelQueries failed uncovered');
        }
        await origCancel(...args);
      });

      try {
        act(() => {
          getSession().replaceSession(userB);
        });
        await waitFor(() => expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy());
        expect(queue.getCount()).toBe(1);

        await http.request('POST', '/csrf-check', { body: { ok: true } });
        expectSafe(
          capturedWriteCsrf === userA.csrf_token,
          'Header X-CSRF-Token phải được trả ngay về mã của A khi clearScope(B) ném lỗi lúc không che',
        );
      } finally {
        queue.releaseAll();
      }
    });
  });
});
