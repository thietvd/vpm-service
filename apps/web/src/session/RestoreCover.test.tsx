import { MantineProvider, Modal } from '@mantine/core';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import {
  Activity,
  StrictMode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { http } from '../api/http';
import i18n from '../i18n';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { useStationMutations } from '../queries/stations';
import { vpmTheme } from '../theme/theme';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

const ROLES_BY_ID = [['TECH'], ['COORD'], ['ADMIN', 'COORD']];

// Hai người khác id thì khác cả vai trò và phạm vi trạm, để ghi nhầm một trường cũng lộ ra.
function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  const id = overrides.id ?? 10;
  const allStations = id % 2 === 1;
  return {
    id,
    username: `restore.tester.${id}`,
    full_name: `Restore Tester ${id}`,
    email: `restore.${id}@example.com`,
    phone: `0900000${String(id).padStart(3, '0')}`,
    locale: 'vi',
    must_change_password: false,
    roles: [...ROLES_BY_ID[id % 3]!],
    permissions: ['customer.view', 'equipment.view'],
    stations: { all: allStations, ids: allStations ? [] : [(id % 5) + 1] },
    team_id: id + 100,
    csrf_token: `csrf-restore-${id}`,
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
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      ch.port2.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

interface MeRequestEntry {
  index: number;
  signal: AbortSignal | undefined;
  coveredOnSettle: boolean | undefined;
  started: ReturnType<typeof createDeferred<void>>;
  response: ReturnType<typeof createDeferred<Response>>;
  settled: ReturnType<typeof createDeferred<void>>;
}

/** `ignoreAbort`: lớp HTTP không nghe tín hiệu hủy, nên phản hồi cũ vẫn về tới `drain`. */
function setupMeQueue(
  initialResponse?: () => Response,
  { ignoreAbort = false }: { ignoreAbort?: boolean } = {},
) {
  const entries: MeRequestEntry[] = [];
  let reqIndex = 0;
  let mswIndex = 0;

  function ensure(callNumber: number): MeRequestEntry {
    const idx = callNumber - 1;
    while (entries.length <= idx) {
      entries.push({
        index: entries.length + 1,
        signal: undefined,
        coveredOnSettle: undefined,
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
      const sentOpts = { ...opts };
      if (ignoreAbort) delete sentOpts.signal;
      const promise = origRequest(method, path, sentOpts);
      promise.then(
        () => {
          entry.coveredOnSettle = isCoverActive();
          entry.settled.resolve();
        },
        () => {
          entry.coveredOnSettle = isCoverActive();
          entry.settled.resolve();
        },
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

    // Layout effect: ghi cùng lúc màn đổi, ca đợi màn xong là đọc được phiên mới.
    useLayoutEffect(() => {
      sessionRef = session;
    });

    useEffect(() => {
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

/** Bọc provider trong `Activity` để ngắt rồi nối lại chính nó, và ghi chữ trên màn ở mỗi layout effect. */
function renderActivityHarness(
  opts: { onAuthScreen?: () => void; authContent?: (me: MeDto) => ReactNode } = {},
) {
  let sessionRef: ReturnType<typeof useSession> | null = null;
  const layouts: string[] = [];

  function AuthScreen({ me }: { me: MeDto }) {
    useEffect(() => {
      opts.onAuthScreen?.();
    }, []);
    return <>{opts.authContent?.(me) ?? `ID:${me.id}`}</>;
  }

  function Probe() {
    const session = useSession();
    const root = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      sessionRef = session;
      layouts.push(root.current?.textContent ?? '');
    });
    // Đúng điều kiện của ProtectedShell (router.tsx:315).
    const ready =
      session.status === 'authenticated' && !session.isLoggingOut && !session.isRevalidating;
    return (
      <div data-testid="activity-screen" ref={root}>
        {session.status === 'anonymous' ? (
          'ANON'
        ) : ready && session.me ? (
          <AuthScreen key={session.scopeSeq} me={session.me} />
        ) : (
          'LOADING'
        )}
      </div>
    );
  }

  const tree = (mode: 'visible' | 'hidden') => (
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <Activity mode={mode}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </Activity>
      </QueryClientProvider>
    </MantineProvider>
  );

  const view = render(tree('visible'));
  return {
    view,
    layouts,
    getSession: () => sessionRef!,
    screenText: () => screen.getByTestId('activity-screen').textContent,
    counters: () => {
      const { endSeq, signInSeq, scopeSeq } = sessionRef!;
      return { endSeq, signInSeq, scopeSeq };
    },
    setMode: (mode: 'visible' | 'hidden') => view.rerender(tree(mode)),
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
      makeMe({
        id: 41,
        full_name: 'Replaced User 41',
        email: 'replaced41@example.com',
        phone: '0900000411',
        team_id: 411,
      }),
      makeMe({
        id: 41,
        full_name: 'Confirmed User 41 From GET',
        email: 'confirmed41@example.com',
        phone: '0900000412',
        team_id: 412,
      }),
    ],
    [
      'đổi phạm vi cùng người',
      makeMe({
        permissions: ['equipment.view'],
        full_name: 'Replaced Same User',
        email: 'replaced10@example.com',
        phone: '0900000101',
        team_id: 201,
      }),
      makeMe({
        permissions: ['equipment.view'],
        full_name: 'Confirmed Same User From GET',
        email: 'confirmed10@example.com',
        phone: '0900000102',
        team_id: 202,
      }),
    ],
  ])(
    'replaceSession chạy khi GET dựng lại còn trên mạng (%s) -> GET cũ không bỏ che, GET mới trả dữ liệu phân biệt quyết định và tăng scopeSeq lên 1',
    async (_label, replacedMe, confirmedMe) => {
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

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
      makeMe({
        permissions: ['equipment.view'],
        full_name: 'Replaced Scope',
        email: 'rscope@example.com',
        phone: '0900000111',
        team_id: 211,
      }),
      makeMe({
        permissions: ['equipment.view'],
        full_name: 'Confirmed Scope From GET',
        email: 'cscope@example.com',
        phone: '0900000112',
        team_id: 212,
      }),
    ],
    [
      'khác người',
      makeMe({
        id: 43,
        full_name: 'Replaced User 43',
        email: 'replaced43@example.com',
        phone: '0900000431',
        team_id: 431,
      }),
      makeMe({
        id: 43,
        full_name: 'Confirmed User 43 From GET',
        email: 'confirmed43@example.com',
        phone: '0900000432',
        team_id: 432,
      }),
    ],
  ])(
    'replaceSession chạy khi GET dựng lại đã về và apply đang chờ clearScope (%s) -> luôn bỏ che sau GET mới trả dữ liệu phân biệt, tăng scopeSeq lên 1',
    async (_label, replacedMe, confirmedMe) => {
      const scopeOne = makeMe({ permissions: ['customer.view'] });
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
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

      await act(async () => {
        await flushTurn();
      });
      expect(queue.getCount()).toBe(2);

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
      useLayoutEffect(() => {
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

      // 2. Yêu cầu dò bắt đầu SAU pagehide #2 mà TRƯỚC pageshow #2 -> 0 GET tới khi phục hồi (S3)
      let preShowPromise!: Promise<MeDto | null>;
      act(() => {
        preShowPromise = sessionRef!.refreshSession();
      });
      await act(async () => {
        await flushTurn();
      });
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(2);

      // 3. Đi tiếp tới pageshow #2 -> nhập vào batch đang chờ, hỏi đúng 1 GET mới (#3) rồi bỏ che
      const confirmedAfterShow2 = makeMe({
        full_name: 'Confirmed After PageShow 2',
        email: 'after-show2@example.com',
        phone: '0900000222',
        team_id: 222,
      });
      const get3 = queue.ensure(3);
      act(() => {
        dispatchPageShow(true);
      });
      await get3.started.promise;
      expect(isCoverActive()).toBe(true);
      expect(queue.getCount()).toBe(3);

      let resolvedPreShow: MeDto | null = null;
      await act(async () => {
        await queue.settleEntry(3, HttpResponse.json(confirmedAfterShow2));
        resolvedPreShow = await preShowPromise;
      });
      await waitFor(() => expect(isCoverActive()).toBe(false));
      expect(queue.getCount()).toBe(3);
      expectSafe(
        sameMeDto(resolvedPreShow, confirmedAfterShow2),
        'refreshSession đang chờ lúc ẩn phải nhận đúng hồ sơ từ GET sau pageshow',
      );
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
              expect(get3.coveredOnSettle, scenario.name).toBe(false);
            } else {
              dispatchPageHide(true);
              dispatchPageShow(true);
              // Nhả phản hồi HTTP trước khi React commit để xác nhận thuộc tính che vẫn còn ngay trong callback nhận phản hồi (M1)
              get3.response.resolve(scenario.staleResponse());
              await get3.settled.promise;
              expect(get3.coveredOnSettle, scenario.name).toBe(true);
              await act(async () => {
                await flushTurn();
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

        // pageshow -> ở màn lỗi khởi động nên bỏ che và drain cũ tỉnh dậy hỏi đúng 1 GET #4 quyết định (S3)
        const get4 = queue.ensure(4);
        act(() => {
          dispatchPageShow(true);
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        await get4.started.promise;
        expect(queue.getCount()).toBe(4);
        await act(async () => {
          await queue.settleEntry(
            4,
            HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Still down' }, { status: 500 }),
          );
        });
        expect(queue.getCount()).toBe(4);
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
      'che lần hai trong lúc GET xác nhận sau login đang bay (%s) -> bỏ GET cũ (200 cùng người, 200 khác người, 401, 500), đúng 1 GET sau pageshow #2 quyết định (S3 / M14)',
      async (_label, timing) => {
        const postUser = makeMe({ id: 57, csrf_token: 'csrf-post-57' });
        const staleOther = makeMe({ id: 56, csrf_token: 'csrf-stale-56' });
        const freshFinal = makeMe({ id: 58, csrf_token: 'csrf-fresh-58' });

        for (const staleOutcome of ['200-same', '200-other', '401', '500'] as const) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          const queue = setupMeQueue(
            () => HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
            { ignoreAbort: true },
          );
          const loginStarted = createDeferred<void>();
          const loginDeferred = createDeferred<Response>();
          server.use(
            mswHttp.post('*/api/v1/auth/login', async () => {
              loginStarted.resolve();
              return loginDeferred.promise;
            }),
          );

          const loginBroadcasts: string[] = [];
          const listenerTab = new BroadcastChannel('vpm-session');
          listenerTab.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
            if (event.data?.type) loginBroadcasts.push(event.data.type);
          });

          let confirmed = false;
          const { view, getSession, hasUnverifiedRender } = renderAuthHarness({
            isConfirmed: () => confirmed,
          });
          await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
          const leakPost = watchDomLeak('ID:57');
          const leakStaleOther = watchDomLeak('ID:56');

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
            expect(queue.getCount(), staleOutcome).toBe(2);

            // Lần che #2 trong lúc GET #2 đang bay
            act(() => {
              dispatchPageHide(true);
            });
            expect(isCoverActive()).toBe(true);

            const staleResp =
              staleOutcome === '200-same'
                ? HttpResponse.json(postUser)
                : staleOutcome === '200-other'
                  ? HttpResponse.json(staleOther)
                  : HttpResponse.json(
                      { code: staleOutcome === '401' ? 'UNAUTHENTICATED' : 'INTERNAL_ERROR' },
                      { status: staleOutcome === '401' ? 401 : 500 },
                    );

            if (timing === 'beforeShow2') {
              // GET #2 về TRƯỚC pageshow #2 -> bị bỏ (kể cả 401, 200 khác người, 500), 0 GET mới trước pageshow #2
              await act(async () => {
                await queue.settleEntry(2, staleResp);
              });
              expect(isCoverActive(), staleOutcome).toBe(true);
              expect(queue.getCount(), staleOutcome).toBe(2);
              expect(screen.queryByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeNull();
              expect(hasUnverifiedRender(), staleOutcome).toBe(false);

              // pageshow #2 -> đúng 1 GET #3 mới quyết định (kể cả sau GET #2 trả 401)
              const get3 = queue.ensure(3);
              act(() => {
                dispatchPageShow(true);
              });
              await get3.started.promise;
              expect(isCoverActive(), staleOutcome).toBe(true);
              expect(queue.getCount(), staleOutcome).toBe(3);

              confirmed = true;
              await act(async () => {
                await queue.settleEntry(3, HttpResponse.json(freshFinal));
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(queue.getCount(), staleOutcome).toBe(3);
              expect(getSession().scopeSeq, staleOutcome).toBe(1);
              assertMeEqual(getSession(), freshFinal);
              expect(getSession().signInSeq, staleOutcome).toBe(1);
              expect(loginBroadcasts, staleOutcome).toEqual(['login']);
            } else {
              // pageshow #2 chạy khi GET #2 vẫn đang bay. HTTP bỏ qua tín hiệu hủy nên drain còn đợi
              // chính GET #2: GET #3 chưa bắt đầu cho tới khi kết quả cũ thật sự về tới drain.
              const get3 = queue.ensure(3);
              act(() => {
                dispatchPageShow(true);
              });
              await act(async () => {
                await flushTurn();
              });
              expect(get2.signal?.aborted, staleOutcome).toBe(true);
              expect(isCoverActive(), staleOutcome).toBe(true);
              expect(queue.getCount(), staleOutcome).toBe(2);

              await act(async () => {
                await queue.settleEntry(2, staleResp);
              });
              await waitFor(() => expect(queue.getCount(), staleOutcome).toBe(3));
              await get3.started.promise;
              expect(isCoverActive(), staleOutcome).toBe(true);
              expect(screen.queryByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeNull();
              expect(screen.queryByTestId('anon-screen'), staleOutcome).toBeNull();
              expect(getSession().signInSeq, staleOutcome).toBe(1);
              expect(hasUnverifiedRender(), staleOutcome).toBe(false);

              confirmed = true;
              await act(async () => {
                await queue.settleEntry(3, HttpResponse.json(freshFinal));
              });
              await waitFor(() => expect(isCoverActive()).toBe(false));
              expect(queue.getCount(), staleOutcome).toBe(3);
              expect(getSession().scopeSeq, staleOutcome).toBe(1);
              assertMeEqual(getSession(), freshFinal);
              expect(getSession().signInSeq, staleOutcome).toBe(1);
              expect(loginBroadcasts, staleOutcome).toEqual(['login']);
            }

            expect(hasUnverifiedRender(), staleOutcome).toBe(false);
            leakPost.checkNow();
            expect(leakPost.hasLeaked(), staleOutcome).toBe(false);
            leakStaleOther.checkNow();
            expect(leakStaleOther.hasLeaked(), staleOutcome).toBe(false);
          } finally {
            loginDeferred.resolve(HttpResponse.json({ user: postUser }));
            queue.releaseAll();
            listenerTab.close();
            leakPost.disconnect();
            leakStaleOther.disconnect();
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

    it('PUT hồ sơ cùng phạm vi về đúng lúc chờ React bỏ che -> PUT, GET 1, GET 2 trả ba hồ sơ khác nhau; trả về và hiện đúng hồ sơ GET cuối (M2)', async () => {
      const putProfile = makeMe({
        full_name: 'Profile From PUT',
        email: 'put-profile@example.com',
        phone: '0900000701',
        username: 'put.profile',
        locale: 'en',
        team_id: 701,
      });
      const get1Profile = makeMe({
        full_name: 'Profile From GET 1',
        email: 'get1-profile@example.com',
        phone: '0900000702',
        username: 'get1.profile',
        locale: 'en',
        team_id: 702,
      });
      const get2Profile = makeMe({
        full_name: 'Profile From GET 2',
        email: 'get2-profile@example.com',
        phone: '0900000703',
        username: 'get2.profile',
        locale: 'vi',
        team_id: 703,
      });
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
            full_name: 'Profile From PUT',
            email: 'put-profile@example.com',
            phone: '0900000701',
            locale: 'en',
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
        putDeferred.resolve(HttpResponse.json(putProfile));
        await get3.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(get1Profile));
        });
        await get4.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        confirmed = true;
        let returnedProfile: MeDto | null = null;
        await act(async () => {
          await queue.settleEntry(4, HttpResponse.json(get2Profile));
          returnedProfile = await putPromise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        // 1 boot + 1 restore đầu + 2 GET sau PUT (restore + write) = 4
        expect(queue.getCount()).toBe(4);
        expectSafe(
          sameMeDto(returnedProfile, get2Profile),
          'updateProfile phải trả về đúng hồ sơ từ GET cuối cùng',
        );
        assertMeEqual(getSession(), get2Profile);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        putDeferred.resolve(HttpResponse.json(putProfile));
        queue.releaseAll();
      }
    });

    it('PUT hồ sơ đổi phạm vi (dọn xong) về lúc chờ React bỏ che -> giữ che suốt clearScope, trả và hiện hồ sơ GET cuối dù GET lại đổi phạm vi lần nữa, scopeSeq tăng đúng mỗi lần dọn (M2)', async () => {
      const putScopeChanged = makeMe({
        full_name: 'PUT Scope Changed',
        email: 'put-scope@example.com',
        phone: '0900000711',
        username: 'put.scope',
        locale: 'vi',
        team_id: 711,
        roles: ['TECH'],
        stations: { all: false, ids: [3, 4] },
        permissions: ['customer.view'],
      });
      const confirmedScopeChanged = makeMe({
        full_name: 'GET Confirmed Scope Changed',
        email: 'get-scope@example.com',
        phone: '0900000712',
        username: 'get.scope',
        locale: 'en',
        must_change_password: true,
        team_id: 712,
        roles: ['ADMIN', 'COORD'],
        stations: { all: true, ids: [] },
        permissions: ['equipment.view'],
      });
      const putDeferred = createDeferred<Response>();
      const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
      server.use(mswHttp.put('*/api/v1/me', () => putDeferred.promise));

      let confirmed = true;
      const { getSession, hasUnverifiedRender } = renderAuthHarness({
        isConfirmed: () => confirmed,
      });
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));
      expect(getSession().scopeSeq).toBe(0);

      const cancelStarted = createDeferred<void>();
      const cancelGate = createDeferred<void>();
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        cancelStarted.resolve();
        await cancelGate.promise;
        await origCancel(...args);
      });

      try {
        let putPromise!: Promise<MeDto | null>;
        act(() => {
          putPromise = getSession().updateProfile({
            full_name: 'PUT Scope Changed',
            email: 'put-scope@example.com',
            phone: '0900000711',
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

        get2.response.resolve(HttpResponse.json(makeMe()));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        putDeferred.resolve(HttpResponse.json(putScopeChanged));
        await cancelStarted.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        const get3 = queue.ensure(3);
        await act(async () => {
          cancelGate.resolve();
          await cancelGate.promise;
        });
        await get3.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);

        confirmed = true;
        let returnedProfile: MeDto | null = null;
        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedScopeChanged));
          returnedProfile = await putPromise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(2);
        expectSafe(
          sameMeDto(returnedProfile, confirmedScopeChanged),
          'updateProfile đổi phạm vi phải trả về đúng hồ sơ GET xác nhận',
        );
        assertMeEqual(getSession(), confirmedScopeChanged);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        cancelGate.resolve();
        putDeferred.resolve(HttpResponse.json(putScopeChanged));
        queue.releaseAll();
      }
    });

    // Hai trường danh tính: GET khác PUT thì đã là phiên khác, nên người gọi cũ chỉ được nhận null.
    it.each([
      ['id', makeMe({ id: 11, csrf_token: 'csrf-restore-10' })],
      ['csrf_token', makeMe({ csrf_token: 'csrf-restore-rotated' })],
    ])(
      'PUT hồ sơ đạt nhưng GET cuối khác riêng %s -> updateProfile trả null, phiên đúng đủ trường của GET (A1)',
      async (_field, confirmedOther) => {
        const queue = setupMeQueue(() => HttpResponse.json(makeMe()));
        let putCount = 0;
        server.use(
          mswHttp.put('*/api/v1/me', () => {
            putCount += 1;
            return HttpResponse.json(makeMe({ full_name: 'Put Before Switch' }));
          }),
        );
        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

        try {
          const get2 = queue.ensure(2);
          let putPromise!: Promise<MeDto | null>;
          act(() => {
            putPromise = getSession().updateProfile({
              full_name: 'Put Before Switch',
              email: null,
              phone: null,
              locale: 'vi',
            });
          });
          await get2.started.promise;
          let returnedNull = false;
          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(confirmedOther));
            returnedNull = (await putPromise) === null;
          });
          expectSafe(returnedNull, 'updateProfile không được trả hồ sơ khi phiên đã là phiên khác');
          await waitFor(() => expect(getSession().scopeSeq).toBe(1));
          assertMeEqual(getSession(), confirmedOther);
          expect([putCount, queue.getCount()]).toEqual([1, 2]);
        } finally {
          queue.releaseAll();
        }
      },
    );

    it('PUT hồ sơ đổi phạm vi (dọn lỗi) về lúc chờ React bỏ che -> updateProfile báo lỗi, không kẹt che, GET xác nhận phục hồi và vào hồ sơ mới (M2)', async () => {
      const userA = makeMe();
      const putScopeChanged = makeMe({
        full_name: 'PUT Scope Fail',
        email: 'put-scope-fail@example.com',
        phone: '0900000721',
        username: 'put.fail',
        locale: 'vi',
        team_id: 721,
        roles: ['TECH'],
        stations: { all: false, ids: [3, 4] },
        permissions: ['customer.view'],
      });
      const confirmedAfterFail = makeMe({
        full_name: 'Confirmed After PUT Clear Fail',
        email: 'get-scope-fail@example.com',
        phone: '0900000722',
        username: 'get.after.fail',
        locale: 'en',
        team_id: 722,
        roles: ['ADMIN', 'COORD'],
        stations: { all: true, ids: [] },
        permissions: ['equipment.view'],
      });
      const putDeferred = createDeferred<Response>();
      const queue = setupMeQueue(() => HttpResponse.json(userA));
      server.use(mswHttp.put('*/api/v1/me', () => putDeferred.promise));

      let confirmed = true;
      const { getSession, hasUnverifiedRender } = renderAuthHarness({
        isConfirmed: () => confirmed,
      });
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:10'));

      let failOnce = true;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('cancelQueries failed on PUT');
        }
        await origCancel(...args);
      });

      try {
        let putPromise!: Promise<MeDto | null>;
        act(() => {
          putPromise = getSession().updateProfile({
            full_name: 'PUT Scope Fail',
            email: 'put-scope-fail@example.com',
            phone: '0900000721',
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

        get2.response.resolve(HttpResponse.json(userA));
        await get2.settled.promise;
        await Promise.resolve();
        expect(isCoverActive()).toBe(true);

        const get3 = queue.ensure(3);
        putDeferred.resolve(HttpResponse.json(putScopeChanged));
        // Không dùng `rejects`: nếu lỗi bị nuốt thì nó in cả hồ sơ trả về.
        const rejectedByClear = await putPromise.then(
          () => false,
          (error: unknown) =>
            error instanceof Error && error.message === 'cancelQueries failed on PUT',
        );
        expectSafe(rejectedByClear, 'updateProfile phải báo đúng lỗi dọn phạm vi');
        await get3.started.promise;
        expect(isCoverActive()).toBe(true);
        expect(hasUnverifiedRender()).toBe(false);

        confirmed = true;
        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(confirmedAfterFail));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);
        assertMeEqual(getSession(), confirmedAfterFail);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        putDeferred.resolve(HttpResponse.json(putScopeChanged));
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

          // Kiểm tra CSRF NGAY lúc đang che sau khi dọn lỗi, TRƯỚC KHI GET #3 trả lời (A1)
          await http.request('POST', '/csrf-check', { body: { ok: true } });
          expectSafe(
            capturedWriteCsrf === userA.csrf_token,
            'Header X-CSRF-Token phải được trả ngay về mã của A khi clearScope(B) lỗi lúc đang che, trước GET kế tiếp',
          );
          capturedWriteCsrf = null;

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

  describe('S1–S5: gộp cập nhật React, CSRF không tăng thế hệ, GET chỉ gửi khi phục hồi, dọn hỏng probe và chặn signOut khi chuyển người', () => {
    it('S1: màn đăng nhập đã bỏ che, POST cũ và GET xác nhận về trong cùng một act -> màn hết che (M15 / A4)', async () => {
      const postUser = makeMe({ id: 81, csrf_token: 'csrf-post-81' });
      const confirmedUser = makeMe({ id: 81, csrf_token: 'csrf-post-81', full_name: 'Same S1' });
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

      try {
        let signInPromise!: Promise<void>;
        act(() => {
          signInPromise = getSession().signIn({
            username: 'tester',
            password: 'test-password',
          });
        });
        await loginStarted.promise;

        // Che rồi bỏ che màn đăng nhập -> verifiedCover = 1, coverSeq = 1
        act(() => {
          dispatchPageHide(true);
          dispatchPageShow(true);
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));

        // Nhả cả POST cũ lẫn GET xác nhận trong CÙNG MỘT act (không ép commit trung gian)
        const get2 = queue.ensure(2);
        await act(async () => {
          loginDeferred.resolve(HttpResponse.json({ user: postUser }));
          await signInPromise;
          await get2.started.promise;
          confirmed = true;
          await queue.settleEntry(2, HttpResponse.json(confirmedUser));
        });

        expect(isCoverActive()).toBe(false);
        expect(queue.getCount()).toBe(2);
        expect(getSession().signInSeq).toBe(1);
        assertMeEqual(getSession(), confirmedUser);
        expect(hasUnverifiedRender()).toBe(false);
      } finally {
        loginDeferred.resolve(HttpResponse.json({ user: postUser }));
        queue.releaseAll();
      }
    });

    it.each(['401', '403-pcr'] as const)(
      'S2: lệnh nghiệp vụ đang chờ -> GET /me cùng người cùng mã -> lệnh trả %s vẫn có hiệu lực (M16 / A2)',
      async (bizStatus) => {
        const userA = makeMe({ id: 82, csrf_token: 'csrf-s2-82' });
        const lockedA = makeMe({
          id: 82,
          csrf_token: 'csrf-s2-82',
          must_change_password: true,
        });
        const queue = setupMeQueue(() => HttpResponse.json(userA));
        const bizStarted = createDeferred<void>();
        const bizDeferred = createDeferred<Response>();
        server.use(
          mswHttp.get('*/api/v1/biz-in-flight', async () => {
            bizStarted.resolve();
            return bizDeferred.promise;
          }),
        );

        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:82'));

        try {
          const bizPromise = http.request('GET', '/biz-in-flight').catch((err: unknown) => err);
          await bizStarted.promise;

          // GET /me trả cùng người, cùng mã CSRF, cùng phạm vi -> không được tăng thế hệ HTTP
          const get2 = queue.ensure(2);
          let refreshPromise!: Promise<MeDto | null>;
          act(() => {
            refreshPromise = getSession().refreshSession();
          });
          await get2.started.promise;
          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userA));
            await refreshPromise;
          });
          expect(queue.getCount()).toBe(2);

          if (bizStatus === '401') {
            bizDeferred.resolve(
              HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
            );
            const err = await bizPromise;
            expect(err).toBeInstanceOf(ApiRequestError);
            await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
            expectSafe(getSession().status === 'anonymous', '401 cùng phiên phải đưa về anonymous');
            expect(getSession().endReason).toBe('expired');
          } else {
            const get3 = queue.ensure(3);
            bizDeferred.resolve(
              HttpResponse.json(
                { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Must change' },
                { status: 403 },
              ),
            );
            const err = await bizPromise;
            expect(err).toBeInstanceOf(ApiRequestError);
            await get3.started.promise;
            expect(queue.getCount()).toBe(3);
            await waitFor(() => expect(screen.getByTestId('loading-screen')).toBeTruthy());

            await act(async () => {
              await queue.settleEntry(3, HttpResponse.json(lockedA));
            });
            await waitFor(() => expect(getSession().me?.must_change_password).toBe(true));
            assertMeEqual(getSession(), lockedA);
          }
        } finally {
          bizDeferred.resolve(HttpResponse.json({ ok: true }));
          queue.releaseAll();
        }
      },
    );

    it.each([
      ['đổi người (khác mã CSRF)', makeMe({ id: 83, csrf_token: 'csrf-s2-83' })],
      [
        'đổi phạm vi cùng người (cùng mã CSRF)',
        makeMe({
          id: 82,
          csrf_token: 'csrf-s2-82',
          permissions: ['customer.view'],
          full_name: 'Scope Changed Same Csrf',
        }),
      ],
    ])(
      'S2: khi phiên thật sự đổi (%s) -> phản hồi 401 và 403 PASSWORD_CHANGE_REQUIRED của lệnh cũ đều bị bỏ',
      async (_label, nextUser) => {
        for (const bizStatus of ['401', '403-pcr'] as const) {
          server.resetHandlers();
          queryClient.clear();
          http.setCsrfToken(null);
          delete document.documentElement.dataset.vpmCovered;
          vi.restoreAllMocks();

          const userA = makeMe({ id: 82, csrf_token: 'csrf-s2-82' });
          const queue = setupMeQueue(() => HttpResponse.json(userA));
          const bizStarted = createDeferred<void>();
          const bizDeferred = createDeferred<Response>();
          server.use(
            mswHttp.get('*/api/v1/biz-old-gen', async () => {
              bizStarted.resolve();
              return bizDeferred.promise;
            }),
          );

          const { view, getSession } = renderAuthHarness();
          await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:82'));

          try {
            const bizPromise = http.request('GET', '/biz-old-gen').catch((err: unknown) => err);
            await bizStarted.promise;

            const get2 = queue.ensure(2);
            let refreshPromise!: Promise<MeDto | null>;
            act(() => {
              refreshPromise = getSession().refreshSession();
            });
            await get2.started.promise;
            await act(async () => {
              await queue.settleEntry(2, HttpResponse.json(nextUser));
              await refreshPromise;
            });
            assertMeEqual(getSession(), nextUser);
            expect(getSession().scopeSeq).toBe(1);

            bizDeferred.resolve(
              bizStatus === '401'
                ? HttpResponse.json(
                    { code: 'UNAUTHENTICATED', message: 'Stale 401' },
                    { status: 401 },
                  )
                : HttpResponse.json(
                    { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Stale PCR' },
                    { status: 403 },
                  ),
            );
            await bizPromise;
            await act(async () => {
              await flushTurn();
            });

            expect(queue.getCount(), bizStatus).toBe(2);
            expect(getSession().endSeq, bizStatus).toBe(0);
            expect(getSession().isRevalidating, bizStatus).toBe(false);
            assertMeEqual(getSession(), nextUser);
          } finally {
            bizDeferred.resolve(HttpResponse.json({ ok: true }));
            queue.releaseAll();
            view.unmount();
          }
        }
      },
    );

    it('S2: ngắt provider rồi nối lại không để httpCsrf lệch với http', async () => {
      const userA = makeMe({ id: 84, csrf_token: 'csrf-remount-84' });
      let capturedWriteCsrf: string | null = null;
      let bootCount = 0;
      server.use(
        mswHttp.get('*/api/v1/me', () => {
          bootCount += 1;
          if (bootCount === 1) return HttpResponse.json(userA);
          return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 });
        }),
        mswHttp.post('*/api/v1/auth/login', () => HttpResponse.json({ user: userA })),
        mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
          capturedWriteCsrf = request.headers.get('x-csrf-token');
          return HttpResponse.json({ ok: true });
        }),
      );

      const first = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:84'));
      await http.request('POST', '/csrf-check', { body: { step: 1 } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Lần gắn đầu phải gửi đúng mã CSRF của người A',
      );

      // Ngắt provider KHÔNG gọi http.setCsrfToken(null) bên ngoài -> kiểm tra ngay http đã về null trước khi nối provider mới
      first.view.unmount();
      capturedWriteCsrf = 'sentinel';
      await http.request('POST', '/csrf-check', { body: { step: 1.5 } });
      expectSafe(
        capturedWriteCsrf === null,
        'Ngay khi ngắt provider đầu, http không được giữ lại mã CSRF cũ',
      );

      capturedWriteCsrf = 'sentinel';
      const second = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
      await http.request('POST', '/csrf-check', { body: { step: 2 } });
      expectSafe(
        capturedWriteCsrf === null,
        'Sau khi ngắt provider đầu, provider mới anonymous không được mang mã CSRF cũ',
      );

      await act(async () => {
        await second.getSession().signIn({ username: 'tester', password: 'test-password' });
      });
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:84'));
      await http.request('POST', '/csrf-check', { body: { step: 3 } });
      expectSafe(
        capturedWriteCsrf === userA.csrf_token,
        'Đăng nhập lại sau khi nối provider phải đồng bộ lại đúng mã CSRF',
      );
      second.view.unmount();
    });

    it('S3: đang ẩn (chưa có batch) mà có yêu cầu dò -> 0 GET tới khi phục hồi, pageshow phát đúng 1 GET', async () => {
      const userA = makeMe({ id: 85, csrf_token: 'csrf-s3-85' });
      const freshA = makeMe({
        id: 85,
        csrf_token: 'csrf-s3-85',
        full_name: 'Fresh After Hidden Probe',
        email: 'fresh85@example.com',
        phone: '0900000852',
        team_id: 852,
      });
      const queue = setupMeQueue(() => HttpResponse.json(userA));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:85'));
      expect(queue.getCount()).toBe(1);

      try {
        act(() => {
          dispatchPageHide(true);
        });
        expect(isCoverActive()).toBe(true);

        let refreshPromise!: Promise<MeDto | null>;
        act(() => {
          refreshPromise = getSession().refreshSession();
        });
        await act(async () => {
          await flushTurn();
        });
        expect(queue.getCount()).toBe(1);
        expect(isCoverActive()).toBe(true);

        const get2 = queue.ensure(2);
        act(() => {
          dispatchPageShow(true);
        });
        await get2.started.promise;
        expect(queue.getCount()).toBe(2);

        let resolved: MeDto | null = null;
        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(freshA));
          resolved = await refreshPromise;
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(2);
        expectSafe(
          sameMeDto(resolved, freshA),
          'Yêu cầu dò phát khi đang ẩn phải nhận đúng hồ sơ sau pageshow',
        );
        assertMeEqual(getSession(), freshA);
      } finally {
        queue.releaseAll();
      }
    });

    it('S4: đang che, GET xác nhận trả người C, cancelQueries lỗi một lần -> hiện lỗi có nút Thử lại, trả CSRF về B ngay, bấm Thử lại vào C hết che (M2 / A5 / A1)', async () => {
      const userB = makeMe({ id: 86, csrf_token: 'csrf-s4-b' });
      const userC = makeMe({ id: 87, csrf_token: 'csrf-s4-c', full_name: 'User C S4' });
      let capturedWriteCsrf: string | null = null;
      const queue = setupMeQueue(() => HttpResponse.json(userB));
      server.use(
        mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
          capturedWriteCsrf = request.headers.get('x-csrf-token');
          return HttpResponse.json({ ok: true });
        }),
      );

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:86'));

      let failOnce = true;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('cancelQueries failed once covered');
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

        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(userC));
        });

        await waitFor(() =>
          expect(screen.getByText('Đã xảy ra lỗi không xác định. Vui lòng thử lại.')).toBeTruthy(),
        );
        expect(isCoverActive()).toBe(true);
        expect(querySpinnerInCover()).toBeNull();
        expect(queue.getCount()).toBe(2);

        // Kiểm tra CSRF ngay sau khi dọn lỗi lúc đang che, TRƯỚC khi bấm Thử lại (A1)
        await http.request('POST', '/csrf-check', { body: { ok: true } });
        expectSafe(
          capturedWriteCsrf === userB.csrf_token,
          'Header X-CSRF-Token phải được trả ngay về mã của B khi dọn phạm vi sang C lỗi lúc đang che',
        );

        const get3 = queue.ensure(3);
        act(() => {
          screen.getByRole('button', { name: 'Thử lại' }).click();
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(userC));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);
        expect(getSession().isRevalidating).toBe(false);
        assertMeEqual(getSession(), userC);
      } finally {
        queue.releaseAll();
      }
    });

    it('S4: không che, GET trả người C, cancelQueries lỗi một lần -> hiện màn lỗi khởi động có nút Thử lại, bấm Thử lại vào C và không kẹt isRevalidating', async () => {
      const userB = makeMe({ id: 88, csrf_token: 'csrf-s4-uncovered-b' });
      const userC = makeMe({
        id: 89,
        csrf_token: 'csrf-s4-uncovered-c',
        full_name: 'User C Uncovered',
      });
      const queue = setupMeQueue(() => HttpResponse.json(userB));

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:88'));

      let failOnce = true;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('cancelQueries failed once uncovered');
        }
        await origCancel(...args);
      });

      try {
        const get2 = queue.ensure(2);
        let refreshPromise!: Promise<MeDto | null>;
        act(() => {
          refreshPromise = getSession().refreshSession();
        });
        await get2.started.promise;

        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(userC));
          await refreshPromise.catch(() => null);
        });

        await waitFor(() => expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy());
        expect(isCoverActive()).toBe(false);
        expect(queue.getCount()).toBe(2);

        const get3 = queue.ensure(3);
        act(() => {
          screen.getByRole('button', { name: 'Thử lại' }).click();
        });
        await get3.started.promise;
        expect(queue.getCount()).toBe(3);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(userC));
        });
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:89'));
        expect(queue.getCount()).toBe(3);
        expect(getSession().scopeSeq).toBe(1);
        expect(getSession().isRevalidating).toBe(false);
        assertMeEqual(getSession(), userC);
      } finally {
        queue.releaseAll();
      }
    });

    it.each(['covered', 'uncovered'] as const)(
      'S4: dọn hỏng mãi (%s) -> hiện lỗi, số GET không tự tăng',
      async (mode) => {
        const userB = makeMe({ id: 90, csrf_token: 'csrf-s4-loop-b' });
        const userC = makeMe({ id: 91, csrf_token: 'csrf-s4-loop-c' });
        const queue = setupMeQueue(() => HttpResponse.json(userB));

        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:90'));

        vi.spyOn(queryClient, 'cancelQueries').mockRejectedValue(new Error('always fails'));

        try {
          const get2 = queue.ensure(2);
          if (mode === 'covered') {
            act(() => {
              dispatchPageHide(true);
              dispatchPageShow(true);
            });
          } else {
            act(() => {
              void getSession()
                .refreshSession()
                .catch(() => null);
            });
          }
          await get2.started.promise;

          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userC));
          });

          if (mode === 'covered') {
            await waitFor(() =>
              expect(
                screen.getByText('Đã xảy ra lỗi không xác định. Vui lòng thử lại.'),
              ).toBeTruthy(),
            );
            expect(isCoverActive()).toBe(true);
          } else {
            await waitFor(() => expect(screen.getByText('Không thể kết nối máy chủ')).toBeTruthy());
            expect(isCoverActive()).toBe(false);
          }

          await act(async () => {
            await flushTurn();
          });
          expect(queue.getCount()).toBe(2);
        } finally {
          queue.releaseAll();
        }
      },
    );

    it.each(['resolve', 'reject'] as const)(
      'S5: đang giữ clearScope khi chuyển B -> C (%s) -> 0 lệnh đăng xuất; thả ra gửi đúng 1 lệnh mang mã CSRF của người đang ở state.me (A3)',
      async (clearOutcome) => {
        const userB = makeMe({ id: 92, csrf_token: 'csrf-s5-b' });
        const userC = makeMe({ id: 93, csrf_token: 'csrf-s5-c' });
        let logoutCount = 0;
        let capturedLogoutCsrf: string | null = null;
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
          mswHttp.post('*/api/v1/auth/logout', ({ request }) => {
            logoutCount += 1;
            capturedLogoutCsrf = request.headers.get('x-csrf-token');
            return new HttpResponse(null, { status: 204 });
          }),
        );

        const { getSession } = renderAuthHarness();
        await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());

        const cancelStarted = createDeferred<void>();
        const cancelGate = createDeferred<void>();
        let interceptOnce = true;
        const origCancel = queryClient.cancelQueries.bind(queryClient);
        vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
          if (interceptOnce) {
            interceptOnce = false;
            cancelStarted.resolve();
            await cancelGate.promise;
            if (clearOutcome === 'reject') {
              throw new Error('cancelQueries failed during signOut wait');
            }
          }
          await origCancel(...args);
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

          act(() => {
            dispatchPageHide(true);
            dispatchPageShow(true);
          });
          await waitFor(() => expect(isCoverActive()).toBe(false));

          // POST đăng nhập công bố B dưới màn che -> GET #2 xác nhận trả C -> dừng trong clearScope(C)
          const get2 = queue.ensure(2);
          await act(async () => {
            loginDeferred.resolve(HttpResponse.json({ user: userB }));
            await signInPromise;
          });
          await get2.started.promise;

          get2.response.resolve(HttpResponse.json(userC));
          await cancelStarted.promise;

          // Gọi signOut trong lúc giữ clearScope(C) -> 0 lệnh đăng xuất
          let signOutPromise!: Promise<void>;
          act(() => {
            signOutPromise = getSession().signOut();
          });
          await act(async () => {
            await flushTurn();
          });
          expect(logoutCount).toBe(0);
          expectSafe(
            capturedLogoutCsrf === null,
            'Không được gửi header đăng xuất khi clearScope còn đang giữ',
          );

          // Thả clearScope -> gửi đúng 1 lệnh đăng xuất, header khớp đúng người ở state.me
          await act(async () => {
            cancelGate.resolve();
            await signOutPromise;
          });
          expect(logoutCount).toBe(1);
          const expectedCsrf = clearOutcome === 'resolve' ? userC.csrf_token : userB.csrf_token;
          expectSafe(
            capturedLogoutCsrf === expectedCsrf,
            'Header X-CSRF-Token của lệnh đăng xuất phải khớp mã của người đang ở state.me',
          );
          await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
        } finally {
          cancelGate.resolve();
          loginDeferred.resolve(HttpResponse.json({ user: userB }));
          queue.releaseAll();
        }
      },
    );

    it.each(['resolve', 'reject'] as const)(
      'N3: signOut đang chờ dọn B -> C (%s) mà provider ngắt rồi nối lại vào D -> 0 lệnh đăng xuất, D vẫn đăng nhập (A3)',
      async (clearOutcome) => {
        const userB = makeMe({ id: 92, csrf_token: 'csrf-n3-b' });
        const userC = makeMe({ id: 93, csrf_token: 'csrf-n3-c' });
        const userD = makeMe({ id: 95, csrf_token: 'csrf-n3-d', locale: 'en' });
        const queue = setupMeQueue(() => HttpResponse.json(userB));
        let logoutCount = 0;
        server.use(
          mswHttp.post('*/api/v1/auth/logout', () => {
            logoutCount += 1;
            return new HttpResponse(null, { status: 204 });
          }),
        );
        const cancelStarted = createDeferred<void>();
        const cancelGate = createDeferred<void>();
        const origCancel = queryClient.cancelQueries.bind(queryClient);
        vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(async (...args) => {
          cancelStarted.resolve();
          await cancelGate.promise;
          if (clearOutcome === 'reject') throw new Error('cancelQueries failed after disconnect');
          await origCancel(...args);
        });

        const harness = renderActivityHarness();
        try {
          await waitFor(() => expect(harness.screenText()).toBe('ID:92'));
          act(() => {
            harness.getSession().replaceSession(userC);
          });
          await cancelStarted.promise;
          let signOutPromise!: Promise<void>;
          act(() => {
            signOutPromise = harness.getSession().signOut();
          });

          harness.setMode('hidden');
          const get2 = queue.ensure(2);
          harness.setMode('visible');
          await get2.started.promise;
          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userD));
          });
          await waitFor(() => expect(harness.screenText()).toBe('ID:95'));

          await act(async () => {
            cancelGate.resolve();
            await signOutPromise;
            await flushTurn();
          });
          expect(logoutCount).toBe(0);
          expect(queue.getCount()).toBe(2);
          expect(harness.screenText()).toBe('ID:95');
          const session = harness.getSession();
          expect([session.isLoggingOut, session.endSeq, session.logoutErrorCode]).toEqual([
            false,
            0,
            null,
          ]);
          expectSafe(sameMeDto(session.me, userD), 'Phiên D phải còn nguyên sau khi thả lệnh cũ');
        } finally {
          cancelGate.resolve();
          queue.releaseAll();
          harness.view.unmount();
        }
      },
    );

    it('M19: signOut đang chờ dọn B -> C thì bắt đầu dọn sang D -> thả lần đầu 0 lệnh đăng xuất, thả lần sau đúng 1 lệnh mang mã của D', async () => {
      const userB = makeMe({ id: 96, csrf_token: 'csrf-m19-b' });
      const userC = makeMe({ id: 97, csrf_token: 'csrf-m19-c' });
      const userD = makeMe({ id: 98, csrf_token: 'csrf-m19-d' });
      const queue = setupMeQueue(() => HttpResponse.json(userB));
      let logoutCount = 0;
      let logoutCsrf: string | null = null;
      server.use(
        mswHttp.post('*/api/v1/auth/logout', ({ request }) => {
          logoutCount += 1;
          logoutCsrf = request.headers.get('x-csrf-token');
          return new HttpResponse(null, { status: 204 });
        }),
      );

      const { getSession } = renderAuthHarness();
      await waitFor(() => expect(screen.getByTestId('auth-id').textContent).toBe('ID:96'));

      const gates = [createDeferred<void>(), createDeferred<void>()];
      let clearCount = 0;
      const origCancel = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
        const gate = gates[clearCount++];
        await gate?.promise;
        await origCancel(...args);
      });

      try {
        let signOutPromise!: Promise<void>;
        act(() => {
          getSession().replaceSession(userC);
          signOutPromise = getSession().signOut();
          getSession().replaceSession(userD);
        });
        expect(clearCount).toBe(2);

        await act(async () => {
          gates[0]!.resolve();
          await flushTurn();
          await flushTurn();
        });
        expect(logoutCount).toBe(0);

        await act(async () => {
          gates[1]!.resolve();
          await signOutPromise;
        });
        expect(logoutCount).toBe(1);
        expectSafe(logoutCsrf === userD.csrf_token, 'Lệnh đăng xuất phải mang mã CSRF của D');
        await waitFor(() => expect(screen.getByTestId('anon-screen')).toBeTruthy());
        expect(getSession().endReason).toBe('logout');
        expect(queue.getCount()).toBe(1);
      } finally {
        gates.forEach((gate) => gate.resolve());
        queue.releaseAll();
      }
    });
  });

  // Ngắt rồi nối lại cùng một provider: React chạy hàm dọn của effect nhưng giữ trạng thái cũ.
  describe('N1: ngắt provider là bỏ hẳn phiên, nối lại như mở trang mới', () => {
    it.each([
      ['có pagehide trước khi ngắt', true],
      ['không có pagehide', false],
    ])(
      '%s: lúc hiện lại không có dữ liệu của A ngay từ layout effect, đúng 1 GET boot, GET trả B thì vào B (A4)',
      async (_label, withPageHide) => {
        const userA = makeMe({ id: 94, csrf_token: 'csrf-n1-a' });
        const userB = makeMe({ id: 95, csrf_token: 'csrf-n1-b', locale: 'en' });
        const queue = setupMeQueue(() =>
          HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
        );
        server.use(mswHttp.post('*/api/v1/auth/login', () => HttpResponse.json({ user: userA })));

        const harness = renderActivityHarness();
        try {
          await waitFor(() => expect(harness.screenText()).toBe('ANON'));
          await act(async () => {
            await harness.getSession().signIn({ username: 'tester', password: 'test-password' });
          });
          await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
          expect(harness.counters()).toEqual({ endSeq: 1, signInSeq: 1, scopeSeq: 0 });
          expect(queue.getCount()).toBe(1);

          if (withPageHide) {
            act(() => {
              dispatchPageHide(true);
            });
          }
          expect(isCoverActive()).toBe(withPageHide);

          harness.setMode('hidden');
          expect(isCoverActive()).toBe(false);
          const { me, ...live } = harness.getSession().getLiveSession();
          expectSafe(me === null, 'Ngắt provider phải bỏ hồ sơ khỏi bộ nhớ');
          expect(live).toEqual({
            connected: false,
            status: 'loading',
            isLoggingOut: false,
            isRevalidating: false,
          });

          harness.layouts.length = 0;
          const get2 = queue.ensure(2);
          harness.setMode('visible');
          expect(harness.layouts.length).toBeGreaterThan(0);
          expect([...new Set(harness.layouts)]).toEqual(['LOADING']);
          expect(isCoverActive()).toBe(false);
          await get2.started.promise;
          expect(queue.getCount()).toBe(2);
          expect(harness.counters()).toEqual({ endSeq: 1, signInSeq: 1, scopeSeq: 1 });

          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userB));
          });
          await waitFor(() => expect(harness.screenText()).toBe('ID:95'));
          expect([...new Set(harness.layouts)]).toEqual(['LOADING', 'ID:95']);
          expect(isCoverActive()).toBe(false);
          expect(queue.getCount()).toBe(2);
          expect(harness.counters()).toEqual({ endSeq: 1, signInSeq: 1, scopeSeq: 1 });
          expectSafe(
            sameMeDto(harness.getSession().me, userB),
            'Sau khi nối lại, phiên phải đúng hồ sơ của GET boot',
          );
        } finally {
          queue.releaseAll();
          harness.view.unmount();
        }
      },
    );

    it('nối lại lúc trang còn ẩn, GET boot đạt, rồi pageshow mới tới -> che lại và hỏi đúng 1 GET nữa mới hết che (M18)', async () => {
      const userA = makeMe({ id: 94, csrf_token: 'csrf-m18-a' });
      const freshA = makeMe({
        id: 94,
        csrf_token: 'csrf-m18-a',
        full_name: 'Fresh After Restore',
        username: 'fresh.94',
        email: 'fresh94@example.com',
        phone: '0900000942',
        locale: 'en',
        team_id: 942,
      });
      let writeCsrf: string | null = null;
      const queue = setupMeQueue(() => HttpResponse.json(userA));
      server.use(
        mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
          writeCsrf = request.headers.get('x-csrf-token');
          return HttpResponse.json({ ok: true });
        }),
      );

      const harness = renderActivityHarness();
      try {
        await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
        act(() => {
          dispatchPageHide(true);
        });
        harness.setMode('hidden');

        const get2 = queue.ensure(2);
        harness.setMode('visible');
        await get2.started.promise;
        await act(async () => {
          await queue.settleEntry(2, HttpResponse.json(userA));
        });
        await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
        expect(isCoverActive()).toBe(false);
        expect(queue.getCount()).toBe(2);

        const get3 = queue.ensure(3);
        act(() => {
          dispatchPageShow(true);
        });
        expect(isCoverActive()).toBe(true);
        await get3.started.promise;
        await act(async () => {
          await flushTurn();
        });
        expect(isCoverActive()).toBe(true);
        expect(queue.getCount()).toBe(3);

        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(freshA));
        });
        await waitFor(() => expect(isCoverActive()).toBe(false));
        expect(queue.getCount()).toBe(3);
        expect(harness.counters()).toEqual({ endSeq: 0, signInSeq: 0, scopeSeq: 1 });
        expectSafe(
          sameMeDto(harness.getSession().me, freshA),
          'Hết che thì phiên phải đúng hồ sơ của GET sau pageshow',
        );
        await http.request('POST', '/csrf-check', { body: { ok: true } });
        expectSafe(writeCsrf === freshA.csrf_token, 'Lệnh ghi sau khi nối lại phải mang mã của A');
      } finally {
        queue.releaseAll();
        harness.view.unmount();
      }
    });

    it.each(['401', '403-pcr'] as const)(
      'nối lại đúng người A: 0 yêu cầu nghiệp vụ trước khi boot xong, phản hồi cũ bị bỏ, lệnh mới trả %s có hiệu lực (A2)',
      async (bizStatus) => {
        const userA = makeMe({ id: 94, csrf_token: 'csrf-a2-a' });
        const lockedA = makeMe({ id: 94, csrf_token: 'csrf-a2-a', must_change_password: true });
        const failure = () =>
          bizStatus === '401'
            ? HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 })
            : HttpResponse.json(
                { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Must change' },
                { status: 403 },
              );
        const queue = setupMeQueue(() => HttpResponse.json(userA));
        const oldStarted = createDeferred<void>();
        const oldResponse = createDeferred<Response>();
        let screenLoads = 0;
        let writeCsrf: string | null = 'unset';
        server.use(
          mswHttp.get('*/api/v1/screen-data', () => {
            screenLoads += 1;
            return HttpResponse.json({ ok: true });
          }),
          mswHttp.get('*/api/v1/biz-old', () => {
            oldStarted.resolve();
            return oldResponse.promise;
          }),
          mswHttp.get('*/api/v1/biz-new', failure),
          mswHttp.post('*/api/v1/csrf-check', ({ request }) => {
            writeCsrf = request.headers.get('x-csrf-token');
            return HttpResponse.json({ ok: true });
          }),
        );
        const isRejected = (path: string) =>
          http.request('GET', path).then(
            () => false,
            (error: unknown) => error instanceof ApiRequestError,
          );

        const harness = renderActivityHarness({
          onAuthScreen: () => void http.request('GET', '/screen-data').catch(() => null),
        });
        try {
          await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
          await waitFor(() => expect(screenLoads).toBe(1));
          const oldBiz = isRejected('/biz-old');
          await oldStarted.promise;

          harness.setMode('hidden');
          const get2 = queue.ensure(2);
          harness.setMode('visible');
          await get2.started.promise;
          await http.request('POST', '/csrf-check', { body: { ok: true } });
          expectSafe(writeCsrf === null, 'Trước khi boot xong, http không được giữ mã CSRF cũ');
          expect(screenLoads).toBe(1);

          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userA));
          });
          await waitFor(() => expect(screenLoads).toBe(2));

          // Phản hồi của lần nối trước không được động tới phiên vừa xác nhận.
          await act(async () => {
            oldResponse.resolve(failure());
            expect(await oldBiz).toBe(true);
            await flushTurn();
          });
          expect(harness.screenText()).toBe('ID:94');
          expect(queue.getCount()).toBe(2);
          expect(harness.counters()).toEqual({ endSeq: 0, signInSeq: 0, scopeSeq: 1 });

          const get3 = queue.ensure(3);
          await act(async () => {
            expect(await isRejected('/biz-new')).toBe(true);
          });
          if (bizStatus === '401') {
            await waitFor(() => expect(harness.screenText()).toBe('ANON'));
            expect(harness.getSession().endReason).toBe('expired');
            expect(harness.counters()).toEqual({ endSeq: 1, signInSeq: 0, scopeSeq: 2 });
            expect(queue.getCount()).toBe(2);
          } else {
            await get3.started.promise;
            expect(harness.screenText()).toBe('LOADING');
            await act(async () => {
              await queue.settleEntry(3, HttpResponse.json(lockedA));
            });
            await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
            expect(queue.getCount()).toBe(3);
            expectSafe(
              sameMeDto(harness.getSession().me, lockedA),
              'Phiên phải chuyển sang bắt buộc đổi mật khẩu',
            );
          }
        } finally {
          oldResponse.resolve(HttpResponse.json({ ok: true }));
          queue.releaseAll();
          harness.view.unmount();
        }
      },
    );

    it.each([
      ['cache đã có danh sách của trạm cũ', 'cached'],
      ['ngắt lúc clearScope đang chờ cancelQueries', 'clearing'],
      ['GET danh sách của phiên cũ trả 200 sau khi nối lại', 'pending'],
    ] as const)(
      'nối lại cùng người nhưng khác trạm, %s -> không dựng và không ghi lại dữ liệu trạm cũ',
      async (_label, timing) => {
        const atStation = (id: number) =>
          makeMe({ id: 94, csrf_token: 'csrf-cache-a', stations: { all: false, ids: [id] } });
        const queue = setupMeQueue(() => HttpResponse.json(atStation(1)));
        const oldList = createDeferred<string>();
        const oldListStarted = createDeferred<void>();
        const cancelStarted = createDeferred<void>();
        const cancelGate = createDeferred<void>();
        const listKey = ['equipment', 'listEquipment', 94, null];
        const seen: string[] = [];

        // Khóa cache của kho chỉ có mã người, không có phạm vi trạm.
        function EquipmentList({ stationId }: { stationId: number }) {
          const { data } = useQuery({
            queryKey: listKey,
            queryFn: () => {
              if (stationId !== 1) return Promise.resolve(`list-${stationId}`);
              oldListStarted.resolve();
              return timing === 'pending' ? oldList.promise : Promise.resolve('list-1');
            },
          });
          const text = `station-${stationId}:${data ?? 'none'}`;
          useLayoutEffect(() => {
            seen.push(text);
          });
          return <>{text}</>;
        }

        const harness = renderActivityHarness({
          authContent: (me) => <EquipmentList stationId={me.stations.ids[0]!} />,
        });
        try {
          await oldListStarted.promise;
          const before = timing === 'pending' ? 'station-1:none' : 'station-1:list-1';
          await waitFor(() => expect(harness.screenText()).toBe(before));

          if (timing === 'clearing') {
            const origCancel = queryClient.cancelQueries.bind(queryClient);
            vi.spyOn(queryClient, 'cancelQueries').mockImplementationOnce(async (...args) => {
              cancelStarted.resolve();
              await cancelGate.promise;
              await origCancel(...args);
            });
            act(() => {
              harness.getSession().replaceSession(atStation(3));
            });
            await cancelStarted.promise;
          }

          harness.setMode('hidden');
          expect(queryClient.getQueryCache().getAll().length).toBe(0);
          seen.length = 0;
          const get2 = queue.ensure(2);
          harness.setMode('visible');
          await get2.started.promise;
          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(atStation(2)));
          });
          await waitFor(() => expect(harness.screenText()).toBe('station-2:list-2'));

          // Thả nốt việc của lần nối trước: không ghi đè, cũng không dọn mất cache mới.
          await act(async () => {
            oldList.resolve('list-1');
            cancelGate.resolve();
            await flushTurn();
            await flushTurn();
          });
          expect(harness.screenText()).toBe('station-2:list-2');
          expect(queryClient.getQueryData(listKey)).toBe('list-2');
          expect([...new Set(seen)]).toEqual(['station-2:none', 'station-2:list-2']);
          expect(queue.getCount()).toBe(2);
          expect(harness.counters()).toEqual({ endSeq: 0, signInSeq: 0, scopeSeq: 1 });
        } finally {
          oldList.resolve('list-1');
          cancelGate.resolve();
          queue.releaseAll();
          harness.view.unmount();
        }
      },
    );

    it.each([
      ['204', () => new HttpResponse(null, { status: 204 })],
      ['401', () => HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'x' }, { status: 401 })],
      ['500', () => HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500 })],
    ])(
      'POST đăng xuất của A đang bay thì ngắt, nối lại vào D, POST cũ trả %s -> D vẫn đăng nhập và dùng được (M21)',
      async (_status, logoutResponse) => {
        const userA = makeMe({ id: 94, csrf_token: 'csrf-m21-a' });
        const userD = makeMe({ id: 95, csrf_token: 'csrf-m21-d' });
        const queue = setupMeQueue(() => HttpResponse.json(userA));
        const logoutStarted = createDeferred<void>();
        const logoutDeferred = createDeferred<Response>();
        let logoutCount = 0;
        const bizCsrf: (string | null)[] = [];
        server.use(
          mswHttp.post('*/api/v1/auth/logout', () => {
            logoutCount += 1;
            logoutStarted.resolve();
            return logoutDeferred.promise;
          }),
          mswHttp.post('*/api/v1/biz', ({ request }) => {
            bizCsrf.push(request.headers.get('x-csrf-token'));
            return HttpResponse.json({ ok: true });
          }),
        );
        const events: string[] = [];
        const otherTab = new BroadcastChannel('vpm-session');
        otherTab.addEventListener('message', (event: MessageEvent<{ type: string }>) => {
          events.push(event.data.type);
        });

        const harness = renderActivityHarness();
        try {
          await waitFor(() => expect(harness.screenText()).toBe('ID:94'));
          let signOutPromise!: Promise<void>;
          act(() => {
            signOutPromise = harness.getSession().signOut();
          });
          await logoutStarted.promise;
          expect(harness.getSession().isLoggingOut).toBe(true);
          expect(harness.screenText()).toBe('LOADING');

          harness.setMode('hidden');
          const get2 = queue.ensure(2);
          harness.setMode('visible');
          await get2.started.promise;
          await act(async () => {
            await queue.settleEntry(2, HttpResponse.json(userD));
          });
          await waitFor(() => expect(harness.screenText()).toBe('ID:95'));

          await act(async () => {
            logoutDeferred.resolve(logoutResponse());
            await signOutPromise;
            await flushTurn();
          });
          const session = harness.getSession();
          expect(harness.screenText()).toBe('ID:95');
          expect([
            session.isLoggingOut,
            session.isRevalidating,
            session.logoutErrorCode,
            session.endReason,
          ]).toEqual([false, false, null, null]);
          expect(harness.counters()).toEqual({ endSeq: 0, signInSeq: 0, scopeSeq: 1 });
          expectSafe(sameMeDto(session.me, userD), 'Phiên D phải còn nguyên sau khi POST cũ về');

          await http.request('POST', '/biz', { body: { ok: true } });
          expect(bizCsrf.length).toBe(1);
          expectSafe(bizCsrf[0] === userD.csrf_token, 'Lệnh nghiệp vụ phải mang mã CSRF của D');
          expect([logoutCount, queue.getCount()]).toEqual([1, 2]);
          expect(events).toEqual([]);
        } finally {
          logoutDeferred.resolve(new HttpResponse(null, { status: 204 }));
          queue.releaseAll();
          otherTab.close();
          harness.view.unmount();
        }
      },
    );

    it('gỡ hẳn provider rồi gắn provider mới (thế hệ phạm vi lại từ 0) -> không còn dấu đồng bộ trạm cũ', async () => {
      const userA = makeMe({ id: 94, permissions: ['station.manage'] });
      const queue = setupMeQueue(() => HttpResponse.json(userA));
      server.use(
        mswHttp.post('*/api/v1/stations', () => HttpResponse.json({ id: 5, name: 'Old Station' })),
      );
      let stations: ReturnType<typeof useStationMutations> | null = null;
      function StationProbe() {
        const mutations = useStationMutations();
        useLayoutEffect(() => {
          stations = mutations;
        });
        return <>{`sync:${mutations.syncState.phase}`}</>;
      }

      const first = renderActivityHarness({ authContent: () => <StationProbe /> });
      try {
        await waitFor(() => expect(first.screenText()).toBe('sync:idle'));
        expect(first.getSession().getScopeGeneration()).toBe(0);

        // Lưu trạm đạt nhưng hỏi lại phiên lỗi -> kho cấp mô-đun giữ dấu theo khóa "94:0".
        const get2 = queue.ensure(2);
        let created!: Promise<unknown>;
        act(() => {
          created = stations!.create({
            parent_id: null,
            name: 'Old Station',
            type: 'OPT',
            province: null,
            city: null,
            active: true,
          });
        });
        await get2.started.promise;
        await act(async () => {
          await queue.settleEntry(
            2,
            HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 }),
          );
          await created;
        });
        await waitFor(() => expect(first.screenText()).toBe('sync:session_refresh_failed'));
      } finally {
        first.view.unmount();
      }

      const get3 = queue.ensure(3);
      const second = renderActivityHarness({ authContent: () => <StationProbe /> });
      try {
        await get3.started.promise;
        await act(async () => {
          await queue.settleEntry(3, HttpResponse.json(userA));
        });
        await waitFor(() => expect(second.screenText()).toMatch(/^sync:/));
        expect(second.getSession().getScopeGeneration()).toBe(0);
        expect(second.screenText()).toBe('sync:idle');
        expect(queue.getCount()).toBe(3);
      } finally {
        queue.releaseAll();
        second.view.unmount();
      }
    });

    it('StrictMode lúc chưa có phiên: truy vấn vừa bắt đầu không bị xóa khỏi cache, chỉ gọi 1 lần, scopeSeq vẫn 0', async () => {
      // Giữ GET boot: boot trả 401 thì reset cũng dọn cache, không phân biệt được với lần ngắt.
      const queue = setupMeQueue();
      const pending = createDeferred<string>();
      let fetches = 0;
      let connects = 0;
      function PublicInfo() {
        const session = useSession();
        const { data } = useQuery({
          queryKey: ['public-info'],
          queryFn: () => {
            fetches += 1;
            return pending.promise;
          },
        });
        useEffect(() => {
          connects += 1;
        }, []);
        return (
          <div data-testid="public-info">{`${session.status}:${session.scopeSeq}:${data ?? 'none'}`}</div>
        );
      }
      render(
        <StrictMode>
          <MantineProvider theme={vpmTheme}>
            <QueryClientProvider client={queryClient}>
              <SessionProvider>
                <PublicInfo />
              </SessionProvider>
            </QueryClientProvider>
          </MantineProvider>
        </StrictMode>,
      );
      await waitFor(() =>
        expect(screen.getByTestId('public-info').textContent).toBe('loading:0:none'),
      );
      expect(connects).toBe(2);
      await queue.ensure(1).started.promise;
      await act(async () => {
        pending.resolve('ready');
        await flushTurn();
      });
      await waitFor(() =>
        expect(screen.getByTestId('public-info').textContent).toBe('loading:0:ready'),
      );
      expect(queryClient.getQueryData(['public-info'])).toBe('ready');
      expect(fetches).toBe(1);
      queue.releaseAll();
    });
  });
});
