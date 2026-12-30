import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { http as mswHttp, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_ACCOUNTS, toMeDto } from '../../mock/db/accounts';
import { server } from '../../mock/node';
import { vpmTheme } from '../../theme/theme';
import { EmailListPage } from '../emails/EmailListPage';
import { TicketListPage } from './TicketListPage';

const mockUseSession = vi.fn();

vi.mock('../../session/useSession', () => ({
  useSession: () => mockUseSession() as unknown,
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="current-url">{`${loc.pathname}${loc.search}`}</div>;
}

function renderApp(initialUrl: string) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialUrl]}>
          <LocationEcho />
          <Routes>
            <Route path="/ticket" element={<TicketListPage />} />
            <Route path="/hop-thu" element={<EmailListPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  const coord = MOCK_ACCOUNTS.find((a) => a.user.username === 'dieuphoi.mb')!;
  mockUseSession.mockReturnValue({
    me: toMeDto(coord, 'csrf-test'),
    status: 'authenticated',
    roles: ['COORD'],
    getScopeGeneration: () => 0,
  });
});

afterEach(() => {
  server.resetHandlers();
});

describe('Out-of-range page clamping', () => {
  it('TicketListPage clamps page=999 to last valid page while preserving status and page_size filters', async () => {
    server.use(
      mswHttp.get('*/api/v1/stations', () => HttpResponse.json([])),
      mswHttp.get('*/api/v1/customers', () => HttpResponse.json({ total: 0, items: [] })),
      mswHttp.get('*/api/v1/tickets', () => HttpResponse.json({ total: 8, items: [] })),
    );

    const { getByTestId } = renderApp('/ticket?status=SOLVED&page_size=5&page=999');

    await waitFor(() => {
      const url = new URL(getByTestId('current-url').textContent ?? '', 'http://localhost');
      expect(url.pathname).toBe('/ticket');
      expect(url.searchParams.get('status')).toBe('SOLVED');
      expect(url.searchParams.get('page_size')).toBe('5');
      expect(url.searchParams.get('page')).toBe('2');
    });
  });

  it('EmailListPage clamps page=999 to last valid page while preserving state and page_size filters', async () => {
    server.use(mswHttp.get('*/api/v1/emails', () => HttpResponse.json({ total: 7, items: [] })));

    const { getByTestId } = renderApp('/hop-thu?state=DA_TAO_TICKET&page_size=5&page=999');

    await waitFor(() => {
      const url = new URL(getByTestId('current-url').textContent ?? '', 'http://localhost');
      expect(url.pathname).toBe('/hop-thu');
      expect(url.searchParams.get('state')).toBe('DA_TAO_TICKET');
      expect(url.searchParams.get('page_size')).toBe('5');
      expect(url.searchParams.get('page')).toBe('2');
    });
  });
});
