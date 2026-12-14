import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { MOCK_ACCOUNTS, toMeDto } from '../db/accounts';
import { clearDemoAction, publish } from './events';
import NextStepNotice from './NextStepNotice';
import demoVi from './vi.json';

const mockSwitchRole = vi.fn<(...args: [string, string?]) => Promise<void>>();
const mockUseSession = vi.fn();

vi.mock('../../session/useSession', () => ({
  useSession: () => mockUseSession() as unknown,
}));

vi.mock('./useDemoSession', () => ({
  useDemoSession: () => ({
    switchRole: mockSwitchRole,
    resetDemo: vi.fn(),
    isSwitching: false,
    isResetting: false,
  }),
}));

function renderNotice() {
  return render(
    <MantineProvider theme={vpmTheme}>
      <MemoryRouter>
        <NextStepNotice />
      </MemoryRouter>
    </MantineProvider>,
  );
}

describe('NextStepNotice', () => {
  beforeEach(() => {
    if (!i18next.hasResourceBundle('vi', 'demo')) {
      i18next.addResourceBundle('vi', 'demo', demoVi, true, true);
    }
    mockSwitchRole.mockReset();
    mockSwitchRole.mockResolvedValue(undefined);
    clearDemoAction();
    const coord = MOCK_ACCOUNTS.find((a) => a.user.username === 'dieuphoi.mb')!;
    mockUseSession.mockReturnValue({
      me: toMeDto(coord, 'csrf-1'),
      status: 'authenticated',
      roles: ['COORD'],
    });
  });

  afterEach(() => {
    clearDemoAction();
  });

  it('shows link to ticket detail for EMAIL_SIMULATED when current user is dieuphoi.mb', () => {
    publish({ kind: 'EMAIL_SIMULATED', ticket_id: 99, ticket_no: 'T202612140099' });
    renderNotice();

    const notice = screen.getByTestId('next-step-notice');
    expect(notice).toBeTruthy();
    expect(notice.textContent).toContain('T202612140099');
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('/ticket/99');
  });

  it('offers switch button to matched KTV account on ASSIGNED and calls switchRole with /viec-cua-toi/:id', () => {
    publish({
      kind: 'ASSIGNED',
      ticket_id: 42,
      ticket_no: 'T202612140042',
      engineer_id: 3,
      engineer_name: 'KTV Miền Bắc 1',
    });
    renderNotice();

    const btn = screen.getByRole('button', { name: /Chuyển sang KTV Miền Bắc 1/ });
    fireEvent.click(btn);
    expect(mockSwitchRole).toHaveBeenCalledWith('ktv.mb1', '/viec-cua-toi/42');
  });

  it('does not show switch button when engineer has no demo account', () => {
    publish({
      kind: 'ASSIGNED',
      ticket_id: 43,
      ticket_no: 'T202612140043',
      engineer_id: 99,
      engineer_name: 'KTV Miền Bắc 3',
    });
    renderNotice();

    expect(screen.getByText(/KTV Miền Bắc 3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Chuyển sang/ })).toBeNull();
  });

  it('offers switch button to nganhang.a for REVIEW_COMMENT_SAVED on Bank A, and none for Bank C', () => {
    publish({
      kind: 'REVIEW_COMMENT_SAVED',
      ticket_id: 1,
      ticket_no: 'T202612140001',
      customer_id: 1,
      customer_name: 'Ngân hàng A',
      branch_id: 1,
    });
    const { rerender } = renderNotice();

    const btn = screen.getByRole('button', { name: /Chuyển sang Người ký Ngân hàng A/ });
    fireEvent.click(btn);
    expect(mockSwitchRole).toHaveBeenCalledWith('nganhang.a', '/ky-xac-nhan/1');

    publish({
      kind: 'REVIEW_COMMENT_SAVED',
      ticket_id: 4,
      ticket_no: 'T202612140004',
      customer_id: 3,
      customer_name: 'Ngân hàng C',
      branch_id: 41,
    });
    rerender(
      <MantineProvider theme={vpmTheme}>
        <MemoryRouter>
          <NextStepNotice />
        </MemoryRouter>
      </MantineProvider>,
    );

    expect(screen.getByText(/Ngân hàng C/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Chuyển sang/ })).toBeNull();
  });

  it('shows completed message without switch button for APPROVED and SIGNED', () => {
    publish({ kind: 'APPROVED', ticket_id: 3, ticket_no: 'T202612140003' });
    renderNotice();

    expect(screen.getByText(/Đã hoàn thành/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Chuyển sang/ })).toBeNull();
  });
});
