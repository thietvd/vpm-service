import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApiRequestError, type TicketHistoryItem } from '@vpm/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18next from '../i18n';
import { vpmTheme } from '../theme/theme';
import { ErrorState } from './ErrorState';
import { LanguagePicker } from './LanguagePicker';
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

const TOWER_HISTORY: TicketHistoryItem[] = [
  { ...SAMPLE_HISTORY[0]!, id: 11, ticket_no: 'VPM-20261214-0001', tower: 'LEFT' },
  { ...SAMPLE_HISTORY[0]!, id: 12, ticket_no: 'VPM-20261214-0002', tower: 'RIGHT' },
  { ...SAMPLE_HISTORY[0]!, id: 13, ticket_no: 'VPM-20261214-0003', tower: null },
];

const CAUSE_SOLUTION_HISTORY: TicketHistoryItem[] = [
  {
    ...SAMPLE_HISTORY[0]!,
    id: 21,
    ticket_no: 'VPM-20261214-0021',
    fault_cause: 'THF',
    solution_status: 'SUSP',
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 22,
    ticket_no: 'VPM-20261214-0022',
    fault_cause: 'TNP',
    solution_status: 'SWUP',
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 23,
    ticket_no: 'VPM-20261214-0023',
    fault_cause: 'CLI',
    solution_status: null,
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 24,
    ticket_no: 'VPM-20261214-0024',
    fault_cause: null,
    solution_status: null,
  },
];

