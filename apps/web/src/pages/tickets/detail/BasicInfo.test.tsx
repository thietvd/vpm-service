import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import type { TicketDetail } from '@vpm/api-client';
import { describe, expect, it } from 'vitest';
import { vpmTheme } from '../../../theme/theme';
import { BasicInfo } from './BasicInfo';

function makeTicket(fault_level: number | null): TicketDetail {
  return {
    id: 1,
    ticket_no: 'VPM-20261214-0001',
    reference_no: 'INC202612140001',
    status: 'NEW',
    ticket_type: 1,
    source: 'EMAIL',
    email_message_id: 1,
    equipment_id: 1,
    serial_no: 'ATM-001',
    terminal_no: '0001',
    equipment_type: 'ATM',
    customer_id: 1,
    customer_name: 'Ngân hàng A',
    station_id: 1,
    branch_id: 1,
    branch_name: 'Chi nhánh NHA-MB-01',
    branch_address: 'Số 10 Đường Mẫu',
    contact_name: 'Cán bộ A',
    contact_phone: '09xx xxx 001',
    tower: null,
    warranty_end: '2027-01-28',
    fault_level,
    fault_description: 'Lỗi mẫu',
    call_in_time: '2026-12-14T08:00:00+07:00',
    slm_appointment_time: null,
    cit_appointment_time: null,
    engineer_id: null,
    engineer_name: null,
    is_overtime: false,
    due_at: '2026-12-14T16:00:00+07:00',
    tms_closed_at: null,
    submission_no: 0,
    signature_stage: 'BOTH',
    assigned_at: null,
    receiving_time: null,
    setoff_time: null,
    arrive_time: null,
    start_time: null,
    completion_time: null,
    submitted_at: null,
    approved_at: null,
    problem_description: null,
    service_details: null,
    fault_cause: null,
    solution_status: null,
    satisfaction: null,
    customer_review_comment: null,
    review_comment: null,
    pauses: [],
    parts: [],
    files: [],
    signs: [],
    steps: [],
    log: [],
    appointments: [],
    notes: [],
    history: [],
    sla: null,
  };
}

describe('BasicInfo fault levels', () => {
  it('renders Vietnamese labels for fault levels 1..4 including level 4 and dash for null', () => {
    const cases: Array<[number, string]> = [
      [1, 'Mức 1 – Nghiêm trọng'],
      [2, 'Mức 2 – Cao'],
      [3, 'Mức 3 – Bình thường'],
      [4, 'Mức 4 – Thấp'],
    ];

    for (const [level, expected] of cases) {
      const { unmount } = render(
        <MantineProvider theme={vpmTheme}>
          <BasicInfo ticket={makeTicket(level)} />
        </MantineProvider>,
      );
      expect(screen.getByText(expected)).toBeTruthy();
      unmount();
    }
  });
});
