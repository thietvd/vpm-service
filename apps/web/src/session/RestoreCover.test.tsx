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
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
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

function renderAuthHarness() {
  let sessionRef: ReturnType<typeof useSession> | null = null;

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
    useEffect(() => {
      sessionRef = session;
    }, [session]);
    if (session.status === 'anonymous') {
      return <div data-testid="anon-screen">LOGIN_SCREEN</div>;
    }
    if (
      session.status === 'loading' ||
      session.isLoggingOut ||
      session.isRevalidating ||
      !session.me
    ) {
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

  return { view, getSession: () => sessionRef! };
}

function expectSessionMatches(session: ReturnType<typeof useSession>, expected: MeDto) {
  expectSafe(session.status === 'authenticated', 'Trạng thái phiên phải là authenticated');
  expectSafe(session.me?.id === expected.id, 'id phiên phải khớp kỳ vọng');
  expectSafe(session.me?.csrf_token === expected.csrf_token, 'csrf_token phiên phải khớp kỳ vọng');
  expectSafe(
    JSON.stringify(session.me?.permissions ?? []) === JSON.stringify(expected.permissions),
    'permissions phiên phải khớp kỳ vọng',
  );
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
        await Promise.resolve();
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
        await Promise.resolve();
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

      // 7. pageshow(true) đứng riêng (không có pagehide trước) -> vẫn che và hỏi 1 GET
      // (Trước đó đã tiêu thụ pageshow của lần 6 bằng một chu kỳ giả lập không chờ, nay ở trạng thái awaitingPageShow=false)
      act(() => {
        dispatchPageShow(true);
      });
      // Lần pageshow(true) đầu tiên sau bước 6 khớp với pagehide ở bước 5 -> không phát GET thứ hai
      expect(queue.getCount()).toBe(6);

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
  ])('bỏ che sau khi dựng màn mới và không lộ nội dung cũ khi %s', async (_label, nextMe) => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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
      expectSessionMatches(getSession(), nextMe);
      expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      cancelGate.resolve();
      queue.releaseAll();
      leak.disconnect();
    }
  });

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
    'tab khác phát %s khi đang hỏi -> hủy GET cũ, chờ GET mới quyết định, không lộ nội dung cũ',
    async (eventType) => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
      const nextUser = makeMe({ id: 23, permissions: ['user.manage'] });

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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

        // Giải phóng GET cũ và chờ chuỗi xử lý của nó kết thúc hẳn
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
        if (eventType === 'logout') {
          expect(screen.getByTestId('anon-screen')).toBeTruthy();
          expectSafe(getSession().status === 'anonymous', 'Phải về anonymous');
        } else {
          expectSessionMatches(getSession(), nextUser);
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

  it('truy vấn khác nhận 401 trước khi lượt hỏi dựng lại về -> hủy GET cũ, về anonymous, không lộ nội dung cũ', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
    server.use(
      mswHttp.get('*/api/v1/other-endpoint', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    renderAuthHarness();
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

      await expect(http.request('GET', '/other-endpoint')).rejects.toBeInstanceOf(ApiRequestError);
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(get2.signal?.aborted).toBe(true);

      // Cho GET cũ về muộn và chờ chuỗi xử lý của nó kết thúc hẳn -> không được dựng lại người cũ
      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      leak.checkNow();
      expect(screen.getByTestId('anon-screen')).toBeTruthy();
      expect(leak.hasLeaked()).toBe(false);
    } finally {
      queue.releaseAll();
      leak.disconnect();
    }
  });

  it('đang đăng xuất mà lệnh đăng xuất không bao giờ về, /me trả 401 -> về anonymous (logout), phát logout qua kênh thứ hai, bỏ che, không lộ nội dung cũ', async () => {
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

  it('đang dọn phạm vi trong reset lúc dựng lại -> không phát GET khi đang dọn, chờ reset xong rồi phát đúng 1 GET và bỏ che', async () => {
    const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
    const nextUser = makeMe({ id: 31 });

    const { getSession } = renderAuthHarness();
    await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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

      // Đang trong reset (status='loading', không có epoch.batch)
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
      expectSessionMatches(getSession(), nextUser);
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
    ['khác người', makeMe({ id: 41 })],
    ['đổi phạm vi cùng người', makeMe({ permissions: ['equipment.view'] })],
  ])(
    'replaceSession chạy khi GET dựng lại còn trên mạng (%s) -> GET cũ không bỏ che, GET mới xác nhận xong mới bỏ che',
    async (_label, replacedMe) => {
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
        expect(queue.getCount()).toBe(2);

        const get3 = queue.ensure(3);
        act(() => {
          getSession().replaceSession(replacedMe);
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(get2.signal?.aborted).toBe(true);
        expect(isCoverActive()).toBe(true);

        // Chờ chuỗi xử lý GET cũ hoàn tất hẳn -> vẫn phải che
        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(makeMe()));
        });
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(replacedMe));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(queue.getCount()).toBe(3);
        expectSessionMatches(getSession(), replacedMe);
        expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
        expect(leak.hasLeaked()).toBe(false);
      } finally {
        queue.releaseAll();
        leak.disconnect();
      }
    },
  );

  it.each([
    ['đổi phạm vi cùng người', makeMe({ permissions: ['equipment.view'] })],
    ['khác người', makeMe({ id: 43 })],
  ])(
    'replaceSession chạy khi GET dựng lại đã về và apply đang chờ clearScope (%s) -> luôn bỏ che sau GET mới, không lộ nội dung cũ',
    async (_label, replacedMe) => {
      const scopeOne = makeMe({ permissions: ['customer.view'] });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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

        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(replacedMe));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        leak.checkNow();
        expect(queue.getCount()).toBe(3);
        expectSessionMatches(getSession(), replacedMe);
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

      // GET cũ (bị hủy) trả 200 muộn cũng không được xác thực
      await act(async () => {
        await queue.settleEntry(2, HttpResponse.json(makeMe()));
      });
      expect(isCoverActive()).toBe(true);

      await act(async () => {
        await queue.settleEntry(3, HttpResponse.error());
        await refreshPromise.catch(() => null);
      });

      await waitFor(() => expect(isCoverActive()).toBe(false));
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

      // GET boot cũ về 200 muộn cũng không được xác thực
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

      // Khi đang ở nhánh bootErrorCode, màn che vẫn tồn tại phía trên nhánh rẽ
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

      // 2. GET bắt đầu SAU pagehide #2 mà TRƯỚC pageshow #2 về đạt -> VẪN CHE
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

      // 3. Đi tiếp tới pageshow #2 -> hỏi GET mới rồi mới bỏ che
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

      // Đang chờ clearScope của lần 1 thì có cả pagehide lẫn pageshow lần 2
      act(() => {
        dispatchPageHide(true);
        dispatchPageShow(true);
      });

      const get3 = queue.ensure(3);
      // Nhả clearScope lần 1 -> GET lần 2 bắt đầu nhưng chưa về -> VẪN PHẢI CHE
      await act(async () => {
        cancelGate.resolve();
        await cancelGate.promise;
      });
      await get3.started.promise;
      expect(queue.getCount()).toBe(3);
      expect(isCoverActive()).toBe(true);

      // GET lần 2 về -> mới bỏ che
      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(changedScope));
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
    } finally {
      cancelGate.resolve();
      queue.releaseAll();
    }
  });
});

