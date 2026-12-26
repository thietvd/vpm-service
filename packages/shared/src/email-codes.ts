export const EMAIL_STATES = [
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
] as const;

export type EmailState = (typeof EMAIL_STATES)[number];

export const SKIP_REASONS = ['RE_FW', 'NGUOI_GUI_LA', 'VONG_LAP', 'TU_CHOI_THU_CONG'] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

export const MANUAL_QUEUE_REASONS = [
  'KHONG_KHOP_MAU',
  'THIEU_TRUONG_BAT_BUOC',
  'BUOC_TMS_LA',
  'LOAI_LOI_CAN_DUYET',
  'KHONG_TIM_THAY_THIET_BI',
  'NHIEU_THIET_BI',
  'KHAC_KHACH_HANG',
  'XAC_THUC_THAT_BAI',
  'LOI_HE_THONG',
] as const;

export type ManualQueueReason = (typeof MANUAL_QUEUE_REASONS)[number];

export const DUP_FLAGS = ['MAY_DANG_CO_TICKET_MO', 'CANH_BAO_LAP'] as const;

export type DupFlag = (typeof DUP_FLAGS)[number];

export const TMS_STEPS = [
  'Assigned',
  'In Progress',
  'Arrived',
  'Pending Arrival',
  'Close',
] as const;

export type TmsStep = (typeof TMS_STEPS)[number];

export const TICKET_WARNING_FLAGS = [
  'MAY_KHONG_CON_SU_DUNG',
  'THIEU_LIEN_HE',
  'THIEU_MUC_SLA',
  'THIEU_CHI_NHANH',
] as const;

export type TicketWarningFlag = (typeof TICKET_WARNING_FLAGS)[number];

export const EMAIL_MODES = ['OFF', 'CHAY_THU', 'HO_TRO', 'TU_DONG'] as const;

export type EmailMode = (typeof EMAIL_MODES)[number];

/** The only values `email_message.last_error` holds: never a library message. */
export const EMAIL_LAST_ERRORS = [
  'EML_FETCH_FAILED',
  'EML_STORE_FAILED',
  'EML_READ_FAILED',
  'PARSE_FAILED',
  'PROCESS_FAILED',
] as const;

export type EmailLastError = (typeof EMAIL_LAST_ERRORS)[number];
