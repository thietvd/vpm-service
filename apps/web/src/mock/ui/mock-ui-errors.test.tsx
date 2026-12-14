import { MantineProvider } from '@mantine/core';
import { Notifications, notifications } from '@mantine/notifications';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../../api/http';
import i18next from '../../i18n';
import { queryClient } from '../../queries/query-client';
import { SessionProvider } from '../../session/SessionProvider';
import { vpmTheme } from '../../theme/theme';
import { DEMO_PASSWORD } from '../db/accounts';
import { server } from '../node';
import LoginAccounts from './LoginAccounts';
import RoleSwitcher from './RoleSwitcher';
import demoVi from './vi.json';

beforeAll(() => {
  if (!i18next.hasResourceBundle('vi', 'demo')) {
    i18next.addResourceBundle('vi', 'demo', demoVi, true, true);
  }
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  queryClient.clear();
  http.setCsrfToken(null);
  notifications.clean();
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

describe('MOCK_STORAGE_FULL error propagation to demo UI', () => {
  it('shows translated MOCK_STORAGE_FULL hint in LoginAccounts when storage quota is exceeded', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/dang-nhap',
          element: (
            <MantineProvider theme={vpmTheme}>
              <Notifications />
              <QueryClientProvider client={queryClient}>
                <SessionProvider>
                  <LoginAccounts />
                </SessionProvider>
              </QueryClientProvider>
            </MantineProvider>
          ),
        },
      ],
      { initialEntries: ['/dang-nhap'] },
    );

    render(<RouterProvider router={router} />);

    const accountBtn = await screen.findByText('Điều phối viên Miền Bắc');

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    await act(async () => {
      accountBtn.click();
    });

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Làm lại từ đầu');
    });
  });

  it('shows translated MOCK_STORAGE_FULL error in RoleSwitcher when storage quota is exceeded', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });

    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <MantineProvider theme={vpmTheme}>
              <Notifications />
              <QueryClientProvider client={queryClient}>
                <SessionProvider>
                  <RoleSwitcher />
                </SessionProvider>
              </QueryClientProvider>
            </MantineProvider>
          ),
        },
      ],
      { initialEntries: ['/'] },
    );

    render(<RouterProvider router={router} />);

    const trigger = await screen.findByTestId('role-switcher-trigger');
    await act(async () => {
      trigger.click();
    });

    const ktvOption = await screen.findByText('KTV Miền Bắc 1');

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    await act(async () => {
      ktvOption.click();
    });

    await waitFor(() => {
      expect(screen.getByText(/Làm lại từ đầu/)).toBeTruthy();
    });
  });
});
