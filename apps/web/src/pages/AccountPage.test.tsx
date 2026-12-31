import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { IconUsers } from '@tabler/icons-react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { lateCall, settleLate } from '../../test/helpers/late-response';
import { http } from '../api/http';
import i18n from '../i18n';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { buildAppRoutes } from '../router';
import type { ManagementRoute } from '../routes/management';
import { vpmTheme } from '../theme/theme';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 42,
    username: 'user.test',
    full_name: 'Người dùng thử',
    email: 'user@example.com',
    phone: '0900000099',
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['user.manage', 'customer.view'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-account-1',
    ...overrides,
  };
}

const SAMPLE_ROUTES: readonly ManagementRoute[] = [
  {
    path: '/nguoi-dung',
    component: () => <div data-testid="users-screen">Users Screen</div>,
    titleKey: 'nav:users',
    access: { anyOfPermissions: ['user.manage', 'role.manage'] },
    nav: { order: 40, labelKey: 'nav:users', icon: IconUsers },
  },
];

function renderApp(initialEntry: string, opts?: { managementRoutes?: readonly ManagementRoute[] }) {
  const router = createMemoryRouter(buildAppRoutes(opts), { initialEntries: [initialEntry] });
  const view = render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
  return { router, ...view };
}

/**
 * Safely summarizes BroadcastChannel payloads so expect() assertions NEVER receive raw
 * event objects (which could print CSRF tokens or DTOs on failure) (L2-7).
 */
function summarizeBroadcastEvents(events: readonly unknown[], secrets: readonly string[]) {
  let leakedSecret = false;
  const summaries = events.map((ev) => {
    const raw = JSON.stringify(ev) ?? '';
    if (secrets.some((s) => s.length > 0 && raw.includes(s))) {
      leakedSecret = true;
    }
    if (typeof ev === 'object' && ev !== null && !Array.isArray(ev)) {
      const rec = ev as Record<string, unknown>;
      const keys = Object.keys(rec).sort();
      const eventType = typeof rec['type'] === 'string' ? rec['type'] : 'non-string';
      return { keys, type: eventType };
    }
    return { keys: [] as string[], type: typeof ev };
  });
  return { count: events.length, summaries, leakedSecret };
}

