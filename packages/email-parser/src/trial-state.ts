import type { ManualQueueReason } from '@vpm/shared';
import { isAssignmentStep } from './incident.js';
import type { Lifecycle, MatchReason, OwnReason } from './types.js';

export interface TrialStateInput {
  filterReason: 'XAC_THUC_THAT_BAI' | null;
  ownReason: OwnReason | null;
  step: string;
  lifecycle: Lifecycle | null;
  matchReason: MatchReason | null;
}

function trialQueueReason(i: TrialStateInput): ManualQueueReason | null {
  if (i.filterReason !== null) {
    return i.filterReason;
  }
  if (i.lifecycle === 'GAN_CHO') {
    return null;
  }
  if (i.ownReason !== null) {
    return i.ownReason;
  }
  return isAssignmentStep(i.step) ? i.matchReason : null;
}

/** Final state of a mail in `CHAY_THU`; the first matching rule wins (design §12.3). */
export function trialStateOf(i: TrialStateInput): {
  state: 'DA_PHAN_TICH' | 'HANG_DOI_TAY';
  reason: ManualQueueReason | null;
} {
  const reason = trialQueueReason(i);
  return { state: reason === null ? 'DA_PHAN_TICH' : 'HANG_DOI_TAY', reason };
}
