import type { EmailOutcome, FilterAction, SourceFilterReason } from '../src/types.js';

const FILTER_ACTION_MAP: Record<FilterAction, string> = {
  DAT_LOC: 'TIEP_NHAN',
  BO_QUA: 'BO_QUA',
  HANG_DOI_TAY: 'HANG_DOI_TAY',
};

const REJECT_REASON_MAP: Record<SourceFilterReason, string> = {
  RE_FW: 'RE_FW',
  NGUOI_GUI_LA: 'NON_TMS_SENDER',
  XAC_THUC_THAT_BAI: 'DMARC_FAIL',
  VONG_LAP: 'VONG_LAP',
};

export function toExpected(o: EmailOutcome): Record<string, unknown> {
  return {
    filter_action: FILTER_ACTION_MAP[o.filter.action],
    reject_reason: o.filter.reason === null ? null : REJECT_REASON_MAP[o.filter.reason],
    sender: o.filter.sender,
    sender_ok: o.filter.senderOk,
    subject_ok: o.filter.subjectOk,
    is_re_fw: o.filter.isReFw,
    auth: o.filter.auth,
  };
}
