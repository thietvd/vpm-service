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
    has_field_table: o.table.hasFieldTable,
    terminal_no: o.table.terminalNo,
    reference_no: o.table.referenceNo,
    machine_type: o.table.machineType,
    location_tag: o.table.locationTag,
    step: o.table.step,
    step_raw: o.table.stepRaw,
    step_multi_line: o.table.stepMultiLine,
    step_valid: o.table.stepValid,
    problem_first_line: o.table.problemFirstLine,
    contacts_count: o.table.contacts.length,
    has_primary_contact: o.table.hasPrimaryContact,
    events_count: o.table.eventsCount,
    email_type: o.table.emailType,
    fault_start_time: o.table.faultStartTime,
    tower: o.tower.tower,
    tower_note: o.tower.towerNote,
    tower_inferred: o.tower.towerInferred,
    tower_raw_kind: o.tower.towerRawKind,
    intro_form: o.intro.introForm,
    fault_name: o.faultName,
    fault_category: o.intro.faultCategory,
    is_d10_review_fault: o.isReviewFault,
    lifecycle: o.lifecycle,
    queue_reason: o.queueReason,
    repeat_24h: o.repeat.repeat,
    repeat_24h_same_problem: o.repeat.sameProblem,
  };
}