describe('AccountPage & PasswordForm (AUTH-02)', () => {
  it('shows only password change and sign-out when must_change_password is true, handles policy/reuse/current errors, broadcasts refresh without token/DTO (B-3), and unlocks after GET /me succeeds', async () => {
    let mustChange = true;
    let passwordPosts = 0;
    let meCalls = 0;
    let failNextMe = false;

    const tempPwd = 'TempPass!1234';
    const nextPwd = 'StrongNew!5678';
    const csrfVal = 'csrf-forced-1';

    let lastBodyKeys: string[] = [];
    let lastBodyMatched = false;
    let lastCsrfMatched = false;

    const broadcastEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      broadcastEvents.push(e.data);
    });

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (failNextMe) {
          failNextMe = false;
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
        }
        return HttpResponse.json(makeMe({ must_change_password: mustChange, csrf_token: csrfVal }));
      }),
      mswHttp.post('*/api/v1/auth/password', async ({ request }) => {
        passwordPosts += 1;
        lastCsrfMatched = request.headers.get('x-csrf-token') === csrfVal;
        const body = (await request.json()) as Record<string, unknown>;
        lastBodyKeys = Object.keys(body).sort();
        lastBodyMatched = body['current_password'] === tempPwd && body['new_password'] === nextPwd;
        if (passwordPosts === 1) {
          return HttpResponse.json(
            { code: 'CURRENT_PASSWORD_INVALID', message: 'Wrong current' },
            { status: 422 },
          );
        }
        if (passwordPosts === 2) {
          return HttpResponse.json(
            { code: 'PASSWORD_POLICY', message: 'Weak', details: { reason: 'TOO_SHORT' } },
            { status: 422 },
          );
        }
        if (passwordPosts === 3) {
          return HttpResponse.json({ code: 'PASSWORD_REUSED', message: 'Reused' }, { status: 422 });
        }
        mustChange = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    try {
      renderApp('/tai-khoan');

      // Only forced password form and sign out should be rendered — NO profile edit inputs
      await screen.findByLabelText('Mật khẩu hiện tại');
      expect(screen.queryByLabelText('Họ và tên')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Lưu thông tin' })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Đăng xuất' }).length).toBeGreaterThan(0);

      // 1. Client-side confirm mismatch does NOT call POST /auth/password
      fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: tempPwd } });
      fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: nextPwd } });
      fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), {
        target: { value: 'Mismatch!9999' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      expect(await screen.findByText('Xác nhận mật khẩu mới không khớp.')).toBeTruthy();
      expect(passwordPosts).toBe(0);

      const submitPassword = () => {
        fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), {
          target: { value: tempPwd },
        });
        fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: nextPwd } });
        fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), {
          target: { value: nextPwd },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      };

      // 2. Server CURRENT_PASSWORD_INVALID
      submitPassword();
      expect(await screen.findByText('Mật khẩu hiện tại không đúng.')).toBeTruthy();
      expect(screen.queryByLabelText('Họ và tên')).toBeNull();
      expect(screen.getByLabelText<HTMLInputElement>('Mật khẩu hiện tại').value === '').toBe(true);

      // 3. Server PASSWORD_POLICY (TOO_SHORT)
      submitPassword();
      expect(
        await screen.findByText('Mật khẩu quá ngắn. Vui lòng nhập mật khẩu dài hơn.'),
      ).toBeTruthy();

      // 4. Server PASSWORD_REUSED
      submitPassword();
      expect(
        await screen.findByText('Mật khẩu mới không được trùng với mật khẩu gần đây.'),
      ).toBeTruthy();

      // 5. Server 204 succeeds, but GET /me fails first -> stays locked, offers Retry without re-posting password
      failNextMe = true;
      submitPassword();
      const retryBtn = await screen.findByRole('button', { name: 'Thử lại' });
      expect(passwordPosts).toBe(4);
      expect(screen.queryByLabelText('Họ và tên')).toBeNull();

      expect(lastBodyKeys).toEqual(['current_password', 'new_password']);
      expect(lastBodyMatched).toBe(true);
      expect(lastCsrfMatched).toBe(true);

      // Passwords and CSRF token must NOT be stored anywhere in QueryCache or MutationCache
      const cacheDump = JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => ({ k: q.queryKey, d: q.state.data })),
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => ({ v: m.state.variables, d: m.state.data })),
      ]);
      const hasSecretInCache =
        cacheDump.includes(tempPwd) || cacheDump.includes(nextPwd) || cacheDump.includes(csrfVal);
      expect(hasSecretInCache).toBe(false);

      // BroadcastChannel event emitted cleanly without token/DTO (L2-7 safe assertion)
      await waitFor(() => {
        expect(broadcastEvents.length).toBeGreaterThan(0);
      });
      const summary = summarizeBroadcastEvents(broadcastEvents, [csrfVal, nextPwd, 'user.test']);
      expect(summary.leakedSecret).toBe(false);
      expect(summary.summaries).toContainEqual({ keys: ['type'], type: 'refresh' });

      // Click Retry -> GET /me succeeds -> unlocks full profile page without re-posting
      const meCallsBeforeRetry = meCalls;
      fireEvent.click(retryBtn);
      await screen.findByLabelText('Họ và tên');
      expect(passwordPosts).toBe(4);
      expect(meCalls).toBe(meCallsBeforeRetry + 1);
    } finally {
      observer.close();
    }
  });

  it('edits profile via PUT /me without sending extra fields and preserves unsaved edits on CSRF_INVALID', async () => {
    let putCount = 0;
    let lastPutKeys: string[] = [];
    let lastPutFullName: unknown;
    let lastPutEmail: unknown;
    let lastPutPhone: unknown;
    let lastPutLocale: unknown;

    let savedMe = makeMe();
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        putCount += 1;
        const body = (await request.json()) as Record<string, unknown>;
        lastPutKeys = Object.keys(body).sort();
        lastPutFullName = body['full_name'];
        lastPutEmail = body['email'];
        lastPutPhone = body['phone'];
        lastPutLocale = body['locale'];
        if (putCount === 1) {
          return HttpResponse.json({ code: 'CSRF_INVALID', message: 'Bad CSRF' }, { status: 403 });
        }
        savedMe = makeMe({
          full_name: String(body['full_name']),
          email: (body['email'] as string | null) ?? null,
          phone: (body['phone'] as string | null) ?? null,
          locale: body['locale'] === 'en' ? 'en' : 'vi',
        });
        return HttpResponse.json(savedMe);
      }),
    );

    renderApp('/tai-khoan');

    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    const emailInput = screen.getByLabelText<HTMLInputElement>('Email');
    const phoneInput = screen.getByLabelText<HTMLInputElement>('Số điện thoại');

    fireEvent.change(fullNameInput, { target: { value: 'Tên đã cập nhật' } });
    fireEvent.change(emailInput, { target: { value: 'moi@example.com' } });
    fireEvent.change(phoneInput, { target: { value: '' } });

    // Selecting English in profile LanguagePicker must NOT switch UI language before save succeeds
    const englishRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'English' });
    fireEvent.click(englishRadio);
    expect(i18n.language).toBe('vi');

    // 1. First save hits 403 CSRF_INVALID -> keeps unsaved values and stays vi
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    expect(
      await screen.findByText('Phiên làm việc không hợp lệ. Vui lòng tải lại trang và thử lại.'),
    ).toBeTruthy();
    expect(fullNameInput.value).toBe('Tên đã cập nhật');
    expect(i18n.language).toBe('vi');

    // 2. Second save succeeds -> applies English locale and sends exact UpdateMeInput keys
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await waitFor(() => {
      expect(i18n.language).toBe('en');
    });
    expect(await screen.findByText('Account profile updated.')).toBeTruthy();
    expect(putCount).toBe(2);
    expect(lastPutKeys).toEqual(['email', 'full_name', 'locale', 'phone']);
    expect(lastPutFullName).toBe('Tên đã cập nhật');
    expect(lastPutEmail).toBe('moi@example.com');
    expect(lastPutPhone).toBeNull();
    expect(lastPutLocale).toBe('en');
  });

  it('locks LanguagePicker inside disabled fieldset and ignores clicks while PUT /me is in-flight (A-11 / L2-11)', async () => {
    const putGate = Promise.withResolvers<void>();
    const putStarted = Promise.withResolvers<void>();

    let savedMe = makeMe();
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putStarted.resolve();
        await putGate.promise;
        savedMe = makeMe({
          full_name: String(body['full_name']),
          locale: body['locale'] === 'en' ? 'en' : 'vi',
        });
        return HttpResponse.json(savedMe);
      }),
    );

    renderApp('/tai-khoan');
    await screen.findByLabelText('Họ và tên');

    const viRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'Tiếng Việt' });
    const enRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'English' });
    fireEvent.click(enRadio);
    expect(enRadio.checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await putStarted.promise;

    expect(viRadio.matches(':disabled')).toBe(true);
    expect(enRadio.matches(':disabled')).toBe(true);
    fireEvent.click(viRadio);
    expect(enRadio.checked).toBe(true);

    putGate.resolve();
    expect(await screen.findByText('Account profile updated.')).toBeTruthy();
  });

  it('does not store csrf_token in MutationCache after saving profile via PUT /me (B-2 / L2-11)', async () => {
    const csrfVal = 'csrf-profile-no-cache-b2';
    let savedMe = makeMe({ csrf_token: csrfVal });
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedMe = makeMe({ csrf_token: csrfVal, full_name: String(body['full_name']) });
        return HttpResponse.json(savedMe);
      }),
    );

    renderApp('/tai-khoan');
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    fireEvent.change(fullNameInput, { target: { value: 'Tên mới B2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    expect(await screen.findByText('Đã cập nhật thông tin tài khoản.')).toBeTruthy();

    const mutationCacheDump = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => ({ v: m.state.variables, d: m.state.data })),
    );
    const hasCsrfInMutationCache = mutationCacheDump.includes(csrfVal);
    expect(hasCsrfInMutationCache).toBe(false);
  });

  it('broadcasts only { type: "refresh" } without DTO or token after saving profile (A-4 / L2-7 / L2-11)', async () => {
    const csrfVal = 'csrf-broadcast-a4';
    const broadcastEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      broadcastEvents.push(e.data);
    });

    let savedMe = makeMe({ csrf_token: csrfVal });
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedMe = makeMe({ csrf_token: csrfVal, full_name: String(body['full_name']) });
        return HttpResponse.json(savedMe);
      }),
    );

    try {
      renderApp('/tai-khoan');
      const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
      fireEvent.change(fullNameInput, { target: { value: 'Tên mới A4' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
      expect(await screen.findByText('Đã cập nhật thông tin tài khoản.')).toBeTruthy();

      await waitFor(() => {
        expect(broadcastEvents.length).toBe(1);
      });
      const summary = summarizeBroadcastEvents(broadcastEvents, [
        csrfVal,
        'Tên mới A4',
        'user.test',
      ]);
      expect(summary.leakedSecret).toBe(false);
      expect(summary.summaries).toEqual([{ keys: ['type'], type: 'refresh' }]);
    } finally {
      observer.close();
    }
  });

  it('invalidates org and audit caches after saving profile (A-5 / L2-11)', async () => {
    let savedMe = makeMe();
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        savedMe = makeMe({ full_name: String(body['full_name']) });
        return HttpResponse.json(savedMe);
      }),
    );

    renderApp('/tai-khoan');
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');

    queryClient.setQueryData(['org', 'listUsers', 42, null], { items: [] });
    queryClient.setQueryData(['org', 'getUser', 42, 42], { id: 42 });
    queryClient.setQueryData(['audit', 'listAudit', 42, null], { items: [] });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    fireEvent.change(fullNameInput, { target: { value: 'Tên mới A5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    expect(await screen.findByText('Đã cập nhật thông tin tài khoản.')).toBeTruthy();

    const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
    expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
    expect(invalidatedKeys).toContainEqual(['org', 'getUser']);
    expect(invalidatedKeys).toContainEqual(['org', 'listCandidates']);
    expect(invalidatedKeys).toContainEqual(['teams']);
    expect(invalidatedKeys).toContainEqual(['audit']);
  });

  it('ignores PUT /me returning while GET /me scope change (same id, changed permissions) is awaiting cancelQueries (L2-1)', async () => {
    let meCalls = 0;
    const putGate = Promise.withResolvers<void>();
    const putStarted = Promise.withResolvers<void>();
    const cancelGate = Promise.withResolvers<void>();
    const cancelStarted = Promise.withResolvers<void>();

    const originalCancel = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      cancelStarted.resolve();
      await cancelGate.promise;
      return originalCancel(...args);
    });

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(
            makeMe({
              id: 42,
              full_name: 'Initial Name',
              permissions: ['user.manage', 'customer.view'],
              csrf_token: 'csrf-same-id-1',
            }),
          );
        }
        // Scope change for SAME user id (permissions narrowed, same csrf_token)
        return HttpResponse.json(
          makeMe({
            id: 42,
            full_name: 'Server Narrowed Scope',
            permissions: ['customer.view'],
            csrf_token: 'csrf-same-id-1',
          }),
        );
      }),
      mswHttp.put('*/api/v1/me', async () => {
        putStarted.resolve();
        await putGate.promise;
        return HttpResponse.json(
          makeMe({
            id: 42,
            full_name: 'Stale Put Overwrite',
            permissions: ['user.manage', 'customer.view'],
            csrf_token: 'csrf-same-id-1',
          }),
        );
      }),
      mswHttp.get('*/api/v1/customers', () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: 'Scope changed' }, { status: 403 }),
      ),
    );

    renderApp('/tai-khoan', { managementRoutes: SAMPLE_ROUTES });
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    // Users link is initially visible because user has user.manage
    expect(screen.getByRole('link', { name: 'Người dùng' })).toBeTruthy();

    const request = vi.spyOn(http, 'request');
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
    queryClient.setQueryData(['org', 'listUsers'], ['initial']);

    // 1. Start PUT /me (holds on putGate)
    fireEvent.change(fullNameInput, { target: { value: 'Stale Put Overwrite' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await putStarted.promise;

    // 2. Trigger 403 FORBIDDEN -> GET /me sees changed permissions for same id -> pauses in cancelQueries
    await expect(http.request('GET', '/customers')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await cancelStarted.promise;

    // 3. Stale PUT /me resolves WHILE cancelQueries is still awaiting -> MUST be rejected by provider
    try {
      await act(async () => {
        putGate.resolve();
        await request.mock.results[0]!.value;
      });
      expect(screen.queryByTestId('header-user-name')).toBeNull();
      expect(screen.queryByLabelText('Họ và tên')).toBeNull();
      expect(post.mock.calls.length).toBe(0);
      expect(invalidate.mock.calls.length).toBe(0);
      expect(queryClient.getQueryData(['org', 'listUsers'])).toEqual(['initial']);
    } finally {
      cancelGate.resolve();
    }

    // 4. Narrowed scope from GET /me MUST win
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toBe('Server Narrowed Scope');
    });
    expect(screen.queryByRole('link', { name: 'Người dùng' })).toBeNull();
  });

  it('completes password change cleanly (clears inputs, refreshes GET /me, clears submitting) even if a profile PUT /me finishes first (L2-2)', async () => {
    let meCalls = 0;
    const pwdGate = Promise.withResolvers<void>();
    const pwdStarted = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        return HttpResponse.json(
          makeMe({
            full_name: meCalls === 1 ? 'Tên ban đầu' : 'Tên đã lưu trước',
            must_change_password: false,
          }),
        );
      }),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(makeMe({ full_name: String(body['full_name']) }));
      }),
      mswHttp.post('*/api/v1/auth/password', async () => {
        pwdStarted.resolve();
        await pwdGate.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderApp('/tai-khoan');
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    const curPwdInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu hiện tại');
    const newPwdInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu mới');
    const confirmPwdInput = screen.getByLabelText<HTMLInputElement>('Xác nhận mật khẩu mới');

    // 1. Submit password change (holds on pwdGate)
    fireEvent.change(curPwdInput, { target: { value: 'OldPass!123' } });
    fireEvent.change(newPwdInput, { target: { value: 'NewPass!456' } });
    fireEvent.change(confirmPwdInput, { target: { value: 'NewPass!456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
    await pwdStarted.promise;

    // 2. Save profile while POST /auth/password is still pending -> completes BEFORE POST returns
    fireEvent.change(fullNameInput, { target: { value: 'Tên đã lưu trước' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    expect(await screen.findByText('Đã cập nhật thông tin tài khoản.')).toBeTruthy();

    // 3. POST /auth/password now returns 204 -> MUST clear inputs, run GET /me, show success, and stop submitting
    const meCallsBeforePwdDone = meCalls;
    pwdGate.resolve();

    expect(await screen.findByText('Đã đổi mật khẩu thành công.')).toBeTruthy();
    expect(curPwdInput.value === '').toBe(true);
    expect(newPwdInput.value === '').toBe(true);
    expect(confirmPwdInput.value === '').toBe(true);
    expect(meCalls).toBe(meCallsBeforePwdDone + 1);
    const pwdSubmitBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Cập nhật mật khẩu',
    });
    expect(pwdSubmitBtn.disabled).toBe(false);
  });

  it('still updates session, broadcasts refresh, and invalidates caches when user leaves AccountPage while PUT /me is in-flight (L2-5)', async () => {
    const putGate = Promise.withResolvers<void>();
    const putStarted = Promise.withResolvers<void>();
    const csrfVal = 'csrf-leave-page-l25';

    const broadcastEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      broadcastEvents.push(e.data);
    });

    let savedMe = makeMe({ full_name: 'Before Leave', locale: 'vi', csrf_token: csrfVal });
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(savedMe)),
      mswHttp.put('*/api/v1/me', async () => {
        putStarted.resolve();
        await putGate.promise;
        savedMe = makeMe({ full_name: 'Saved After Leaving', locale: 'en', csrf_token: csrfVal });
        return HttpResponse.json(savedMe);
      }),
    );

    try {
      const { router } = renderApp('/tai-khoan', { managementRoutes: SAMPLE_ROUTES });
      const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      fireEvent.change(fullNameInput, { target: { value: 'Saved After Leaving' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
      await putStarted.promise;

      // Navigate away (unmounts AccountPage) in the SAME session while PUT /me is pending
      fireEvent.click(screen.getByRole('link', { name: 'Người dùng' }));
      await screen.findByTestId('users-screen');
      expect(router.state.location.pathname).toBe('/nguoi-dung');

      // PUT /me finishes -> provider MUST still apply DTO, switch locale, broadcast refresh, and invalidate caches
      putGate.resolve();
      await waitFor(() => {
        expect(screen.getByTestId('header-user-name').textContent).toBe('Saved After Leaving');
      });
      expect(i18n.language).toBe('en');

      await waitFor(() => {
        expect(broadcastEvents.length).toBe(1);
      });
      const summary = summarizeBroadcastEvents(broadcastEvents, [csrfVal, 'Saved After Leaving']);
      expect(summary.leakedSecret).toBe(false);
      expect(summary.summaries).toEqual([{ keys: ['type'], type: 'refresh' }]);

      const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
      expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
      expect(invalidatedKeys).toContainEqual(['org', 'getUser']);
      expect(invalidatedKeys).toContainEqual(['org', 'listCandidates']);
      expect(invalidatedKeys).toContainEqual(['audit']);
    } finally {
      observer.close();
    }
  });

  it('broadcasts refresh and invalidates caches immediately after password 204, and keeps password form locally locked when GET /me fails without re-posting (L2-5)', async () => {
    let meCalls = 0;
    let passwordPosts = 0;
    let failNextMe = true;
    const csrfVal = 'csrf-pwd-l25';

    const broadcastEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      broadcastEvents.push(e.data);
    });

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls > 1 && failNextMe) {
          failNextMe = false;
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Down' }, { status: 500 });
        }
        return HttpResponse.json(makeMe({ must_change_password: false, csrf_token: csrfVal }));
      }),
      mswHttp.post('*/api/v1/auth/password', () => {
        passwordPosts += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    try {
      renderApp('/tai-khoan');
      const curPwdInput = await screen.findByLabelText<HTMLInputElement>('Mật khẩu hiện tại');
      const newPwdInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu mới');
      const confirmPwdInput = screen.getByLabelText<HTMLInputElement>('Xác nhận mật khẩu mới');
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      fireEvent.change(curPwdInput, { target: { value: 'OldPass!123' } });
      fireEvent.change(newPwdInput, { target: { value: 'NewPass!456' } });
      fireEvent.change(confirmPwdInput, { target: { value: 'NewPass!456' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));

      // GET /me returns 500 -> Retry button shown
      const retryBtn = await screen.findByRole('button', { name: 'Thử lại' });

      // BEFORE Retry: refresh broadcast and cache invalidation MUST already have happened after 204
      await waitFor(() => {
        expect(broadcastEvents.length).toBe(1);
      });
      const summary = summarizeBroadcastEvents(broadcastEvents, [
        csrfVal,
        'OldPass!123',
        'NewPass!456',
      ]);
      expect(summary.leakedSecret).toBe(false);
      expect(summary.summaries).toEqual([{ keys: ['type'], type: 'refresh' }]);

      const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
      expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
      expect(invalidatedKeys).toContainEqual(['org', 'getUser']);
      expect(invalidatedKeys).toContainEqual(['org', 'listCandidates']);
      expect(invalidatedKeys).toContainEqual(['audit']);

      // Password inputs cleared AND locally locked (disabled) until GET /me succeeds; submit cannot re-POST
      expect(curPwdInput.value === '').toBe(true);
      expect(newPwdInput.value === '').toBe(true);
      expect(confirmPwdInput.value === '').toBe(true);
      expect(curPwdInput.disabled).toBe(true);
      expect(newPwdInput.disabled).toBe(true);
      expect(confirmPwdInput.disabled).toBe(true);
      const submitBtn = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Cập nhật mật khẩu',
      });
      expect(submitBtn.disabled).toBe(true);
      fireEvent.submit(submitBtn.closest('form')!);
      expect(passwordPosts).toBe(1);

      // Clicking Retry runs GET /me only (never re-POSTs) and unlocks form
      fireEvent.click(retryBtn);
      expect(await screen.findByText('Đã đổi mật khẩu thành công.')).toBeTruthy();
      expect(passwordPosts).toBe(1);
      expect(curPwdInput.disabled).toBe(false);
      expect(submitBtn.disabled).toBe(false);
    } finally {
      observer.close();
    }
  });

  it('L3-3 keeps the successful PUT after leaving, returning and failing a second PUT', async () => {
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())));
    const first = Promise.withResolvers<MeDto>();
    const { router } = renderApp('/tai-khoan', { managementRoutes: SAMPLE_ROUTES });
    await screen.findByLabelText('Họ và tên');
    const saved = makeMe({ full_name: 'Saved' });
    const request = vi
      .spyOn(http, 'request')
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(saved);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
    const save = (value: string) => {
      fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    };
    save('Saved');
    await act(async () => {
      await router.navigate('/nguoi-dung');
    });
    await screen.findByTestId('users-screen');
    await act(async () => {
      await router.navigate('/tai-khoan');
    });
    await screen.findByLabelText('Họ và tên');
    save('Rejected');
    await screen.findByRole('alert');
    await act(async () => {
      first.resolve(saved);
      await first.promise;
    });
    expect(screen.getByTestId('header-user-name').textContent).toBe('Saved');
    expect(request.mock.calls.map(([verb]) => verb)).toEqual(['PUT', 'PUT', 'GET']);
    expect(invalidate.mock.calls.length).toBe(5);
    expect(post.mock.calls.length).toBe(1);
    expect((post.mock.calls[0]?.[0] as { type?: string })?.type === 'refresh').toBe(true);
  });

  it.each([200, 500])(
    'L3-4 finishes password verification on the replacement GET %i while the old handler is blocked (L2-5)',
    async (status) => {
      let meCalls = 0;
      let passwordPosts = 0;
      const firstPostGetGate = Promise.withResolvers<void>();
      const firstPostGetStarted = Promise.withResolvers<void>();
      const csrfVal = 'csrf-pwd-superseded-l25';

      const broadcastEvents: unknown[] = [];
      const observer = new BroadcastChannel('vpm-session');
      observer.addEventListener('message', (e) => {
        broadcastEvents.push(e.data);
      });

      server.use(
        mswHttp.get('*/api/v1/me', async () => {
          meCalls += 1;
          if (meCalls === 1) {
            return HttpResponse.json(makeMe({ must_change_password: false, csrf_token: csrfVal }));
          }
          if (meCalls === 2) {
            // GET started right after 204 -> superseded while paused
            firstPostGetStarted.resolve();
            await firstPostGetGate.promise;
            return HttpResponse.json(makeMe({ must_change_password: false, csrf_token: csrfVal }));
          }
          if (meCalls === 3 && status === 500) {
            return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
          }
          // Retry succeeds
          return HttpResponse.json(makeMe({ must_change_password: false, csrf_token: csrfVal }));
        }),
        mswHttp.post('*/api/v1/auth/password', () => {
          passwordPosts += 1;
          return new HttpResponse(null, { status: 204 });
        }),
      );

      const otherTab = new BroadcastChannel('vpm-session');
      try {
        renderApp('/tai-khoan');
        const curPwdInput = await screen.findByLabelText<HTMLInputElement>('Mật khẩu hiện tại');
        const newPwdInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu mới');
        const confirmPwdInput = screen.getByLabelText<HTMLInputElement>('Xác nhận mật khẩu mới');
        const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

        fireEvent.change(curPwdInput, { target: { value: 'OldPass!123' } });
        fireEvent.change(newPwdInput, { target: { value: 'NewPass!456' } });
        fireEvent.change(confirmPwdInput, { target: { value: 'NewPass!456' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));

        await firstPostGetStarted.promise;

        // Only the provider has posted so far.
        await waitFor(() => expect(broadcastEvents.length).toBe(1));
        const summary = summarizeBroadcastEvents(broadcastEvents, [csrfVal, 'OldPass!123']);
        expect(summary.leakedSecret).toBe(false);
        expect(summary.summaries).toEqual([{ keys: ['type'], type: 'refresh' }]);

        otherTab.postMessage({ type: 'refresh' });
        // The old handler is still blocked. Its aborted request cannot hold the form open.
        if (status === 500) {
          const retryBtn = await screen.findByRole('button', { name: 'Thử lại' });
          expect(curPwdInput.disabled).toBe(true);
          expect(
            screen.getByRole<HTMLButtonElement>('button', { name: 'Cập nhật mật khẩu' }).disabled,
          ).toBe(true);
          expect(meCalls).toBe(3);
          fireEvent.click(retryBtn);
        }
        expect(await screen.findByText('Đã đổi mật khẩu thành công.')).toBeTruthy();
        expect(curPwdInput.disabled).toBe(false);
        expect(meCalls).toBe(status === 500 ? 4 : 3);
        expect(passwordPosts).toBe(1);

        const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
        expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
        expect(invalidatedKeys).toContainEqual(['audit']);
      } finally {
        firstPostGetGate.resolve();
        otherTab.close();
        observer.close();
      }
    },
  );

  it('ignores late PUT /me response after sign-out without restoring stale session or CSRF (A-1 / B-1)', async () => {
    const putGate = Promise.withResolvers<void>();
    const putStarted = Promise.withResolvers<void>();
    const staleCsrf = 'csrf-stale-before-logout';
    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(
            makeMe({ id: 42, full_name: 'Old User', csrf_token: staleCsrf }),
          );
        }
        return HttpResponse.json(
          { code: 'UNAUTHENTICATED', message: 'Signed out' },
          { status: 401 },
        );
      }),
      mswHttp.put('*/api/v1/me', async () => {
        putStarted.resolve();
        await putGate.promise;
        return HttpResponse.json(
          makeMe({ id: 42, full_name: 'Late Stale Name', csrf_token: staleCsrf }),
        );
      }),
      mswHttp.post('*/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    const { router } = renderApp('/tai-khoan');
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    const requestSpy = vi.spyOn(http, 'request');
    fireEvent.change(fullNameInput, { target: { value: 'Late Stale Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await putStarted.promise;
    const latePut = lateCall(requestSpy, 'PUT', '/me');

    const navEntries: string[] = [];
    const unsubscribe = router.subscribe((state) => {
      navEntries.push(state.location.pathname + state.location.search + state.location.hash);
    });
    try {
      // Sign out while PUT /me is still in-flight (unmounts AccountPage and clears session)
      fireEvent.click(screen.getAllByRole('button', { name: 'Đăng xuất' })[0]!);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe('/dang-nhap');
      });

      // Release late PUT /me response -> MUST NOT restore authenticated session!
      await settleLate(
        () => putGate.resolve(),
        latePut,
        () => http.request('GET', '/__sentinel'),
      );
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
      expect(navEntries).toEqual(['/dang-nhap']);
      expect(screen.queryByTestId('header-user-name')).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('invalidates org/audit caches after voluntary password change when scope stays unchanged (A-5)', async () => {
    const curPwd = 'CurrentPass!123';
    const newPwd = 'VoluntaryNew!456';
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ must_change_password: false }))),
      mswHttp.post('*/api/v1/auth/password', () => new HttpResponse(null, { status: 204 })),
    );

    renderApp('/tai-khoan');
    await screen.findByLabelText('Mật khẩu hiện tại');

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.change(screen.getByLabelText('Mật khẩu hiện tại'), { target: { value: curPwd } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: newPwd } });
    fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), { target: { value: newPwd } });
    fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));

    await screen.findByText('Đã đổi mật khẩu thành công.');
    const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
    expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
    expect(invalidatedKeys).toContainEqual(['org', 'getUser']);
    expect(invalidatedKeys).toContainEqual(['org', 'listCandidates']);
    expect(invalidatedKeys).toContainEqual(['audit']);
  });

  it('keeps AccountPage read-only in demo mode (VITE_MOCK_API=1)', async () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())));

    renderApp('/tai-khoan');

    await waitFor(() => {
      expect(screen.getAllByText('Người dùng thử').length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole('button', { name: 'Lưu thông tin' })).toBeNull();
    expect(screen.queryByLabelText('Mật khẩu hiện tại')).toBeNull();
  });
});