const UNKNOWN_CODE_HISTORY: TicketHistoryItem[] = [
  {
    ...SAMPLE_HISTORY[0]!,
    id: 31,
    ticket_no: 'VPM-20261214-0031',
    tower: 'CENTER' as unknown as TicketHistoryItem['tower'],
    fault_cause: 'XYZ_LA' as unknown as TicketHistoryItem['fault_cause'],
    solution_status: 'UNKNOWN_SOL' as unknown as TicketHistoryItem['solution_status'],
    dup_flags: ['CANH_BAO_LAP'],
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 32,
    ticket_no: 'VPM-20261214-0032',
    tower: null,
    fault_cause: { toString: 0 } as unknown as TicketHistoryItem['fault_cause'],
    solution_status: null,
    dup_flags: [],
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 33,
    ticket_no: 'VPM-20261214-0033',
    tower: null,
    fault_cause: '__proto__' as unknown as TicketHistoryItem['fault_cause'],
    solution_status: 'toString' as unknown as TicketHistoryItem['solution_status'],
    dup_flags: [],
  },
  {
    ...SAMPLE_HISTORY[0]!,
    id: 34,
    ticket_no: 'VPM-20261214-0034',
    tower: null,
    fault_cause: null,
    solution_status: null,
    dup_flags: [],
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

afterEach(async () => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  await i18next.changeLanguage('vi');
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

describe('TicketHistory bilingual tower rendering', () => {
  it('translates LEFT, RIGHT and renders dash for null in desktop table across vi and en', async () => {
    mockDesktopViewport(true);
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={TOWER_HISTORY} />
      </MantineProvider>,
    );

    const desktop = screen.getByTestId('ticket-history-desktop');
    expect(desktop.textContent).toContain('Trái (LEFT)');
    expect(desktop.textContent).toContain('Phải (RIGHT)');
    expect(desktop.textContent).toContain('—');

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(desktop.textContent).toContain(i18next.t('coord:towers.LEFT'));
    expect(desktop.textContent).toContain(i18next.t('coord:towers.RIGHT'));
    expect(desktop.textContent).not.toContain('Trái (LEFT)');
    expect(desktop.textContent).not.toContain('Phải (RIGHT)');
  });

  it('translates LEFT, RIGHT and renders dash for null in mobile cards across vi and en', async () => {
    mockDesktopViewport(false);
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={TOWER_HISTORY} />
      </MantineProvider>,
    );

    const mobile = screen.getByTestId('ticket-history-mobile');
    expect(mobile.textContent).toContain('Trái (LEFT)');
    expect(mobile.textContent).toContain('Phải (RIGHT)');
    expect(mobile.textContent).toContain('—');

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(mobile.textContent).toContain(i18next.t('coord:towers.LEFT'));
    expect(mobile.textContent).toContain(i18next.t('coord:towers.RIGHT'));
    expect(mobile.textContent).not.toContain('Trái (LEFT)');
    expect(mobile.textContent).not.toContain('Phải (RIGHT)');
  });
});

describe('TicketHistory bilingual fault_cause, solution_status, and unknown code fallback', () => {
  it('translates fault_cause and solution_status in desktop table across vi and en', async () => {
    mockDesktopViewport(true);
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={CAUSE_SOLUTION_HISTORY} />
      </MantineProvider>,
    );

    const desktop = screen.getByTestId('ticket-history-desktop');
    expect(desktop.textContent).toContain('THF – Lỗi phần cứng / SUSP – KPSC có thay linh kiện');
    expect(desktop.textContent).toContain(
      'TNP – Lỗi mạng hoặc nguồn / SWUP – KPSC không thay linh kiện',
    );
    expect(desktop.textContent).toContain('CLI – Vệ sinh công nghiệp');
    expect(desktop.textContent).not.toContain('THF / SUSP');
    expect(desktop.textContent).not.toContain('TNP / SWUP');

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(desktop.textContent).toContain(
      'THF – Hardware fault / SUSP – Repaired with part replacement',
    );
    expect(desktop.textContent).toContain(
      'TNP – Network or power issue / SWUP – Repaired without part replacement',
    );
    expect(desktop.textContent).toContain('CLI – Industrial cleaning');
    expect(desktop.textContent).not.toContain('Lỗi phần cứng');
  });

  it('translates fault_cause and solution_status in mobile cards across vi and en', async () => {
    mockDesktopViewport(false);
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory history={CAUSE_SOLUTION_HISTORY} />
      </MantineProvider>,
    );

    const mobile = screen.getByTestId('ticket-history-mobile');
    expect(mobile.textContent).toContain('THF – Lỗi phần cứng / SUSP – KPSC có thay linh kiện');
    expect(mobile.textContent).toContain(
      'TNP – Lỗi mạng hoặc nguồn / SWUP – KPSC không thay linh kiện',
    );
    expect(mobile.textContent).toContain('CLI – Vệ sinh công nghiệp');
    expect(mobile.textContent).not.toContain('THF / SUSP');

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(mobile.textContent).toContain(
      'THF – Hardware fault / SUSP – Repaired with part replacement',
    );
    expect(mobile.textContent).toContain(
      'TNP – Network or power issue / SWUP – Repaired without part replacement',
    );
    expect(mobile.textContent).toContain('CLI – Industrial cleaning');
    expect(mobile.textContent).not.toContain('Lỗi phần cứng');
  });

  it('handles null, non-string malformed values, unknown fault_cause/solution_status codes, and restores dash for non-LEFT/RIGHT tower without throwing', async () => {
    const getRecordField = (
      root: HTMLElement,
      isDesktop: boolean,
      ticketNo: string,
      label: string,
    ): string => {
      if (isDesktop) {
        const headers = Array.from(root.querySelectorAll('thead th')).map(
          (th) => th.textContent?.trim() ?? '',
        );
        const colIdx = headers.indexOf(label);
        expect(colIdx, `column "${label}" must exist`).toBeGreaterThanOrEqual(0);
        const row = Array.from(root.querySelectorAll('tbody tr')).find((tr) =>
          tr.textContent?.includes(ticketNo),
        );
        expect(row, `row "${ticketNo}" must exist`).toBeTruthy();
        return row?.querySelectorAll('td')[colIdx]?.textContent?.trim() ?? '';
      }

      const card = Array.from(root.querySelectorAll('.mantine-Card-root')).find((el) =>
        el.textContent?.includes(ticketNo),
      );
      expect(card, `card "${ticketNo}" must exist`).toBeTruthy();
      const labelEl = Array.from(card?.querySelectorAll('p') ?? []).find(
        (p) => p.textContent?.trim() === label,
      );
      expect(labelEl, `field "${label}" in card "${ticketNo}" must exist`).toBeTruthy();
      return labelEl?.nextElementSibling?.textContent?.trim() ?? '';
    };

    for (const isDesktop of [true, false]) {
      mockDesktopViewport(isDesktop);
      await i18next.changeLanguage('vi');

      const { unmount } = render(
        <MantineProvider theme={vpmTheme}>
          <TicketHistory history={UNKNOWN_CODE_HISTORY} />
        </MantineProvider>,
      );

      const root = screen.getByTestId(
        isDesktop ? 'ticket-history-desktop' : 'ticket-history-mobile',
      );

      const assertAllRecords = () => {
        const causeLabel = i18next.t('ticket:history.columns.causeAndSolution');
        const towerLabel = i18next.t('ticket:history.columns.tower');

        expect(getRecordField(root, isDesktop, 'VPM-20261214-0031', towerLabel)).toBe('—');
        expect(getRecordField(root, isDesktop, 'VPM-20261214-0031', causeLabel)).toBe(
          'XYZ_LA / UNKNOWN_SOL',
        );
        expect(getRecordField(root, isDesktop, 'VPM-20261214-0032', causeLabel)).toBe('—');
        expect(getRecordField(root, isDesktop, 'VPM-20261214-0033', causeLabel)).toBe(
          '__proto__ / toString',
        );
        expect(getRecordField(root, isDesktop, 'VPM-20261214-0034', causeLabel)).toBe('—');
        expect(root.textContent).not.toContain('CENTER');
        expect(root.textContent).not.toContain('faultCauses.');
        expect(root.textContent).not.toContain('solutionStatuses.');
      };

      assertAllRecords();

      await act(async () => {
        await i18next.changeLanguage('en');
      });

      assertAllRecords();

      unmount();
    }
  });
});

