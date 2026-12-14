import type { TicketStatus } from '@vpm/shared';
import { inStationScope, knownRoles, type RuleActor } from './actor.js';
import type { RuleTicket } from './transitions.js';

export type TicketButton =
  | 'RECEIVE'
  | 'SET_OFF'
  | 'ARRIVE'
  | 'START'
  | 'COMPLETE'
  | 'PAUSE'
  | 'EDIT_APPOINTMENT'
  | 'ADD_PART'
  | 'TAKE_PHOTO'
  | 'SIGN'
  | 'EDIT_TIMES'
  | 'SUBMIT'
  | 'EDIT'
  | 'RESIGN'
  | 'RECOMPLETE'
  | 'CALL_BRANCH';

// Bảng nút theo trạng thái đối chiếu đặc tả mục 10.3 và quyết định D13
const BUTTONS_BY_STATUS: Record<TicketStatus, readonly TicketButton[]> = {
  NEW: [],
  ASSIGN: ['RECEIVE'],
  RECEIVING: ['SET_OFF', 'PAUSE', 'EDIT_APPOINTMENT'],
  STARTOFF: ['ARRIVE', 'EDIT_APPOINTMENT'],
  ARRIVED: ['START', 'PAUSE', 'EDIT_APPOINTMENT'],
  SOLVING: ['COMPLETE', 'PAUSE', 'EDIT_APPOINTMENT', 'ADD_PART', 'TAKE_PHOTO'],
  SOLVED: ['SIGN', 'EDIT_TIMES', 'EDIT_APPOINTMENT', 'SUBMIT'],
  APPROVAL: [],
  REJECTED: ['EDIT', 'EDIT_APPOINTMENT', 'TAKE_PHOTO', 'RESIGN', 'RECOMPLETE'],
  SUCCESS: [],
  DISCARD: [],
};

const CALL_BRANCH_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
]);

export function buttonsFor(t: RuleTicket, actor: RuleActor): TicketButton[] {
  const roles = knownRoles(actor);
  if (
    !inStationScope(t.station_id, actor) ||
    t.engineer_id !== actor.user_id ||
    (!roles.has('ENG') && !roles.has('TEAM_LEAD'))
  ) {
    return [];
  }

  const buttons = [...BUTTONS_BY_STATUS[t.status]];
  if (CALL_BRANCH_STATUSES.has(t.status) && t.tms_closed_at !== null) {
    buttons.push('CALL_BRANCH');
  }

  return buttons;
}
