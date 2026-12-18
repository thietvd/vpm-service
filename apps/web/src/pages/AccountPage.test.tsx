import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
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

function renderApp(initialEntry: string) {
  const router = createMemoryRouter(buildAppRoutes(), { initialEntries: [initialEntry] });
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
  it('shows only password change and sign-out when must_change_password is true, handles policy/reuse/current errors, and unlocks after GET /me succeeds', async () => {
    let mustChange = true;
    let passwordPosts = 0;
    let meCalls = 0;
    let failNextMe = false;

    const tempPwd = 'TempPass!1234';
    const nextPwd = 'StrongNew!5678';
    const csrfVal = 'csrf-forced-1';

    const capturedBodies: Array<Record<string, unknown>> = [];
    const capturedCsrfs: Array<string | null> = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (failNextMe) {
          failNextMe = false;
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
        }
        return HttpResponse.json(
          makeMe({ must_change_password: mustChange, csrf_token: csrfVal }),
        );
      }),
      mswHttp.post('*/api/v1/auth/password', async ({ request }) => {
        passwordPosts += 1;
        capturedCsrfs.push(request.headers.get('x-csrf-token'));
        const body = (await request.json()) as Record<string, unknown>;
        capturedBodies.push(body);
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
          return HttpResponse.json(
            { code: 'PASSWORD_REUSED', message: 'Reused' },
            { status: 422 },
          );
        }
        mustChange = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );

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

    // Verify CSRF header and exact payload keys without putting secrets into expect()
    const lastBody = capturedBodies[capturedBodies.length - 1] ?? {};
    expect(Object.keys(lastBody).sort()).toEqual(['current_password', 'new_password']);
    const payloadMatched =
      lastBody['current_password'] === tempPwd && lastBody['new_password'] === nextPwd;
    expect(payloadMatched).toBe(true);
    const csrfMatched = capturedCsrfs[capturedCsrfs.length - 1] === csrfVal;
    expect(csrfMatched).toBe(true);

    // Passwords must NOT be stored anywhere in QueryCache or MutationCache
    const cacheDump = JSON.stringify([
      queryClient.getQueryCache().getAll().map((q) => ({ k: q.queryKey, d: q.state.data })),
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => ({ v: m.state.variables, d: m.state.data })),
    ]);
    const hasSecretInCache = cacheDump.includes(tempPwd) || cacheDump.includes(nextPwd);
    expect(hasSecretInCache).toBe(false);

    // Click Retry -> GET /me succeeds -> unlocks full profile page without another POST /auth/password
    const meCallsBeforeRetry = meCalls;
    fireEvent.click(retryBtn);
    await screen.findByLabelText('Họ và tên');
    expect(passwordPosts).toBe(4);
    expect(meCalls).toBe(meCallsBeforeRetry + 1);
  });

  it('edits profile via PUT /me without sending roles/stations/token, defers locale change until save succeeds, and preserves edits on CSRF error', async () => {
    let putCount = 0;
    const capturedBodies: Array<Record<string, unknown>> = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.put('*/api/v1/me', async ({ request }) => {
        putCount += 1;
        const body = (await request.json()) as Record<string, unknown>;
        capturedBodies.push(body);
        if (putCount === 1) {
          return HttpResponse.json({ code: 'CSRF_INVALID', message: 'Bad CSRF' }, { status: 403 });
        }
        return HttpResponse.json(
          makeMe({
            full_name: String(body['full_name']),
            email: (body['email'] as string | null) ?? null,
            phone: (body['phone'] as string | null) ?? null,
            locale: body['locale'] === 'en' ? 'en' : 'vi',
          }),
        );
      }),
    );

    renderApp('/tai-khoan');

    const fullNameInput = (await screen.findByLabelText('Họ và tên')) as HTMLInputElement;
    const emailInput = screen.getByLabelText('Email') as HTMLInputElement;
    const phoneInput = screen.getByLabelText('Số điện thoại') as HTMLInputElement;

    fireEvent.change(fullNameInput, { target: { value: 'Tên đã cập nhật' } });
    fireEvent.change(emailInput, { target: { value: 'moi@example.com' } });
    fireEvent.change(phoneInput, { target: { value: '' } });

    // Selecting English in profile LanguagePicker must NOT switch UI language before save succeeds
    const englishRadio = screen.getByRole('radio', { name: 'English' });
    fireEvent.click(englishRadio);
    expect(i18n.language).toBe('vi');

    // 1. First save hits 403 CSRF_INVALID -> shows reload error, keeps unsaved input values, stays vi
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    expect(
      await screen.findByText('Phiên làm việc không hợp lệ. Vui lòng tải lại trang và thử lại.'),
    ).toBeTruthy();
    expect(fullNameInput.value).toBe('Tên đã cập nhật');
    expect(i18n.language).toBe('vi');

    // 2. Second save succeeds -> sends only UpdateMeInput keys, switches app language to en
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông tin' }));
    await waitFor(() => {
      expect(i18n.language).toBe('en');
    });
    expect(await screen.findByText('Account profile updated.')).toBeTruthy();

    expect(capturedBodies).toHaveLength(2);
    expect(Object.keys(capturedBodies[1]!).sort()).toEqual([
      'email',
      'full_name',
      'locale',
      'phone',
    ]);
    expect(capturedBodies[1]).toEqual({
      full_name: 'Tên đã cập nhật',
      email: 'moi@example.com',
      phone: null,
      locale: 'en',
    });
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
  it('shows admin-contact hint, translates INVALID_CREDENTIALS / ACCOUNT_DISABLED / 429 live across vi<->en, and routes must_change_password to /tai-khoan ignoring next', async () => {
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
            { code: 'INVALID_CREDENTIALS', message: 'Invalid' },
            { status: 401 },
          );
        }
        if (loginAttempts === 2) {
          return HttpResponse.json(
            { code: 'ACCOUNT_DISABLED', message: 'Disabled' },
            { status: 401 },
          );
        }
        if (loginAttempts === 3) {
          return HttpResponse.json({ code: 'RATE_LIMITED', message: 'Slow down' }, { status: 429 });
        }
        return HttpResponse.json({
          user: makeMe({ must_change_password: true, csrf_token: 'csrf-temp-login' }),
        });
      }),
    );

    const { router } = renderApp('/dang-nhap?next=%2Fnguoi-dung');

    // Contact admin hint is visible on AUTH-01
    await screen.findByText(/liên hệ quản trị viên/i);

    fireEvent.change(screen.getByLabelText('Tên đăng nhập'), { target: { value: 'user.test' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: tempPwd } });

    // 1. INVALID_CREDENTIALS
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(
      await screen.findByText(/Tên đăng nhập hoặc mật khẩu không đúng.*tạm khóa/i),
    ).toBeTruthy();

    // Switch to English -> error and hint update immediately
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(
      await screen.findByText(/Incorrect username or password.*temporarily locked/i),
    ).toBeTruthy();
    expect(screen.getByText(/Forgot your password/i)).toBeTruthy();

    // 2. ACCOUNT_DISABLED
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Account is disabled/i)).toBeTruthy();

    // 3. 429 RATE_LIMITED
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Too many requests/i)).toBeTruthy();

    // 4. Login with must_change_password=true -> goes to /tai-khoan even though next=/nguoi-dung
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/tai-khoan');
    });

    // Password must NOT be in QueryCache or MutationCache
    const cacheDump = JSON.stringify([
      queryClient.getQueryCache().getAll().map((q) => ({ k: q.queryKey, d: q.state.data })),
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => ({ v: m.state.variables, d: m.state.data })),
    ]);
    const leaked = cacheDump.includes(tempPwd);
    expect(leaked).toBe(false);
  });
});