describe('LoginPage (AUTH-01 Task 5)', () => {
  it('shows admin-contact hint, binds 422 VALIDATION_FAILED errors to inputs (T-1) while keeping auth errors general, and navigates directly to /tai-khoan without ever visiting /nguoi-dung when must_change_password=true (A-9 / L2-8)', async () => {
    let loginAttempts = 0;
    const tempPwd = 'LoginTemp!999';

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
      ),
      mswHttp.post('*/api/v1/auth/login', () => {
        loginAttempts += 1;
        if (loginAttempts === 1) {
          return HttpResponse.json(
            {
              code: 'VALIDATION_FAILED',
              message: 'Invalid payload',
              details: {
                issues: [{ path: ['username'] }, { path: ['password'] }],
              },
            },
            { status: 422 },
          );
        }
        if (loginAttempts === 2) {
          return HttpResponse.json(
            { code: 'INVALID_CREDENTIALS', message: 'Invalid' },
            { status: 401 },
          );
        }
        if (loginAttempts === 3) {
          return HttpResponse.json(
            { code: 'ACCOUNT_DISABLED', message: 'Disabled' },
            { status: 401 },
          );
        }
        if (loginAttempts === 4) {
          return HttpResponse.json({ code: 'RATE_LIMITED', message: 'Slow down' }, { status: 429 });
        }
        return HttpResponse.json({
          user: makeMe({
            must_change_password: true,
            permissions: ['user.manage'],
            csrf_token: 'csrf-temp-login',
          }),
        });
      }),
    );

    const { router } = renderApp('/dang-nhap?next=%2Fnguoi-dung', {
      managementRoutes: SAMPLE_ROUTES,
    });

    // Contact admin hint is visible on AUTH-01
    await screen.findByText(/liên hệ quản trị viên/i);

    const usernameInput = screen.getByLabelText<HTMLInputElement>('Tên đăng nhập');
    const passwordInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu');
    fireEvent.change(usernameInput, { target: { value: 'user.test' } });
    fireEvent.change(passwordInput, { target: { value: tempPwd } });

    // 1. 422 VALIDATION_FAILED -> attaches field errors to BOTH username and password inputs (T-1)
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => {
      expect(usernameInput.getAttribute('aria-invalid')).toBe('true');
      expect(passwordInput.closest('[data-error="true"]')).not.toBeNull();
    });
    const usernameErrId = usernameInput.getAttribute('aria-describedby');
    const passwordErrId = passwordInput.getAttribute('aria-describedby');
    expect(usernameErrId).toBeTruthy();
    expect(passwordErrId).toBeTruthy();
    expect(document.getElementById(usernameErrId!)?.textContent).toContain(
      'Dữ liệu nhập chưa hợp lệ',
    );
    expect(document.getElementById(passwordErrId!)?.textContent).toContain(
      'Dữ liệu nhập chưa hợp lệ',
    );

    // 2. 401 INVALID_CREDENTIALS -> general alert ONLY, NO field errors on username/password (T-1)
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(
      await screen.findByText(/Tên đăng nhập hoặc mật khẩu không đúng.*tạm khóa/i),
    ).toBeTruthy();
    expect(usernameInput.getAttribute('aria-invalid')).not.toBe('true');
    expect(passwordInput.closest('[data-error="true"]')).toBeNull();

    // Switch to English -> error and hint update immediately
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(
      await screen.findByText(/Incorrect username or password.*temporarily locked/i),
    ).toBeTruthy();
    expect(screen.getByText(/Forgot your password/i)).toBeTruthy();

    // 3. ACCOUNT_DISABLED -> general alert ONLY, no field error
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Account is disabled/i)).toBeTruthy();
    expect(usernameInput.getAttribute('aria-invalid')).not.toBe('true');
    expect(passwordInput.closest('[data-error="true"]')).toBeNull();

    // 4. 429 RATE_LIMITED -> general alert ONLY, no field error
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Too many requests/i)).toBeTruthy();
    expect(usernameInput.getAttribute('aria-invalid')).not.toBe('true');
    expect(passwordInput.closest('[data-error="true"]')).toBeNull();

    // 5. Login with must_change_password=true -> record full navigation history (L2-8)
    // MUST navigate straight to /tai-khoan and NEVER even transiently visit /nguoi-dung
    const visitedPaths: string[] = [router.state.location.pathname];
    const unsubNav = router.subscribe((state) => {
      visitedPaths.push(state.location.pathname);
    });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => {
        expect(router.state.location.pathname).toBe('/tai-khoan');
      });
      expect(visitedPaths).not.toContain('/nguoi-dung');
      expect(screen.queryByTestId('users-screen')).toBeNull();
    } finally {
      unsubNav();
    }

    // Password must NOT be in QueryCache or MutationCache
    const cacheDump = JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => ({ k: q.queryKey, d: q.state.data })),
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => ({ v: m.state.variables, d: m.state.data })),
    ]);
    const leaked = cacheDump.includes(tempPwd);
    expect(leaked).toBe(false);
  });

  it('does not attach field errors on 400 API error even when details.field is present (L2-9)', async () => {
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
      ),
      mswHttp.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          {
            code: 'BAD_REQUEST',
            message: 'Malformed request',
            details: {
              field: 'username',
              issues: [{ path: ['username'] }, { path: ['password'] }],
            },
          },
          { status: 400 },
        ),
      ),
    );

    renderApp('/dang-nhap', { managementRoutes: SAMPLE_ROUTES });

    const usernameInput = await screen.findByLabelText<HTMLInputElement>('Tên đăng nhập');
    const passwordInput = screen.getByLabelText<HTMLInputElement>('Mật khẩu');
    fireEvent.change(usernameInput, { target: { value: 'user.test' } });
    fireEvent.change(passwordInput, { target: { value: 'AnyPass!123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await screen.findByRole('alert');
    expect(usernameInput.getAttribute('aria-invalid')).not.toBe('true');
    expect(passwordInput.closest('[data-error="true"]')).toBeNull();
  });

  it('follows valid registered next=/nguoi-dung when must_change_password is false (counterfactual for A-9)', async () => {
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
      ),
      mswHttp.post('*/api/v1/auth/login', () =>
        HttpResponse.json({
          user: makeMe({
            must_change_password: false,
            permissions: ['user.manage'],
            csrf_token: 'csrf-ok-login',
          }),
        }),
      ),
    );

    const { router } = renderApp('/dang-nhap?next=%2Fnguoi-dung%3Fq%3Dsecret', {
      managementRoutes: SAMPLE_ROUTES,
    });

    fireEvent.change(await screen.findByLabelText('Tên đăng nhập'), {
      target: { value: 'user.test' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'ValidPass!123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/nguoi-dung');
      expect(router.state.location.search).toBe('');
    });
    expect(await screen.findByTestId('users-screen')).toBeTruthy();
  });
});
