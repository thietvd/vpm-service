import {
  TICKET_STATUSES,
  type RoleCode,
  type SignatureStage,
  type TicketStatus,
} from '@vpm/shared';
import { inTransitionScope, isLedByOrSelf, knownRoles, type RuleActor } from './actor.js';
import { missingSignatures, type RuleSign } from './signatures.js';
import { OVERDUE_STATUSES } from './statuses.js';

export interface RuleTicket {
  status: TicketStatus;
  signature_stage: SignatureStage;
  engineer_id: number | null;
  station_id: number;
  customer_id: number;
  branch_id: number | null;
  submission_no: number;
  signs: readonly RuleSign[];
  tms_closed_at: string | null;
  missing_fields: readonly string[];
}

export type TransitionBlockReason =
  | 'OUT_OF_SCOPE'
  | 'NOT_ALLOWED_FROM_STATUS'
  | 'ROLE_NOT_ALLOWED'
  | 'NOT_ASSIGNEE'
  | 'ASSIGNEE_NOT_ALLOWED'
  | 'MISSING_FIELDS'
  | 'MISSING_SIGNATURES';

export interface TransitionAssignee {
  user_id: number;
  in_ticket_station: boolean;
  is_engineer: boolean;
}

export interface TransitionOptions {
  assignee?: TransitionAssignee;
  note?: string;
}

export type TransitionResult = { ok: true } | { ok: false; reason: TransitionBlockReason };

interface TransitionGuardContext {
  ticket: RuleTicket;
  actor: RuleActor;
  actorRoles: ReadonlySet<RoleCode>;
  to: TicketStatus;
  opts: TransitionOptions | undefined;
  checkInputOpts: boolean;
}

interface TransitionRow {
  from: readonly TicketStatus[];
  to: TicketStatus;
  roles: (t: RuleTicket) => readonly RoleCode[];
  guard?: (ctx: TransitionGuardContext) => TransitionBlockReason | null;
}

const DISCARDABLE_STATUSES: readonly TicketStatus[] = [
  'NEW',
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'APPROVAL',
  'REJECTED',
];

const assignGuard = ({
  actor,
  actorRoles,
  opts,
  checkInputOpts,
}: TransitionGuardContext): TransitionBlockReason | null => {
  if (!checkInputOpts) {
    return null;
  }
  const assignee = opts?.assignee;
  if (!assignee || !assignee.is_engineer || !assignee.in_ticket_station) {
    return 'ASSIGNEE_NOT_ALLOWED';
  }
  if (actorRoles.has('TEAM_LEAD') && !isLedByOrSelf(assignee.user_id, actor)) {
    return 'ASSIGNEE_NOT_ALLOWED';
  }
  return null;
};

const assigneeOnlyGuard = ({
  ticket,
  actor,
}: TransitionGuardContext): TransitionBlockReason | null => {
  if (ticket.engineer_id === null || ticket.engineer_id !== actor.user_id) {
    return 'NOT_ASSIGNEE';
  }
  return null;
};

const completeGuard = (ctx: TransitionGuardContext): TransitionBlockReason | null => {
  const assigneeErr = assigneeOnlyGuard(ctx);
  if (assigneeErr) {
    return assigneeErr;
  }
  if (ctx.ticket.missing_fields.length > 0) {
    return 'MISSING_FIELDS';
  }
  return null;
};

const submitGuard = (ctx: TransitionGuardContext): TransitionBlockReason | null => {
  const completeErr = completeGuard(ctx);
  if (completeErr) {
    return completeErr;
  }
  if (missingSignatures(ctx.ticket, ctx.to).length > 0) {
    return 'MISSING_SIGNATURES';
  }
  return null;
};

const approveGuard = (ctx: TransitionGuardContext): TransitionBlockReason | null => {
  if (missingSignatures(ctx.ticket, ctx.to).length > 0) {
    return 'MISSING_SIGNATURES';
  }
  return null;
};

const discardGuard = ({
  opts,
  checkInputOpts,
}: TransitionGuardContext): TransitionBlockReason | null => {
  if (!checkInputOpts) {
    return null;
  }
  if (!opts?.note || opts.note.trim() === '') {
    return 'MISSING_FIELDS';
  }
  return null;
};

// Bảng chuyển trạng thái đối chiếu trực tiếp đặc tả mục 5.5.1
const TRANSITION_TABLE: readonly TransitionRow[] = [
  {
    from: ['NEW'],
    to: 'ASSIGN',
    roles: () => ['ADMIN', 'COORD', 'TEAM_LEAD'],
    guard: assignGuard,
  },
  {
    from: ['ASSIGN'],
    to: 'RECEIVING',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: assigneeOnlyGuard,
  },
  {
    from: ['RECEIVING'],
    to: 'STARTOFF',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: assigneeOnlyGuard,
  },
  {
    from: ['STARTOFF'],
    to: 'ARRIVED',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: assigneeOnlyGuard,
  },
  {
    from: ['ARRIVED'],
    to: 'SOLVING',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: assigneeOnlyGuard,
  },
  {
    // Đặc tả 5.5.1 [Giả định]
    from: ['SOLVING'],
    to: 'SOLVED',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: completeGuard,
  },
  {
    from: ['SOLVED'],
    to: 'APPROVAL',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: submitGuard,
  },
  {
    from: ['APPROVAL'],
    to: 'SUCCESS',
    roles: (t) => (t.signature_stage === 'BEFORE_SUBMIT' ? ['COORD'] : ['CUSTOMER_SIGNER']),
    guard: approveGuard,
  },
  {
    from: ['APPROVAL'],
    to: 'REJECTED',
    roles: (t) =>
      t.signature_stage === 'BEFORE_SUBMIT' ? ['COORD'] : ['COORD', 'CUSTOMER_SIGNER'],
  },
  {
    from: ['REJECTED'],
    to: 'SOLVED',
    roles: () => ['ENG', 'TEAM_LEAD'],
    guard: completeGuard,
  },
  {
    from: ['REJECTED'],
    to: 'ASSIGN',
    roles: () => ['ADMIN', 'COORD', 'TEAM_LEAD'],
    guard: assignGuard,
  },
  {
    from: DISCARDABLE_STATUSES,
    to: 'DISCARD',
    roles: () => ['ADMIN', 'COORD'],
    guard: discardGuard,
  },
];

