import type { TmsStep } from '@vpm/shared';
import type { Lifecycle } from './types.js';

export interface IncidentMail {
  key: string;
  receivedAt: number;
  headerDate: number | null;
  step: TmsStep;
  problemKey: string;
  towerKey: string;
  isReviewFault: boolean;
  /** Assignment that lacks a required field (D58). */
  missingFields: boolean;
  /** Assignment whose device match failed, so it waits in the manual queue. */
  blocked: boolean;
}

export interface IncidentStep {
  key: string;
  lifecycle: Lifecycle;
  /** First assignment of the incident; null while none has arrived. */
  headKey: string | null;
  /** Assignment sent after the earliest Close received before it. */
  afterClose: boolean;
}

type AssignmentStep = Extract<TmsStep, 'Assigned' | 'In Progress'>;

export function isAssignmentStep(step: string): step is AssignmentStep {
  return step === 'Assigned' || step === 'In Progress';
}

const LIFECYCLE_BY_TMS_STEP: Record<Exclude<TmsStep, AssignmentStep>, Lifecycle> = {
  Arrived: 'TMS_ARRIVED',
  'Pending Arrival': 'TMS_PENDING_ARRIVAL',
  Close: 'DONG_TMS',
};

function headLifecycle(mail: IncidentMail): Lifecycle {
  if (mail.missingFields) {
    return 'THIEU_TRUONG_BAT_BUOC';
  }
  return mail.isReviewFault ? 'LOAI_LOI_CAN_DUYET' : 'TAO_MOI';
}

/**
 * Replays every mail of one (customer, INC) in the order the mailbox received them. The result
 * depends only on the mails, never on the order they were processed.
 */
export function replayIncident(mails: readonly IncidentMail[]): IncidentStep[] {
  const ordered = [...mails].sort(
    (a, b) => a.receivedAt - b.receivedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  const steps: Omit<IncidentStep, 'headKey'>[] = [];
  let head: IncidentMail | null = null;
  let last: IncidentMail | null = null;
  let waiting = false;
  let earliestCloseAt = Number.POSITIVE_INFINITY;

  for (const mail of ordered) {
    const sentAt = mail.headerDate ?? mail.receivedAt;
    let lifecycle: Lifecycle;
    let afterClose = false;

    if (isAssignmentStep(mail.step)) {
      afterClose = sentAt > earliestCloseAt;
      if (head === null || last === null) {
        lifecycle = headLifecycle(mail);
        waiting = lifecycle !== 'TAO_MOI' || mail.blocked;
        head = mail;
        last = mail;
      } else if (waiting) {
        lifecycle = 'GAN_CHO';
        last = mail;
      } else if (mail.missingFields) {
        // Waits in the manual queue on its own, so later resends still compare with `last`.
        lifecycle = 'THIEU_TRUONG_BAT_BUOC';
      } else {
        const changed = mail.problemKey !== last.problemKey || mail.towerKey !== last.towerKey;
        lifecycle = changed || afterClose ? 'CAP_NHAT_GUI_LAI' : 'BO_TRUNG';
        last = mail;
      }
    } else {
      if (mail.step === 'Close') {
        earliestCloseAt = Math.min(earliestCloseAt, sentAt);
      }
      if (head === null) {
        lifecycle = 'TMS_KHONG_KHOP';
      } else {
        lifecycle = waiting ? 'GAN_CHO' : LIFECYCLE_BY_TMS_STEP[mail.step];
      }
    }
    steps.push({ key: mail.key, lifecycle, afterClose });
  }

  // Late match (D57): TMS mails that came before the first assignment belong to it as well.
  const headKey = head?.key ?? null;
  return steps.map(({ key, lifecycle, afterClose }) => ({ key, lifecycle, headKey, afterClose }));
}