describe('T11-13 & M1/M2/A1: phục hồi trên màn lỗi khởi động, màn đăng nhập và màn đã xác thực khi có lệnh đang chờ', () => {
  it('Dòng 3: anonymous (không có việc chờ) -> bỏ che ngay, không gọi GET /me', async () => {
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

  it('Dòng 1: màn lỗi khởi động (không có việc chờ) -> bỏ che ngay, không gọi GET /me', async () => {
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

  describe('Dòng 2 (M1, A1): màn lỗi khởi động có GET cũ đang chờ', () => {
    async function bootIntoAuthenticatedBootError(queue: ReturnType<typeof setupMeQueue>) {
      server.use(
        mswHttp.get('*/api/v1/trigger-pw-lock', () =>
          HttpResponse.json(
            { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change password' },
            { status: 403 },
          ),
        ),
      );
      const harness = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      // Kích hoạt owner.lock = 'checking' rồi cho GET /me trả 500 -> đặt bootErrorCode trong khi status vẫn authenticated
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

    it.each([
      ['sau khi React bỏ che', 'after'] as const,
      ['trước khi React bỏ che', 'before'] as const,
    ])(
      'GET cũ trả cùng người / khác người / 401 / 500 (%s) đều bị bỏ, GET mới quyết định và không lộ dữ liệu cũ',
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
            staleResponse: () => HttpResponse.json(makeMe({ id: 77 })),
            freshResponse: () => HttpResponse.json(makeMe({ id: 88, csrf_token: 'csrf-fresh-88' })),
            forbiddenId: 'ID:77',
            expected: makeMe({ id: 88, csrf_token: 'csrf-fresh-88' }),
          },
          {
            name: '401',
            staleResponse: () =>
              HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Old 401' }, { status: 401 }),
            freshResponse: () => HttpResponse.json(makeMe({ id: 89, csrf_token: 'csrf-fresh-89' })),
            forbiddenId: 'LOGIN_SCREEN',
            expected: makeMe({ id: 89, csrf_token: 'csrf-fresh-89' }),
          },
          {
            name: '500',
            staleResponse: () =>
              HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Old 500' }, { status: 500 }),
            freshResponse: () => HttpResponse.json(makeMe({ id: 90, csrf_token: 'csrf-fresh-90' })),
            forbiddenId: 'ID:999',
            expected: makeMe({ id: 90, csrf_token: 'csrf-fresh-90' }),
          },
        ];

        for (const scenario of scenarios) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
          const { view, getSession } = await bootIntoAuthenticatedBootError(queue);
          const otherTab = new BroadcastChannel('vpm-session');
          const leak = watchDomLeak(scenario.forbiddenId);

          try {
            // Tab khác phát refresh -> bắt đầu GET #3 trước khi pagehide
            const get3 = queue.ensure(3);
            act(() => {
              otherTab.postMessage({ type: 'refresh' });
            });
            await get3.started.promise;
            expect(queue.getCount()).toBe(3);

            const get4 = queue.ensure(4);
            if (timing === 'after') {
              act(() => {
                dispatchPageHide(true);
                dispatchPageShow(true);
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

              // GET cũ về sau khi React đã bỏ che -> phải bỏ và gửi GET #4 mới
              await act(async () => {
                await queue.settleEntry(3, scenario.staleResponse());
              });
            } else {
              // GET cũ về TRƯỚC khi React bỏ che (trong cùng nhịp trước commit)
              dispatchPageHide(true);
              dispatchPageShow(true);
              await act(async () => {
                await queue.settleEntry(3, scenario.staleResponse());
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
            }

            await get4.started.promise;
            expect(queue.getCount(), scenario.name).toBe(4);
            // Trước khi GET #4 về, vẫn ở màn lỗi khởi động, không lộ kết quả GET cũ
            expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();
            leak.checkNow();
            expect(leak.hasLeaked(), scenario.name).toBe(false);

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
              expectSessionMatches(getSession(), scenario.expected);
            }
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

    it.each([
      [
        'epoch chưa đổi (cùng người đổi phạm vi)',
        makeMe({ permissions: ['user.manage'] }),
        'user.manage',
      ],
      ['epoch đã đổi (khác người)', makeMe({ id: 78, csrf_token: 'csrf-stale-78' }), 'ID:78'],
    ])(
      'GET cũ ở màn lỗi khởi động đã về 200 và đang chờ clearScope (%s) -> không dựng người cũ, không xóa bootErrorCode, phát đúng 1 GET mới',
      async (_label, staleUser, forbiddenText) => {
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
        const { getSession } = await bootIntoAuthenticatedBootError(queue);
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

        const leak = watchDomLeak(forbiddenText);
        try {
          const get3 = queue.ensure(3);
          act(() => {
            otherTab.postMessage({ type: 'refresh' });
          });
          await get3.started.promise;

          // GET #3 trả 200 trước khi pagehide và dừng trong clearScope
          get3.response.resolve(HttpResponse.json(staleUser));
          await cancelStarted.promise;

          // pagehide + pageshow trong khi apply của GET #3 đang chờ clearScope -> bỏ che màn lỗi khởi động
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();

          // Nhả clearScope -> apply phải bỏ kết quả GET #3, giữ bootErrorCode, và phát ĐÚNG 1 GET #4 mới
          const get4 = queue.ensure(4);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get4.started.promise;
          expect(queue.getCount()).toBe(4);
          expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy();
          leak.checkNow();
          expect(leak.hasLeaked()).toBe(false);

          // GET #4 trả về người thật hiện tại (ID:91) -> chỉ lúc này mới dựng màn xác thực
          const freshUser = makeMe({ id: 91, csrf_token: 'csrf-fresh-91' });
          await act(async () => {
            await queue.settleEntry(4, HttpResponse.json(freshUser));
          });
          await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:91'));
          expect(queue.getCount()).toBe(4);
          expectSessionMatches(getSession(), freshUser);
          leak.checkNow();
          expect(leak.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          otherTab.close();
          leak.disconnect();
        }
      },
    );
  });

  describe('Dòng 4 (A1): màn đăng nhập có POST đăng nhập đang gửi', () => {
    it.each([
      ['sau khi React bỏ che', 'after'] as const,
      ['trước khi React bỏ che', 'before'] as const,
    ])(
      'POST về sau khi che (%s) -> không dựng kết quả POST, gửi GET mới quyết định (200 người khác, 401, 500) và vẫn đúng 1 signInSeq',
      async (_timingLabel, timing) => {
        const postUser = makeMe({ id: 50, csrf_token: 'csrf-post-50' });
        const freshUser = makeMe({ id: 51, csrf_token: 'csrf-fresh-51' });

        for (const outcome of ['200', '401', '500'] as const) {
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

          const { view, getSession } = renderAuthHarness();
          await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
          const leak = watchDomLeak('ID:50');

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
            if (timing === 'after') {
              act(() => {
                dispatchPageHide(true);
                dispatchPageShow(true);
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(queue.getCount()).toBe(1);

              loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            } else {
              dispatchPageHide(true);
              dispatchPageShow(true);
              loginDeferred.resolve(HttpResponse.json({ user: postUser }));
              await get2.started.promise;
              // Cho React dựng bỏ che màn đăng nhập trong khi GET #2 đang trên mạng
              await waitFor(() => expect(isCoverActive()).toBe(false));
            }

            await get2.started.promise;
            expect(queue.getCount()).toBe(2);
            leak.checkNow();
            expect(leak.hasLeaked()).toBe(false);

            if (outcome === '200') {
              await act(async () => {
                await queue.settleEntry(2, HttpResponse.json(freshUser));
                await signInPromise;
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expectSessionMatches(getSession(), freshUser);
              expect(getSession().signInSeq).toBe(1);
            } else {
              const errStatus = outcome === '401' ? 401 : 500;
              const errCode = outcome === '401' ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR';
              let caught: unknown = null;
              await act(async () => {
                const handled = signInPromise.catch((err: unknown) => {
                  caught = err;
                });
                await queue.settleEntry(
                  2,
                  HttpResponse.json({ code: errCode, message: 'Fail' }, { status: errStatus }),
                );
                await handled;
              });
              expect(caught).toBeInstanceOf(ApiRequestError);
              expectSafe(
                (caught as ApiRequestError).status === errStatus,
                'signIn phải ném đúng mã lỗi từ GET /me',
              );
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(screen.getByTestId('anon-screen')).toBeTruthy();
              expect(getSession().signInSeq).toBe(0);
            }
            leak.checkNow();
            expect(leak.hasLeaked()).toBe(false);
          } finally {
            loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            queue.releaseAll();
            leak.disconnect();
            view.unmount();
          }
        }
      },
    );

    it('POST về giữa pagehide và pageshow -> GET bắt đầu trước pageshow bị bỏ (cả 200 lẫn lỗi), GET sau pageshow quyết định với đúng 1 signInSeq', async () => {
      const postUser = makeMe({ id: 52, csrf_token: 'csrf-post-52' });
      const staleGetUser = makeMe({ id: 53, csrf_token: 'csrf-stale-53' });
      const freshUser = makeMe({ id: 54, csrf_token: 'csrf-fresh-54' });

      for (const staleGetOutcome of ['200', '401', '500'] as const) {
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

        const { view, getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
        const leakPost = watchDomLeak('ID:52');
        const leakStale = watchDomLeak('ID:53');

        try {
          let signInPromise!: Promise<void>;
          act(() => {
            signInPromise = getSession().signIn({
              username: 'tester',
              password: 'test-password',
            });
          });
          await loginStarted.promise;

          // pagehide nhưng CHƯA pageshow -> POST trả về -> signIn gửi GET #2 trước pageshow
          const get2 = queue.ensure(2);
          act(() => {
            dispatchPageHide(true);
          });
          loginDeferred.resolve(HttpResponse.json({ user: postUser }));
          await get2.started.promise;

          // Bây giờ pageshow chạy -> bỏ che màn đăng nhập
          act(() => {
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));

          // GET #2 (bắt đầu trước pageshow) về -> phải bị bỏ và tự gửi GET #3 mới
          const get3 = queue.ensure(3);
          const staleResp =
            staleGetOutcome === '200'
              ? HttpResponse.json(staleGetUser)
              : HttpResponse.json(
                  { code: staleGetOutcome === '401' ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR' },
                  { status: staleGetOutcome === '401' ? 401 : 500 },
                );
          await act(async () => {
            await queue.settleEntry(2, staleResp);
          });
          await get3.started.promise;
          expect(queue.getCount()).toBe(3);

          // Trong lúc chờ GET #3 lại có pagehide #2 + pageshow #2 -> GET #3 cũng bị bỏ, gửi GET #4
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          const get4 = queue.ensure(4);
          await act(async () => {
            await queue.settleEntry(3, HttpResponse.json(staleGetUser));
          });
          await get4.started.promise;
          expect(queue.getCount()).toBe(4);

          // GET #4 (sau pageshow #2) trả người thật -> dựng màn và đúng 1 signInSeq
          await act(async () => {
            await queue.settleEntry(4, HttpResponse.json(freshUser));
            await signInPromise;
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expectSessionMatches(getSession(), freshUser);
          expect(getSession().signInSeq).toBe(1);
          leakPost.checkNow();
          leakStale.checkNow();
          expect(leakPost.hasLeaked()).toBe(false);
          expect(leakStale.hasLeaked()).toBe(false);
        } finally {
          loginDeferred.resolve(HttpResponse.json({ user: postUser }));
          queue.releaseAll();
          leakPost.disconnect();
          leakStale.disconnect();
          view.unmount();
        }
      }
    });
  });

  describe('Dòng 5 (M2): GET vừa về mà replaceSession(B) chen trước khi React bỏ che', () => {
    it.each([
      ['đổi người', makeMe({ id: 61, csrf_token: 'csrf-61' })],
      ['cùng người đổi phạm vi', makeMe({ permissions: ['equipment.view'] })],
    ])(
      'GET A vừa về, replaceSession(%s) chen trước lần dựng React -> giữ che qua cả clearScope tới khi GET B xác nhận',
      async (_label, userB) => {
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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
          const get2 = queue.ensure(2);
          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await get2.started.promise;

          // Cho GET #2 (người A) về bên ngoài act để apply đặt verifiedCover = 1
          // nhưng React CHƯA commit (thuộc tính che vẫn còn trên DOM).
          get2.response.resolve(HttpResponse.json(makeMe()));
          await get2.settled.promise;
          await Promise.resolve();
          expect(isCoverActive()).toBe(true);

          // Trước lần React commit tiếp theo, replaceSession(B) chen vào
          getSession().replaceSession(userB);
          await cancelStarted.promise;

          // Ép React commit trong khi clearScope của B đang chạy -> VẪN PHẢI CHE (không xóa data-vpm-covered)
          await act(async () => {
            await Promise.resolve();
          });
          expect(isCoverActive()).toBe(true);

          // Xong clearScope của B -> tự phát GET #3 xác nhận B, vẫn che khi GET #3 chưa về
          const get3 = queue.ensure(3);
          await act(async () => {
            cancelGate.resolve();
            await cancelGate.promise;
          });
          await get3.started.promise;
          expect(queue.getCount()).toBe(3);
          expect(isCoverActive()).toBe(true);

          // GET #3 xác nhận B -> mới bỏ che và dựng màn B
          await act(async () => {
            await queue.settleEntry(3, HttpResponse.json(userB));
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));
          expect(queue.getCount()).toBe(3);
          expectSessionMatches(getSession(), userB);
          expect(screen.getByTestId('auth-draft-text').textContent).toBe('');
          leakOld.checkNow();
          expect(leakOld.hasLeaked()).toBe(false);
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          leakOld.disconnect();
        }
      },
    );

    it('replaceSession(B) đặt verifiedCover=-1 rồi bị replaceSession(C) thay giữa chừng trong clearScope -> dẫn tới đúng 1 GET restore cho C, không kẹt che', async () => {
      const userB = makeMe({ id: 62, csrf_token: 'csrf-62' });
      const userC = makeMe({ id: 63, csrf_token: 'csrf-63' });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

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

        // GET #2 trả A (chưa React commit)
        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        // replaceSession(B) chen trước commit -> dừng trong clearScope
        getSession().replaceSession(userB);
        await firstCancelStarted.promise;
        expect(isCoverActive()).toBe(true);

        // Trong lúc B đang chờ clearScope, replaceSession(C) thay thế B (đổi epoch)
        getSession().replaceSession(userC);
        await secondCancelStarted.promise;
        expect(isCoverActive()).toBe(true);

        // Nhả cả hai clearScope -> chỉ phát đúng 1 GET #3 xác nhận C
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
          await queue.settleEntry(3, HttpResponse.json(userC));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expectSessionMatches(getSession(), userC);
        leakB.checkNow();
        expect(leakB.hasLeaked()).toBe(false);
      } finally {
        firstCancelGate.resolve();
        secondCancelGate.resolve();
        queue.releaseAll();
        leakB.disconnect();
      }
    });

    it('replaceSession(B) đặt verifiedCover=-1 rồi clearScope ném lỗi -> vẫn phát đúng 1 GET restore để thoát màn che, không kẹt', async () => {
      const userB = makeMe({ id: 64, csrf_token: 'csrf-64' });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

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

        // GET #2 trả A (chưa React commit)
        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        // replaceSession(B) gặp lỗi trong clearScope -> vẫn phải phát đúng 1 GET #3
        const get3 = queue.ensure(3);
        getSession().replaceSession(userB);
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);
        expect(isCoverActive()).toBe(true);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(makeMe()));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expectSessionMatches(getSession(), makeMe());
      } finally {
        queue.releaseAll();
      }
    });
  });
});
