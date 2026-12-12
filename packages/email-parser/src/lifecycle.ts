import { MANUAL_QUEUE_REASONS, type ManualQueueReason } from '@vpm/shared';
import type {
  IncSnapshot,
  Lifecycle,
  PriorTicket,
  RepeatResult,
  SourceFilterResult,
  TableFields,
  TowerResult,
} from './types.js';

const MANUAL_QUEUE_REASON_SET: ReadonlySet<string> = new Set(MANUAL_QUEUE_REASONS);
const MS_PER_HOUR = 3_600_000;

function isManualQueueReason(value: string | null): value is ManualQueueReason {
  return value !== null && MANUAL_QUEUE_REASON_SET.has(value);
}

export function incSnapshot(t: TableFields, tower: TowerResult, closedSeen: boolean): IncSnapshot {
  return {
    problemKey: t.problemLines.join('\n'),
    towerKey: tower.towerKey,
    closedSeen,
  };
}

export function decideLifecycle(
  t: TableFields,
  isReviewFault: boolean,
  last: IncSnapshot | undefined,
  current: IncSnapshot,
): Lifecycle {
  if (!t.hasFieldTable) {
    return 'KHONG_KHOP_MAU';
  }

  if (!t.stepValid) {
    return 'BUOC_TMS_LA';
  }

  const isAssignmentStep = t.step === 'Assigned' || t.step === 'In Progress';

  if (t.referenceNo === null || (isAssignmentStep && t.terminalNo === null)) {
    return 'THIEU_TRUONG_BAT_BUOC';
  }

  if (isAssignmentStep) {
    if (last !== undefined) {
      return current.problemKey !== last.problemKey ||
        current.towerKey !== last.towerKey ||
        last.closedSeen
        ? 'CAP_NHAT_GUI_LAI'
        : 'BO_TRUNG';
    }
    return isReviewFault ? 'LOAI_LOI_CAN_DUYET' : 'TAO_MOI';
  }

  if (t.step === 'Arrived') {
    return last !== undefined ? 'TMS_ARRIVED' : 'TMS_KHONG_KHOP';
  }

  if (t.step === 'Pending Arrival') {
    return last !== undefined ? 'TMS_PENDING_ARRIVAL' : 'TMS_KHONG_KHOP';
  }

  if (t.step === 'Close') {
    return last !== undefined ? 'DONG_TMS' : 'TMS_KHONG_KHOP';
  }

  return 'BUOC_TMS_LA';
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
