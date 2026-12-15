import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { TICKET_STATUSES } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@vpm/api-client';
import i18n from '../i18n';
import { vpmTheme } from '../theme/theme';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { LoadingState } from './LoadingState';
import { OvertimeBadge } from './OvertimeBadge';
import { SignatureView } from './SignatureView';
import { StatusBadge } from './StatusBadge';
import { TicketHistory } from './TicketHistory';
import { TicketLogs } from './TicketLogs';

function renderWithMantine(ui: React.ReactNode) {
  return render(<MantineProvider theme={vpmTheme}>{ui}</MantineProvider>);
}

const EXPECTED_STATUS_LABELS: Record<(typeof TICKET_STATUSES)[number], string> = {
  NEW: 'Mới tạo',
  ASSIGN: 'Đã giao',
  RECEIVING: 'Đã nhận',
  STARTOFF: 'Đang đi',
  ARRIVED: 'Đã đến',
  SOLVING: 'Đang xử lý',
  SOLVED: 'Đã xử lý',
  APPROVAL: 'Chờ duyệt',
  REJECTED: 'Bị trả lại',
  SUCCESS: 'Hoàn thành',
  DISCARD: 'Đã hủy',
};

describe('Shared UI components', () => {
  it('StatusBadge renders exact Vietnamese label for all 11 statuses', () => {
    for (const status of TICKET_STATUSES) {
      const { unmount } = renderWithMantine(<StatusBadge status={status} />);
      expect(screen.getByText(EXPECTED_STATUS_LABELS[status])).toBeTruthy();
      unmount();
    }
  });

  it('OvertimeBadge renders icon and text when true and renders nothing when false', () => {
    const { container, rerender } = renderWithMantine(<OvertimeBadge is_overtime={false} />);
    expect(screen.queryByText('Quá hạn')).toBeNull();
    expect(container.querySelector('svg')).toBeNull();

    rerender(
      <MantineProvider theme={vpmTheme}>
        <OvertimeBadge is_overtime={true} />
      </MantineProvider>,
    );
    expect(screen.getByText('Quá hạn')).toBeTruthy();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('LoadingState renders requested skeleton rows', () => {
    const { container } = renderWithMantine(<LoadingState rows={4} />);
    expect(container.querySelectorAll('[data-testid="loading-skeleton-row"]')).toHaveLength(4);
  });

  it('EmptyState renders message and optional clear button with 48px mobile touch class', () => {
    const onClear = vi.fn();
    renderWithMantine(<EmptyState message="Không có ticket nào." onClear={onClear} />);
    expect(screen.getByText('Không có ticket nào.')).toBeTruthy();
    const clearBtn = screen.getByRole('button', { name: 'Xóa bộ lọc' });
    expect(clearBtn.className).toContain('vpm-touch-control');
    clearBtn.click();
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('ErrorState translates ApiRequestError code and invokes onRetry with 48px mobile touch class', () => {
    const onRetry = vi.fn();
    renderWithMantine(
      <ErrorState
        error={new ApiRequestError(422, 'MISSING_SIGNATURES', 'Missing')}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    const retryBtn = screen.getByRole('button', { name: 'Thử lại' });
    expect(retryBtn.className).toContain('vpm-touch-control');
    retryBtn.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('SignatureView renders SVG with fixed viewBox 0 0 600 240 and path_d without demo hint in production mode', () => {
    const { container } = renderWithMantine(<SignatureView path_d="M 10 20 L 200 80" />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 600 240');
    const path = svg?.querySelector('path');
    expect(path?.getAttribute('d')).toBe('M 10 20 L 200 80');
    expect(screen.queryByTestId('signature-view-demo-hint')).toBeNull();
  });

  it('SignatureView renders demo:signatureHint below SVG when demo namespace is loaded', () => {
    i18n.addResourceBundle(
      'vi',
      'demo',
      { signatureHint: 'Dữ liệu mẫu, chỉ vẽ nét thử' },
      true,
      true,
    );
    try {
      renderWithMantine(<SignatureView path_d="M 10 20 L 200 80" />);
      const hint = screen.getByTestId('signature-view-demo-hint');
      expect(hint.textContent).toBe('Dữ liệu mẫu, chỉ vẽ nét thử');
    } finally {
      i18n.removeResourceBundle('vi', 'demo');
    }
  });

  it('TicketHistory renders empty state when empty and rows when populated', () => {
    const { rerender } = renderWithMantine(<TicketHistory history={[]} />);
    expect(screen.getByText(/Chưa có lịch sử/i)).toBeTruthy();

    rerender(
      <MantineProvider theme={vpmTheme}>
        <TicketHistory
          history={[
            {
              id: 10,
              ticket_no: 'T202612010001',
              reference_no: 'INC202612010001',
              tower: 'LEFT',
              call_in_time: '2026-12-01T09:00:00+07:00',
              status: 'SUCCESS',
              fault_description: 'Kẹt tiền khay 2',
              fault_cause: 'THF',
              solution_status: 'SUSP',
              parts: [],
              engineer_name: 'KTV Miền Bắc 1',
              dup_flags: ['CANH_BAO_LAP'],
            },
          ]}
        />
      </MantineProvider>,
    );
    expect(screen.getByText('T202612010001')).toBeTruthy();
    expect(screen.getByText('Kẹt tiền khay 2')).toBeTruthy();
  });

  it('TicketLogs renders steps timeline and field change log format', () => {
    renderWithMantine(
      <TicketLogs
        steps={[
          {
            status: 'NEW',
            at: '2026-12-14T08:00:00+07:00',
            user_id: null,
            user_name: null,
            source: 'SYSTEM',
            note: null,
          },
        ]}
        log={[
          {
            field: 'fault_cause',
            old_value: null,
            new_value: 'THF',
            user_id: 3,
            user_name: 'KTV Miền Bắc 1',
            source: 'APP',
            at: '2026-12-14T10:00:00+07:00',
          },
        ]}
        appointments={[]}
        notes={[]}
      />,
    );
    expect(screen.getByText('Mới tạo')).toBeTruthy();
    expect(screen.getByText(/fault_cause FROM '' CHANGE_TO 'THF'/)).toBeTruthy();
  });
});
