import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18next from '../../i18n';
import { DEMO_PASSWORD } from '../../mock/db/accounts';
import { server } from '../../mock/node';
import { SessionProvider } from '../../session/SessionProvider';
import { vpmTheme } from '../../theme/theme';
import { CustomersPage } from './CustomersPage';
import { EquipmentPage } from './EquipmentPage';
import { SlaPage } from './SlaPage';

function mockDesktopViewport(isDesktop: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query.includes('min-width: 48em') ? isDesktop : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <MantineProvider theme={vpmTheme}>
        <SessionProvider>{ui}</SessionProvider>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  vi.restoreAllMocks();
  await i18next.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

async function loginAsAdmin() {
  const res = await fetch('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
  });
  expect(res.status).toBe(200);
}

describe('Sample pages responsive mobile cards vs desktop tables', () => {
  it('CustomersPage renders table on desktop (>= 48em) and stacked cards without table on mobile (< 48em)', async () => {
    await loginAsAdmin();

    mockDesktopViewport(true);
    const desktopRender = renderWithProviders(<CustomersPage />);
    expect(await screen.findByTestId('sample-customers-desktop')).toBeTruthy();
    expect(screen.queryByTestId('sample-customers-mobile')).toBeNull();
    expect(desktopRender.container.querySelector('table')).not.toBeNull();
    expect(screen.getAllByTestId('sample-customer-row')).toHaveLength(3);
    desktopRender.unmount();

    mockDesktopViewport(false);
    const mobileRender = renderWithProviders(<CustomersPage />);
    const mobileRoot = await screen.findByTestId('sample-customers-mobile');
    expect(mobileRoot).toBeTruthy();
    expect(screen.queryByTestId('sample-customers-desktop')).toBeNull();
    expect(mobileRender.container.querySelector('table')).toBeNull();
    expect(
      mobileRender.container.querySelector('.mantine-TableScrollContainer-scrollContainer'),
    ).toBeNull();
    expect(screen.getAllByTestId('sample-customer-card')).toHaveLength(3);
    expect(mobileRoot.textContent).toContain('Ngân hàng A');
    expect(mobileRoot.textContent).toContain('VIP');
    expect(mobileRoot.textContent).toContain('Trung bình');

    await act(async () => {
      await i18next.changeLanguage('en');
    });
    expect(mobileRoot.textContent).toContain('Customer level');
    expect(mobileRoot.textContent).toContain('Medium');
    mobileRender.unmount();
  });

  it('EquipmentPage renders table on desktop (>= 48em) and stacked cards without table on mobile (< 48em)', async () => {
    await loginAsAdmin();

    mockDesktopViewport(true);
    const desktopRender = renderWithProviders(<EquipmentPage />);
    expect(await screen.findByTestId('sample-equipment-desktop')).toBeTruthy();
    expect(screen.queryByTestId('sample-equipment-mobile')).toBeNull();
    expect(desktopRender.container.querySelector('table')).not.toBeNull();
    expect(screen.getAllByTestId('sample-equipment-row').length).toBeGreaterThan(0);
    desktopRender.unmount();

    mockDesktopViewport(false);
    const mobileRender = renderWithProviders(<EquipmentPage />);
    const mobileRoot = await screen.findByTestId('sample-equipment-mobile');
    expect(mobileRoot).toBeTruthy();
    expect(screen.queryByTestId('sample-equipment-desktop')).toBeNull();
    expect(mobileRender.container.querySelector('table')).toBeNull();
    expect(
      mobileRender.container.querySelector('.mantine-TableScrollContainer-scrollContainer'),
    ).toBeNull();
    expect(screen.getAllByTestId('sample-equipment-card')).toHaveLength(20);
    expect(mobileRoot.textContent).toContain('Mã Terminal');
    expect(mobileRoot.textContent).toContain('Trạm');

    await act(async () => {
      await i18next.changeLanguage('en');
    });
    expect(mobileRoot.textContent).toContain('Terminal ID');
    expect(mobileRoot.textContent).toContain('Warranty end');
    mobileRender.unmount();
  });

  it('SlaPage renders table on desktop (>= 48em) and stacked cards without table on mobile (< 48em)', async () => {
    await loginAsAdmin();

    mockDesktopViewport(true);
    const desktopRender = renderWithProviders(<SlaPage />);
    expect(await screen.findByTestId('sample-sla-desktop')).toBeTruthy();
    expect(screen.queryByTestId('sample-sla-mobile')).toBeNull();
    expect(desktopRender.container.querySelector('table')).not.toBeNull();
    expect(screen.getAllByTestId('sample-sla-row')).toHaveLength(4);
    desktopRender.unmount();

    mockDesktopViewport(false);
    const mobileRender = renderWithProviders(<SlaPage />);
    const mobileRoot = await screen.findByTestId('sample-sla-mobile');
    expect(mobileRoot).toBeTruthy();
    expect(screen.queryByTestId('sample-sla-desktop')).toBeNull();
    expect(mobileRender.container.querySelector('table')).toBeNull();
    expect(
      mobileRender.container.querySelector('.mantine-TableScrollContainer-scrollContainer'),
    ).toBeNull();
    expect(screen.getAllByTestId('sample-sla-card')).toHaveLength(4);
    expect(mobileRoot.textContent).toContain('Service Level A');
    expect(mobileRoot.textContent).toContain('TAT không linh kiện');

    await act(async () => {
      await i18next.changeLanguage('en');
    });
    expect(mobileRoot.textContent).toContain('TAT without part');
    expect(mobileRoot.textContent).toContain('TAT with part');
    mobileRender.unmount();
  });
});
