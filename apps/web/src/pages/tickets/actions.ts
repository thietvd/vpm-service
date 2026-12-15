import type { TicketDetail, TicketListItem } from '@vpm/api-client';
import type { MeDto, SignatureStage, TicketStatus } from '@vpm/shared';
import {
  allowedTransitions,
  canRedispatch,
  missingProcessFields,
  type RuleActor,
  type RuleSign,
  type RuleTicket,
} from '@vpm/ticket-rules';

export interface TicketActionSubject {
  status: TicketStatus;
  station_id: number;
  customer_id: number;
  branch_id: number | null;
  engineer_id: number | null;
  tms_closed_at: string | null;
  signature_stage?: SignatureStage;
  submission_no?: number;
  signs?: readonly RuleSign[];
  problem_description?: string | null;
  service_details?: string | null;
  fault_cause?: string | null;
  solution_status?: string | null;
}

export interface CoordinatorTicketActions {
  /** Allowed by ticket-rules AND supported in demo (B10: assign from NEW) */
  canAssign: boolean;
  /** Allowed by ticket-rules (ASSIGN edge from non-NEW, e.g. REJECTED), official-only in demo (B10) */
  canReassign: boolean;
  /** Allowed by ticket-rules (redispatch keeping status), official-only in demo (B10) */
  canRedispatch: boolean;
}

function toRuleActorFromMe(me: MeDto): RuleActor {
  return {
    user_id: me.id,
    roles: me.roles,
    station_ids: me.stations.all ? 'ALL' : me.stations.ids,
    led_team_engineer_ids: [],
    customer_id: null,
    branch_ids: [],
  };
}

function toRuleTicket(ticket: TicketActionSubject): RuleTicket {
  return {
    status: ticket.status,
    signature_stage: ticket.signature_stage ?? 'BEFORE_SUBMIT',
    engineer_id: ticket.engineer_id,
    station_id: ticket.station_id,
    customer_id: ticket.customer_id,
    branch_id: ticket.branch_id,
    submission_no: ticket.submission_no ?? 0,
    signs: ticket.signs ?? [],
    tms_closed_at: ticket.tms_closed_at,
    missing_fields: missingProcessFields({
      problem_description: ticket.problem_description ?? null,
      service_details: ticket.service_details ?? null,
      fault_cause: ticket.fault_cause ?? null,
      solution_status: ticket.solution_status ?? null,
    }),
  };
}

export function getTicketCoordinatorActions(
  ticket: TicketActionSubject | TicketListItem | TicketDetail,
  me: MeDto | null,
): CoordinatorTicketActions {
  if (!me) {
    return { canAssign: false, canReassign: false, canRedispatch: false };
  }

  const actor = toRuleActorFromMe(me);
  const ruleTicket = toRuleTicket(ticket);

  const canTransitionToAssign = allowedTransitions(ruleTicket, actor).includes('ASSIGN');
  const canDoRedispatch = canRedispatch(ruleTicket, actor).ok;

  // B10: bản mẫu chỉ mở hộp giao việc cho ticket chưa từng có KTV (NEW); giao lại và điều phối lại báo "Có ở bản chính thức".
  const isInitialAssign = ticket.engineer_id === null && ticket.status === 'NEW';

  return {
    canAssign: canTransitionToAssign && isInitialAssign,
    canReassign: canTransitionToAssign && !isInitialAssign,
    canRedispatch: canDoRedispatch,
  };
}
