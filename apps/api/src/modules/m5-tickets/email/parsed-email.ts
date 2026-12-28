import type {
  IncidentSource,
  IntroResult,
  RepeatResult,
  TableFields,
  TowerResult,
} from '@vpm/email-parser';
import type { ParsedEmailV1 } from '@vpm/shared';
import { storableDate, storableText } from './mail-source.js';

export const NO_REPEAT: ParsedEmailV1['repeat'] = { repeat: false, same_problem: null };

function storable(value: unknown): unknown {
  if (typeof value === 'string') {
    return storableText(value);
  }
  if (Array.isArray(value)) {
    return value.map(storable);
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)]));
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
  const parsed: ParsedEmailV1 = {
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
  };
  return storable(parsed) as ParsedEmailV1;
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
