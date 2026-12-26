import { MANUAL_QUEUE_REASONS, type ManualQueueReason, type TmsStep } from '@vpm/shared';
import { isAssignmentStep, type IncidentMail } from './incident.js';
import type {
  IncidentSource,
  Lifecycle,
  OwnReason,
  PriorTicket,
  RepeatResult,
  SourceFilterResult,
} from './types.js';

const MANUAL_QUEUE_REASON_SET: ReadonlySet<string> = new Set(MANUAL_QUEUE_REASONS);
const MS_PER_HOUR = 3_600_000;

function isManualQueueReason(value: string | null): value is ManualQueueReason {
  return value !== null && MANUAL_QUEUE_REASON_SET.has(value);
}

/** Reasons that depend on this mail alone, checked in this order (design §6.3). */
export function ownQueueReason(t: IncidentSource): OwnReason | null {
  if (!t.hasFieldTable) {
    return 'KHONG_KHOP_MAU';
  }
  if (!t.stepValid) {
    return 'BUOC_TMS_LA';
  }
  if (
    t.referenceNo === null ||
    (isAssignmentStep(t.step) && (t.terminalNo === null || t.faultStartTime === null))
  ) {
    return 'THIEU_TRUONG_BAT_BUOC';
  }
  return null;
}

/** Null when the mail cannot join an incident: no field table, unknown step or no INC code. */
export function incidentMailOf(
  t: IncidentSource,
  towerKey: string,
  meta: Pick<IncidentMail, 'key' | 'receivedAt' | 'headerDate' | 'isReviewFault' | 'blocked'>,
): IncidentMail | null {
  if (!t.hasFieldTable || !t.stepValid || t.referenceNo === null) {
    return null;
  }
  return {
    ...meta,
    step: t.step as TmsStep,
    problemKey: t.problemLines.join('\n'),
    towerKey,
    missingFields: ownQueueReason(t) !== null,
  };
}

export function queueReasonOf(
  filter: SourceFilterResult,
  lifecycle: Lifecycle | null,
): ManualQueueReason | null {
  if (filter.action === 'HANG_DOI_TAY') {
    return isManualQueueReason(filter.reason) ? filter.reason : null;
  }

  if (
    lifecycle === 'KHONG_KHOP_MAU' ||
    lifecycle === 'BUOC_TMS_LA' ||
    lifecycle === 'THIEU_TRUONG_BAT_BUOC' ||
    lifecycle === 'LOAI_LOI_CAN_DUYET'
  ) {
    return lifecycle;
  }

  return null;
}

export function checkRepeat(
  c: PriorTicket,
  prior: PriorTicket[],
  windowHours: number,
): RepeatResult {
  const currentMs = Date.parse(c.faultStartTime);
  if (Number.isNaN(currentMs)) {
    return { repeat: false, sameProblem: null };
  }

  const windowMs = windowHours * MS_PER_HOUR;
  let matched = false;
  let sameProblem = false;

  for (const p of prior) {
    if (p.referenceNo === c.referenceNo) {
      continue;
    }
    const priorMs = Date.parse(p.faultStartTime);
    if (Number.isNaN(priorMs)) {
      continue;
    }
    if (Math.abs(currentMs - priorMs) <= windowMs) {
      matched = true;
      if (p.problemFirstLine === c.problemFirstLine) {
        sameProblem = true;
      }
    }
  }

  if (!matched) {
    return { repeat: false, sameProblem: null };
  }

  return { repeat: true, sameProblem };
}
