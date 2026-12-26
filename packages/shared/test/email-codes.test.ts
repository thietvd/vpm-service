import { describe, expect, it } from 'vitest';
import {
  DUP_FLAGS,
  EMAIL_MODES,
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  TICKET_WARNING_FLAGS,
  TMS_STEPS,
} from '../src/index.js';

describe('email-codes', () => {
  it('exports EMAIL_STATES matching specification', () => {
    expect(EMAIL_STATES).toEqual([
      'MOI',
      'BO_QUA',
      'DA_PHAN_TICH',
      'CHO_XAC_NHAN',
      'HANG_DOI_TAY',
      'TRUNG',
      'DA_CAP_NHAT_TICKET',
      'TMS_KHONG_KHOP',
      'DA_TAO_TICKET',
      'LOI',
    ]);
  });

  it('exports SKIP_REASONS matching specification', () => {
    expect(SKIP_REASONS).toEqual(['RE_FW', 'NGUOI_GUI_LA', 'VONG_LAP', 'TU_CHOI_THU_CONG']);
  });

  it('T01-01: exports MANUAL_QUEUE_REASONS matching specification', () => {
    expect(MANUAL_QUEUE_REASONS).toEqual([
      'KHONG_KHOP_MAU',
      'THIEU_TRUONG_BAT_BUOC',
      'BUOC_TMS_LA',
      'LOAI_LOI_CAN_DUYET',
      'KHONG_TIM_THAY_THIET_BI',
      'NHIEU_THIET_BI',
      'KHAC_KHACH_HANG',
      'XAC_THUC_THAT_BAI',
      'LOI_HE_THONG',
    ]);
  });

  it('exports DUP_FLAGS matching specification', () => {
    expect(DUP_FLAGS).toEqual(['MAY_DANG_CO_TICKET_MO', 'CANH_BAO_LAP']);
  });

  it('exports TMS_STEPS matching specification', () => {
    expect(TMS_STEPS).toEqual(['Assigned', 'In Progress', 'Arrived', 'Pending Arrival', 'Close']);
  });

  it('T01-01: exports TICKET_WARNING_FLAGS matching specification', () => {
    expect(TICKET_WARNING_FLAGS).toEqual([
      'MAY_KHONG_CON_SU_DUNG',
      'THIEU_LIEN_HE',
      'THIEU_MUC_SLA',
      'THIEU_CHI_NHANH',
    ]);
  });

  it('T01-01: exports EMAIL_MODES matching specification', () => {
    expect(EMAIL_MODES).toEqual(['OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG']);
  });
});
