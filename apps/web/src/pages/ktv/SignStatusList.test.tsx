import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TicketSign } from '@vpm/api-client';
import { describe, expect, it, vi } from 'vitest';
import { vpmTheme } from '../../theme/theme';
import { SignStatusList } from './SignStatusList';

function renderWithMantine(ui: React.ReactNode) {
  return render(<MantineProvider theme={vpmTheme}>{ui}</MantineProvider>);
}

const ENG_FIELD_SIGN: TicketSign = {
  id: 1,
  stage: 'SOLVED',
  signer_type: 'ENG',
  submission_no: 0,
  signer_name: 'KTV Miền Bắc 1',
  signer_phone: '09xx xxx 101',
  signer_position: 'Kỹ thuật viên',
  path_d: 'M 20 80 L 180 140',
  signed_at: '2026-12-14T10:00:00+07:00',
  invalidated_at: null,
};

const INVALIDATED_CUSTOMER_SIGN: TicketSign = {
  id: 2,
  stage: 'SOLVED',
  signer_type: 'CUSTOMER',
  submission_no: 0,
  signer_name: 'Cán bộ chi nhánh',
  signer_phone: '09xx xxx 201',
  signer_position: 'Giao dịch viên',
  path_d: 'M 30 90 L 200 120',
  signed_at: '2026-12-14T10:05:00+07:00',
  invalidated_at: '2026-12-14T11:00:00+07:00',
};

describe('SignStatusList', () => {
  it('shows BOTH stage with missing customer signature actionable and bank signing row without button', () => {
    const onSign = vi.fn();

    renderWithMantine(
      <SignStatusList
        signatureStage="BOTH"
        signs={[ENG_FIELD_SIGN, INVALIDATED_CUSTOMER_SIGN]}
        canSignField={true}
        onSign={onSign}
      />,
    );

    expect(screen.getByText('KTV đã ký')).toBeTruthy();
    expect(screen.getByText('Cán bộ chi nhánh chưa ký')).toBeTruthy();
    expect(screen.getByText('Ngân hàng ký sau khi gửi duyệt')).toBeTruthy();
    // BOTH: chữ ký cán bộ tại chỗ là tùy chọn (đổi luồng 15/12/2026).
    expect(
      screen.getByText(
        'Không bắt buộc. Cán bộ chi nhánh vắng mặt thì ký sau trên app sau khi gửi duyệt.',
      ),
    ).toBeTruthy();

    const engBtn = screen.getByTestId('sign-btn-ENG');
    expect(engBtn.textContent).toContain('Ký lại');

    const customerBtn = screen.getByTestId('sign-btn-CUSTOMER');
    expect(customerBtn.textContent).toContain('Ký');
    fireEvent.click(customerBtn);
    expect(onSign).toHaveBeenCalledWith('CUSTOMER');

    // Only 2 sign buttons (ENG and CUSTOMER); no button on bank row
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('shows only post-submission bank signing row for AT_APPROVAL with no field sign controls', () => {
    const onSign = vi.fn();

    renderWithMantine(
      <SignStatusList
        signatureStage="AT_APPROVAL"
        signs={[]}
        canSignField={true}
        onSign={onSign}
      />,
    );

    expect(screen.getByText('Ngân hàng ký sau khi gửi duyệt')).toBeTruthy();
    expect(screen.queryByText(/KTV/)).toBeNull();
    expect(screen.queryByText(/Cán bộ chi nhánh/)).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('shows only field sign rows for BEFORE_SUBMIT and hides buttons when canSignField is false', () => {
    renderWithMantine(
      <SignStatusList
        signatureStage="BEFORE_SUBMIT"
        signs={[ENG_FIELD_SIGN]}
        canSignField={false}
      />,
    );

    expect(screen.getByText('KTV đã ký')).toBeTruthy();
    expect(screen.getByText('Cán bộ chi nhánh chưa ký')).toBeTruthy();
    expect(screen.queryByText('Ngân hàng ký sau khi gửi duyệt')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByText(/Không bắt buộc/)).toBeNull();
  });
});
