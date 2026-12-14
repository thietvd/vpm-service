import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { TicketHistoryItem } from '@vpm/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { vpmTheme } from '../theme/theme';
import { StatusBadge } from './StatusBadge';
import { TicketHistory } from './TicketHistory';

const SAMPLE_HISTORY: TicketHistoryItem[] = [
  {
    id: 10,
    ticket_no: 'VPM-20261201-0001',
    reference_no: 'INC202612010001',
    tower: 'LEFT',
    call_in_time: '2026-12-01T09:00:00+07:00',
    status: 'SOLVING',
    fault_description: 'Kẹt tiền khay 2 không tự nhả',
    fault_cause: 'THF',
    solution_status: 'SUSP',
    parts: [
      {
        id: 1,
        kind: 'REPLACE',
        sparepart_code: 'SP-001',
        description: 'Cảm biến',
        serial_no: null,
        qty: 1,
        module_level: null,
      },
    ],
    engineer_name: 'KTV Miền Bắc 1',
    dup_flags: ['CANH_BAO_LAP'],
  },
];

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('StatusBadge & TicketHistory responsive & non-clipping behavior', () => {
  it('StatusBadge disables ellipsis clipping so Vietnamese status text is never truncated', () => {
    const { container } = render(
      <MantineProvider theme={vpmTheme}>
        <StatusBadge status="SOLVING" />
      </MantineProvider>,
    );
    const root = container.querySelector<HTMLElement>('.mantine-Badge-root')!;
    const label = container.querySelector<HTMLElement>('.mantine-Badge-label')!;
    expect(root.style.overflow).toBe('visible');
    expect(label.style.whiteSpace).toBe('normal');
    expect(label.style.textOverflow).toBe('clip');
  });

  it('TicketHistory renders desktop table (>= 48em) with non-clipped status and flag badges', () => {
    mockDesktopViewport(true);
    const { container } = render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={SAMPLE_HISTORY} />
      </MantineProvider>,
    );

    expect(screen.getByTestId('ticket-history-desktop')).toBeTruthy();
    expect(screen.queryByTestId('ticket-history-mobile')).toBeNull();
    expect(container.querySelector('table')).not.toBeNull();

    const statusText = screen.getByText('Đang xử lý');
    const flagText = screen.getByText('Cảnh báo lặp');
    expect(statusText.style.whiteSpace).toBe('normal');
    expect(flagText.style.whiteSpace).toBe('normal');
    expect(flagText.style.textOverflow).toBe('clip');
  });

  it('TicketHistory renders stacked cards (< 48em mobile) with no table and full labels', () => {
    mockDesktopViewport(false);
    const { container } = render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={SAMPLE_HISTORY} />
      </MantineProvider>,
    );

    expect(screen.getByTestId('ticket-history-mobile')).toBeTruthy();
    expect(screen.queryByTestId('ticket-history-desktop')).toBeNull();
    expect(container.querySelector('table')).toBeNull();

    expect(screen.getByText('VPM-20261201-0001')).toBeTruthy();
    expect(screen.getByText('INC202612010001')).toBeTruthy();
    expect(screen.getByText('Đang xử lý')).toBeTruthy();
    expect(screen.getByText('Cảnh báo lặp')).toBeTruthy();
    expect(screen.getByText('KTV Miền Bắc 1')).toBeTruthy();
  });
});