describe('ErrorState live language switch', () => {
  it('re-translates displayed error immediately when language changes', async () => {
    await i18next.changeLanguage('vi');
    const err = new ApiRequestError(429, 'RATE_LIMITED', 'Raw backend text', {
      reason: 'LOCK_TIMEOUT',
    });

    render(
      <MantineProvider theme={vpmTheme}>
        <ErrorState error={err} onRetry={vi.fn()} />
      </MantineProvider>,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(i18next.t('errors:LOCK_TIMEOUT'));
    expect(alert.textContent).not.toContain('Raw backend text');

    await act(async () => {
      await i18next.changeLanguage('en');
    });

    expect(alert.textContent).toContain(i18next.t('errors:LOCK_TIMEOUT'));
    expect(alert.textContent).toContain(i18next.t('common:retry'));
  });
});

describe('LanguagePicker standalone vs controlled modes', () => {
  it('updates i18next and sessionStorage in standalone mode', async () => {
    await i18next.changeLanguage('vi');

    render(
      <MantineProvider theme={vpmTheme}>
        <LanguagePicker />
      </MantineProvider>,
    );

    const enRadio = screen.getByRole('radio', { name: 'English' });
    act(() => {
      fireEvent.click(enRadio);
    });

    expect(i18next.language).toBe('en');
    expect(sessionStorage.getItem('vpm.locale')).toBe('en');
  });

  it('calls onChange without mutating i18next or sessionStorage in controlled mode', async () => {
    await i18next.changeLanguage('vi');
    const onChange = vi.fn();

    render(
      <MantineProvider theme={vpmTheme}>
        <LanguagePicker value="vi" onChange={onChange} />
      </MantineProvider>,
    );

    const enRadio = screen.getByRole('radio', { name: 'English' });
    act(() => {
      fireEvent.click(enRadio);
    });

    expect(onChange).toHaveBeenCalledWith('en');
    expect(i18next.language).toBe('vi');
    expect(sessionStorage.getItem('vpm.locale')).toBeNull();
  });
});