function evaluateTransition(
  ticket: RuleTicket,
  actor: RuleActor,
  to: TicketStatus,
  opts: TransitionOptions | undefined,
  checkInputOpts: boolean,
): TransitionResult {
  if (!inTransitionScope(ticket, actor)) {
    return { ok: false, reason: 'OUT_OF_SCOPE' };
  }

  const row = TRANSITION_TABLE.find((r) => r.to === to && r.from.includes(ticket.status));
  if (!row) {
    return { ok: false, reason: 'NOT_ALLOWED_FROM_STATUS' };
  }

  const actorRoles = knownRoles(actor);
  const allowedRoles = row.roles(ticket);
  if (!allowedRoles.some((role) => actorRoles.has(role))) {
    return { ok: false, reason: 'ROLE_NOT_ALLOWED' };
  }

  if (row.guard) {
    const guardReason = row.guard({
      ticket,
      actor,
      actorRoles,
      to,
      opts,
      checkInputOpts,
    });
    if (guardReason) {
      return { ok: false, reason: guardReason };
    }
  }

  return { ok: true };
}

export function canTransition(
  t: RuleTicket,
  actor: RuleActor,
  to: TicketStatus,
  opts?: TransitionOptions,
): TransitionResult {
  return evaluateTransition(t, actor, to, opts, true);
}

export function allowedTransitions(t: RuleTicket, actor: RuleActor): TicketStatus[] {
  const result: TicketStatus[] = [];
  for (const status of TICKET_STATUSES) {
    if (evaluateTransition(t, actor, status, undefined, false).ok) {
      result.push(status);
    }
  }
  return result;
}

const REDISPATCH_STATUS_SET: ReadonlySet<TicketStatus> = new Set(OVERDUE_STATUSES);
const REDISPATCH_ROLES: readonly RoleCode[] = ['ADMIN', 'COORD', 'TEAM_LEAD'];

export function canRedispatch(
  t: RuleTicket,
  actor: RuleActor,
  opts?: { assignee?: TransitionAssignee },
): TransitionResult {
  if (!inTransitionScope(t, actor)) {
    return { ok: false, reason: 'OUT_OF_SCOPE' };
  }
  if (!REDISPATCH_STATUS_SET.has(t.status)) {
    return { ok: false, reason: 'NOT_ALLOWED_FROM_STATUS' };
  }
  const actorRoles = knownRoles(actor);
  if (!REDISPATCH_ROLES.some((role) => actorRoles.has(role))) {
    return { ok: false, reason: 'ROLE_NOT_ALLOWED' };
  }
  if (opts !== undefined) {
    const assignee = opts.assignee;
    if (!assignee || !assignee.is_engineer || !assignee.in_ticket_station) {
      return { ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' };
    }
    if (t.engineer_id !== null && assignee.user_id === t.engineer_id) {
      return { ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' };
    }
    if (actorRoles.has('TEAM_LEAD') && !isLedByOrSelf(assignee.user_id, actor)) {
      return { ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' };
    }
  }
  return { ok: true };
}

export interface BankScopedTicket {
  status: TicketStatus;
  signature_stage: SignatureStage;
  submission_no: number;
  signs: readonly RuleSign[];
  missing_fields: readonly string[];
}

export interface BankSignActionsResult {
  canSign: boolean;
  canReject: boolean;
}

/**
 * Evaluates bank-signer actions on a BankTicketView already scoped by the server API.
 * Uses the same transition table and signature rules as canTransition without requiring
 * synthetic customer_id/branch_id fields in UI components.
 */
export function bankSignActions(
  t: BankScopedTicket,
  roles: readonly string[],
): BankSignActionsResult {
  const actor: RuleActor = {
    user_id: 0,
    roles,
    station_ids: [],
    led_team_engineer_ids: [],
    customer_id: 1,
    branch_ids: 'ALL',
  };
  const baseTicket: RuleTicket = {
    status: t.status,
    signature_stage: t.signature_stage,
    engineer_id: null,
    station_id: 0,
    customer_id: 1,
    branch_id: null,
    submission_no: t.submission_no,
    signs: t.signs,
    tms_closed_at: null,
    missing_fields: t.missing_fields,
  };

  const canReject = canTransition(baseTicket, actor, 'REJECTED').ok;
  const draftWithApprovalSign: RuleTicket = {
    ...baseTicket,
    signs: [
      ...baseTicket.signs,
      {
        stage: 'APPROVAL',
        signer_type: 'CUSTOMER',
        submission_no: t.submission_no,
        invalidated_at: null,
      },
    ],
  };
  const canSign = canTransition(draftWithApprovalSign, actor, 'SUCCESS').ok;

  return { canSign, canReject };
}
