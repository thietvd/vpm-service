import type {
  ContactLine,
  EmailType,
  IncidentSource,
  IntroResult,
  MatchReason,
  RepeatResult,
  TableFields,
  TowerResult,
  TowerSide,
} from '@vpm/email-parser';
import type { EquipmentLookupResult, TicketWarningFlag } from '@vpm/shared';
import { storableDate, storableText } from './mail-source.js';

/** Content of `email_message.parsed` (design §12.2). `v` is the version of this structure. */
export interface ParsedEmailV1 {
  v: 1;
  subject_ok: boolean;
  email_type: EmailType;
  has_field_table: boolean;
  terminal_no: string | null;
  reference_no: string | null;
  atm_name: { machine_type: string; location_tag: string };
  address: string;
  /** The last line that is not empty, also when TMS sends an unknown step. */
  step: string;
  step_valid: boolean;
  tms_step_raw: string;
  /** ISO 8601, `+07:00`. */
  fault_start_time: string | null;
  problem_lines: string[];
  fault_description: string;
  fault_name: string;
  intro_text: string;
  intro_fault_name: string;
  fault_category: string | null;
  /** Table, then row, then cell. */
  events: string[][][];
  tower: {
    tower: TowerSide;
    tower_note: string | null;
    tower_inferred: boolean;
    tower_key: string;
  };
  contacts: ContactLine[];
  is_review_fault: boolean;
  /** Null when the mail is not an assignment, or has no `ATM ID`. */
  match: { result: EquipmentLookupResult; no_type: 2; reason: MatchReason | null } | null;
  /** Only when the device matched (`match.reason` is null). */
  enrich: {
    equipment_id: number;
    station_id: number;
    branch_id: number | null;
    equipment_type: string | null;
    equipment_line: string | null;
    sla_level_id: number | null;
    contact: { source: 'EMAIL' | 'DANH_BA'; name: string; phone: string } | null;
  } | null;
  warning_flags: TicketWarningFlag[];
  /** Assignment whose `header_date` is later than a Close already received. */
  after_close: boolean;
  repeat: { repeat: boolean; same_problem: boolean | null };
}

export const NO_REPEAT: ParsedEmailV1['repeat'] = { repeat: false, same_problem: null };

function storableStrings<T>(value: T): T {
  if (typeof value === 'string') {
    return storableText(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map(storableStrings) as T;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, item]) => [key, storableStrings(item)]);
    return Object.fromEntries(entries) as T;
  }
  return value;
}

/**
 * What one mail says on its own. The D10 result, the device and everything that depends on other
 * mails keep their empty value until the customer lock is held.
 */
export function toParsedEmail(i: {
  subjectOk: boolean;
  table: TableFields;
  tower: TowerResult;
  intro: IntroResult;
  faultName: string;
}): ParsedEmailV1 {
  const { table, tower, intro } = i;
  const startsAt = table.faultStartTime;
  return storableStrings<ParsedEmailV1>({
    v: 1,
    subject_ok: i.subjectOk,
    email_type: table.emailType,
    has_field_table: table.hasFieldTable,
    terminal_no: table.terminalNo,
    reference_no: table.referenceNo,
    atm_name: { machine_type: table.machineType, location_tag: table.locationTag },
    address: table.address,
    step: table.step,
    step_valid: table.stepValid,
    tms_step_raw: table.stepRaw,
    fault_start_time:
      startsAt !== null && storableDate(new Date(startsAt)) !== null ? startsAt : null,
    problem_lines: table.problemLines,
    fault_description: table.problemLines.join('\n'),
    fault_name: i.faultName,
    intro_text: intro.introText,
    intro_fault_name: intro.introFaultName,
    fault_category: intro.faultCategory,
    events: table.events,
    tower: {
      tower: tower.tower,
      tower_note: tower.towerNote,
      tower_inferred: tower.towerInferred,
      tower_key: tower.towerKey,
    },
    contacts: table.contactLines,
    is_review_fault: false,
    match: null,
    enrich: null,
    warning_flags: [],
    after_close: false,
    repeat: NO_REPEAT,
  });
}

/** Rebuilds what the incident rules of the parser need from a stored mail. */
export function incidentSourceOf(parsed: ParsedEmailV1): IncidentSource {
  return {
    hasFieldTable: parsed.has_field_table,
    stepValid: parsed.step_valid,
    step: parsed.step,
    referenceNo: parsed.reference_no,
    terminalNo: parsed.terminal_no,
    faultStartTime: parsed.fault_start_time,
    problemLines: parsed.problem_lines,
  };
}

export function firstProblemLine(parsed: ParsedEmailV1): string {
  return parsed.problem_lines[0] ?? '';
}

export function isAssignment(parsed: ParsedEmailV1): boolean {
  return parsed.step === 'Assigned' || parsed.step === 'In Progress';
}

export function toStoredRepeat(result: RepeatResult): ParsedEmailV1['repeat'] {
  return { repeat: result.repeat, same_problem: result.sameProblem };
}
