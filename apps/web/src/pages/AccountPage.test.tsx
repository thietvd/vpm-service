import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { IconUsers } from '@tabler/icons-react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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

      // 2. Server CURRENT_PASSWORD_INVALID
      fireEvent.change(screen.getByLabelText('Xác nhận mật khẩu mới'), {
        target: { value: nextPwd },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      expect(await screen.findByText('Mật khẩu hiện tại không đúng.')).toBeTruthy();
      expect(screen.queryByLabelText('Họ và tên')).toBeNull();

      // 3. Server PASSWORD_POLICY (TOO_SHORT)
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      expect(
        await screen.findByText('Mật khẩu quá ngắn. Vui lòng nhập mật khẩu dài hơn.'),
      ).toBeTruthy();

      // 4. Server PASSWORD_REUSED
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
      expect(
        await screen.findByText('Mật khẩu mới không được trùng với mật khẩu gần đây.'),
      ).toBeTruthy();

      // 5. Server 204 succeeds, but GET /me fails first -> stays locked, offers Retry without re-posting password
      failNextMe = true;
      fireEvent.click(screen.getByRole('button', { name: 'Cập nhật mật khẩu' }));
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

      // Click Retry -> GET /me succeeds -> unlocks full profile page and emits clean BroadcastChannel event (B-3)
      const meCallsBeforeRetry = meCalls;
      fireEvent.click(retryBtn);
      await screen.findByLabelText('Họ và tên');
      expect(passwordPosts).toBe(4);
      expect(meCalls).toBe(meCallsBeforeRetry + 1);

      await waitFor(() => {
        expect(broadcastEvents.length).toBeGreaterThan(0);
      });
      expect(broadcastEvents).toContainEqual({ type: 'refresh' });
      const rawEvents = JSON.stringify(broadcastEvents);
      const eventLeakedSecret =
        rawEvents.includes(csrfVal) ||
        rawEvents.includes(nextPwd) ||
        rawEvents.includes('user.test');
      expect(eventLeakedSecret).toBe(false);
    } finally {
      observer.close();
    }
  });

  it('edits profile via PUT /me without sending extra fields or caching csrf_token in MutationCache (B-2), locks LanguagePicker while saving (A-11), invalidates org/audit caches (A-5), and preserves edits on CSRF error', async () => {
    let putCount = 0;
    let lastPutKeys: string[] = [];
    let lastPutFullName: unknown;
    let lastPutEmail: unknown;
    let lastPutPhone: unknown;
    let lastPutLocale: unknown;
    const secondPutGate = Promise.withResolvers<void>();
    const secondPutStarted = Promise.withResolvers<void>();
    const csrfVal = 'csrf-profile-no-cache';

    const broadcastEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      broadcastEvents.push(e.data);
    });

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ csrf_token: csrfVal }))),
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
        secondPutStarted.resolve();
        await secondPutGate.promise;
        return HttpResponse.json(
          makeMe({
            csrf_token: csrfVal,
            full_name: String(body['full_name']),
            email: (body['email'] as string | null) ?? null,
            phone: (body['phone'] as string | null) ?? null,
            locale: body['locale'] === 'en' ? 'en' : 'vi',
          }),
        );
      }),
    );

    try {
      renderApp('/tai-khoan');

      const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
      const emailInput = screen.getByLabelText<HTMLInputElement>('Email');
      const phoneInput = screen.getByLabelText<HTMLInputElement>('Số điện thoại');

      // Seed org + audit caches to verify invalidation after save (A-5)
      queryClient.setQueryData(['org', 'listUsers', 42, null], { items: [] });
      queryClient.setQueryData(['org', 'getUser', 42, 42], { id: 42 });
      queryClient.setQueryData(['audit', 'listAudit', 42, null], { items: [] });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      fireEvent.change(fullNameInput, { target: { value: 'Tên đã cập nhật' } });
      fireEvent.change(emailInput, { target: { value: 'moi@example.com' } });
      fireEvent.change(phoneInput, { target: { value: '' } });

      // Selecting English in profile LanguagePicker must NOT switch UI language before save succeeds
      const englishRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'English' });
      fireEvent.click(englishRadio);
      expect(i18n.language).toBe('vi');

      // 1. First save hits 403 CSRF_INVALID -> shows reload error, keeps unsaved input values, stays vi
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
      expect(
        await screen.findByText('Phiên làm việc không hợp lệ. Vui lòng tải lại trang và thử lại.'),
      ).toBeTruthy();
      expect(fullNameInput.value).toBe('Tên đã cập nhật');
      expect(i18n.language).toBe('vi');

      // 2. Second save in-flight: LanguagePicker MUST be disabled inside disabled fieldset and ignore clicks (A-11)
      fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
      await secondPutStarted.promise;
      const viRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'Tiếng Việt' });
      const enRadio = screen.getByRole<HTMLInputElement>('radio', { name: 'English' });
      expect(viRadio.matches(':disabled')).toBe(true);
      expect(enRadio.matches(':disabled')).toBe(true);
      // Attempting to switch back to vi during save must be ignored
      fireEvent.click(viRadio);
      expect(enRadio.checked).toBe(true);

      secondPutGate.resolve();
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

      // B-2: MutationCache must NOT contain csrf_token after profile save
      const mutationCacheDump = JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => ({ v: m.state.variables, d: m.state.data })),
      );
      const hasCsrfInMutationCache = mutationCacheDump.includes(csrfVal);
      expect(hasCsrfInMutationCache).toBe(false);

      // A-4: Profile save broadcasts { type: 'refresh' }, NOT { type: 'switch' }
      await waitFor(() => {
        expect(broadcastEvents).toEqual([{ type: 'refresh' }]);
      });

      // A-5: Related org & audit cache prefixes were invalidated
      const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
      expect(invalidatedKeys).toContainEqual(['org', 'listUsers']);
      expect(invalidatedKeys).toContainEqual(['org', 'getUser']);
      expect(invalidatedKeys).toContainEqual(['audit']);
    } finally {
      observer.close();
    }
  });

  it('ignores late PUT /me response after sign-out or scope change without restoring stale session or CSRF (A-1 / B-1)', async () => {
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
    );

    const { router } = renderApp('/tai-khoan');
    const fullNameInput = await screen.findByLabelText<HTMLInputElement>('Họ và tên');
    fireEvent.change(fullNameInput, { target: { value: 'Late Stale Name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await putStarted.promise;

    // Sign out while PUT /me is still in-flight (unmounts AccountPage and clears session)
    fireEvent.click(screen.getAllByRole('button', { name: 'Đăng xuất' })[0]!);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
    });

    // Release late PUT /me response -> MUST NOT restore authenticated session!
    putGate.resolve();
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/dang-nhap');
    expect(screen.queryByTestId('header-user-name')).toBeNull();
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
  const SAMPLE_ROUTES: readonly ManagementRoute[] = [
    {
      path: '/nguoi-dung',
      component: () => <div data-testid="users-screen">Users Screen</div>,
      titleKey: 'nav:users',
      access: { anyOfPermissions: ['user.manage', 'role.manage'] },
      nav: { order: 40, labelKey: 'nav:users', icon: IconUsers },
    },
  ];

  it('shows admin-contact hint, binds 422 validation errors to inputs (T-1) while keeping auth errors general, and enforces must_change_password over a valid registered next=/nguoi-dung (A-9)', async () => {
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

    // 5. Login with must_change_password=true -> goes to /tai-khoan even though next=/nguoi-dung is registered & permitted (A-9)
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/tai-khoan');
    });
    expect(screen.queryByTestId('users-screen')).toBeNull();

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
