import { describe, expect, it } from 'vitest';
import { TICKET_STATUSES, type TicketStatus } from '@vpm/shared';
import {
  CLOSED_STATUSES,
  OPEN_STATUSES,
  OVERDUE_STATUSES,
  allowedTransitions,
  bankSignActions,
  canRedispatch,
  canTransition,
  statusGroup,
  type BankScopedTicket,
  type RuleActor,
  type RuleSign,
  type RuleTicket,
} from '../src/index.js';

const admin: RuleActor = {
  user_id: 1,
  roles: ['ADMIN'],
  station_ids: 'ALL',
  led_team_engineer_ids: [],
  customer_id: null,
  branch_ids: [],
};

const coord: RuleActor = {
  user_id: 2,
  roles: ['COORD'],
  station_ids: [1],
  led_team_engineer_ids: [],
  customer_id: null,
  branch_ids: [],
};

const coordOtherStation: RuleActor = {
  ...coord,
  user_id: 20,
  station_ids: [2],
};

const eng: RuleActor = {
  user_id: 3,
  roles: ['ENG'],
  station_ids: [1],
  led_team_engineer_ids: [],
  customer_id: null,
  branch_ids: [],
};

const otherEng: RuleActor = {
  ...eng,
  user_id: 4,
};

const teamLead: RuleActor = {
  user_id: 5,
  roles: ['TEAM_LEAD'],
  station_ids: [1],
  led_team_engineer_ids: [3],
  customer_id: null,
  branch_ids: [],
};

const bankSigner: RuleActor = {
  user_id: 6,
  roles: ['CUSTOMER_SIGNER'],
  station_ids: [],
  led_team_engineer_ids: [],
  customer_id: 1,
  branch_ids: 'ALL',
};

const qaCustomRole: RuleActor = {
  user_id: 7,
  roles: ['QA'],
  station_ids: [1],
  led_team_engineer_ids: [],
  customer_id: null,
  branch_ids: [],
};

const fieldSigns = (submission_no = 0): RuleSign[] => [
  { stage: 'SOLVED', signer_type: 'ENG', submission_no, invalidated_at: null },
  { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no, invalidated_at: null },
];

const approvalSign = (submission_no = 1): RuleSign => ({
  stage: 'APPROVAL',
  signer_type: 'CUSTOMER',
  submission_no,
  invalidated_at: null,
});

function makeTicket(overrides: Partial<RuleTicket> = {}): RuleTicket {
  return {
    status: 'NEW',
    signature_stage: 'BOTH',
    engineer_id: null,
    station_id: 1,
    customer_id: 1,
    branch_id: 10,
    submission_no: 0,
    signs: [],
    tms_closed_at: null,
    missing_fields: [],
    ...overrides,
  };
}

describe('status groups (spec 5.5.1)', () => {
  it('defines OPEN_STATUSES, OVERDUE_STATUSES, CLOSED_STATUSES preserving TICKET_STATUSES order', () => {
    expect(TICKET_STATUSES).toEqual([
      'NEW',
      'ASSIGN',
      'RECEIVING',
      'STARTOFF',
      'ARRIVED',
      'SOLVING',
      'SOLVED',
      'APPROVAL',
      'REJECTED',
      'SUCCESS',
      'DISCARD',
    ]);
    expect(OPEN_STATUSES).toEqual([
      'NEW',
      'ASSIGN',
      'RECEIVING',
      'STARTOFF',
      'ARRIVED',
      'SOLVING',
      'SOLVED',
      'REJECTED',
    ]);
    expect(OVERDUE_STATUSES).toEqual([
      'ASSIGN',
      'RECEIVING',
      'STARTOFF',
      'ARRIVED',
      'SOLVING',
      'SOLVED',
      'REJECTED',
    ]);
    expect(CLOSED_STATUSES).toEqual(['SUCCESS', 'DISCARD']);
  });

  it.each<[TicketStatus, 'OPEN' | 'APPROVAL' | 'CLOSED']>([
    ['NEW', 'OPEN'],
    ['ASSIGN', 'OPEN'],
    ['RECEIVING', 'OPEN'],
    ['STARTOFF', 'OPEN'],
    ['ARRIVED', 'OPEN'],
    ['SOLVING', 'OPEN'],
    ['SOLVED', 'OPEN'],
    ['APPROVAL', 'APPROVAL'],
    ['REJECTED', 'OPEN'],
    ['SUCCESS', 'CLOSED'],
    ['DISCARD', 'CLOSED'],
  ])('statusGroup(%s) === %s', (status, group) => {
    expect(statusGroup(status)).toBe(group);
  });
});

describe('canTransition – NEW -> ASSIGN and REJECTED -> ASSIGN', () => {
  const validAssignee = { user_id: 3, in_ticket_station: true, is_engineer: true };

  it('allows COORD and ADMIN in station to assign NEW ticket to valid engineer', () => {
    const t = makeTicket({ status: 'NEW' });
    expect(canTransition(t, coord, 'ASSIGN', { assignee: validAssignee })).toEqual({ ok: true });
    expect(canTransition(t, admin, 'ASSIGN', { assignee: validAssignee })).toEqual({ ok: true });
  });

  it('blocks COORD from another station with OUT_OF_SCOPE', () => {
    const t = makeTicket({ status: 'NEW' });
    expect(canTransition(t, coordOtherStation, 'ASSIGN', { assignee: validAssignee })).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });
  });

  it('blocks assignee outside station, non-engineer, or missing assignee with ASSIGNEE_NOT_ALLOWED', () => {
    const t = makeTicket({ status: 'NEW' });
    expect(
      canTransition(t, coord, 'ASSIGN', {
        assignee: { user_id: 3, in_ticket_station: false, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });

    expect(
      canTransition(t, coord, 'ASSIGN', {
        assignee: { user_id: 2, in_ticket_station: true, is_engineer: false },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });

    expect(canTransition(t, coord, 'ASSIGN')).toEqual({
      ok: false,
      reason: 'ASSIGNEE_NOT_ALLOWED',
    });
  });

  it('enforces TEAM_LEAD team scope for NEW -> ASSIGN', () => {
    const t = makeTicket({ status: 'NEW' });

    expect(
      canTransition(t, teamLead, 'ASSIGN', {
        assignee: { user_id: 3, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: true });

    expect(
      canTransition(t, teamLead, 'ASSIGN', {
        assignee: { user_id: teamLead.user_id, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: true });

    expect(
      canTransition(t, teamLead, 'ASSIGN', {
        assignee: { user_id: 4, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });
  });

  it('handles REJECTED -> ASSIGN for COORD and TEAM_LEAD scope', () => {
    const tInGroup = makeTicket({ status: 'REJECTED', engineer_id: 3 });
    const tOtherGroup = makeTicket({ status: 'REJECTED', engineer_id: 4 });

    expect(canTransition(tInGroup, coord, 'ASSIGN', { assignee: validAssignee })).toEqual({
      ok: true,
    });
    expect(
      canTransition(tInGroup, teamLead, 'ASSIGN', {
        assignee: { user_id: teamLead.user_id, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: true });
    expect(
      canTransition(tOtherGroup, teamLead, 'ASSIGN', {
        assignee: { user_id: teamLead.user_id, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });

    const tRejectedUnassigned = makeTicket({ status: 'REJECTED', engineer_id: null });
    expect(
      canTransition(tRejectedUnassigned, teamLead, 'ASSIGN', {
        assignee: { user_id: teamLead.user_id, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
  });
});

describe('canTransition – KTV flow edges (spec 5.5.1)', () => {
  const ktvEdges: [TicketStatus, TicketStatus][] = [
    ['ASSIGN', 'RECEIVING'],
    ['RECEIVING', 'STARTOFF'],
    ['STARTOFF', 'ARRIVED'],
    ['ARRIVED', 'SOLVING'],
    ['SOLVING', 'SOLVED'],
    ['SOLVED', 'APPROVAL'],
    ['REJECTED', 'SOLVED'],
  ];

  it.each(ktvEdges)('%s -> %s succeeds for assigned ENG and TEAM_LEAD', (from, to) => {
    const tEng = makeTicket({
      status: from,
      engineer_id: eng.user_id,
      signs: fieldSigns(0),
    });
    expect(canTransition(tEng, eng, to)).toEqual({ ok: true });

    const tLead = makeTicket({
      status: from,
      engineer_id: teamLead.user_id,
      signs: fieldSigns(0),
    });
    expect(canTransition(tLead, teamLead, to)).toEqual({ ok: true });
  });

  it.each(ktvEdges)('%s -> %s blocks non-assigned ENG with NOT_ASSIGNEE', (from, to) => {
    const t = makeTicket({
      status: from,
      engineer_id: eng.user_id,
      signs: fieldSigns(0),
    });
    expect(canTransition(t, otherEng, to)).toEqual({
      ok: false,
      reason: 'NOT_ASSIGNEE',
    });
  });

  it.each(ktvEdges)('%s -> %s blocks single-role COORD with ROLE_NOT_ALLOWED', (from, to) => {
    const t = makeTicket({
      status: from,
      engineer_id: eng.user_id,
      signs: fieldSigns(0),
    });
    expect(canTransition(t, coord, to)).toEqual({
      ok: false,
      reason: 'ROLE_NOT_ALLOWED',
    });
  });

  it('blocks SOLVING -> SOLVED, REJECTED -> SOLVED, and SOLVED -> APPROVAL when missing_fields is non-empty', () => {
    expect(
      canTransition(
        makeTicket({
          status: 'SOLVING',
          engineer_id: eng.user_id,
          missing_fields: ['fault_cause'],
        }),
        eng,
        'SOLVED',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_FIELDS' });

    expect(
      canTransition(
        makeTicket({
          status: 'REJECTED',
          engineer_id: eng.user_id,
          missing_fields: ['service_details'],
        }),
        eng,
        'SOLVED',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_FIELDS' });

    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          signs: fieldSigns(0),
          missing_fields: ['fault_cause'],
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_FIELDS' });

    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          signs: [],
          missing_fields: ['fault_cause'],
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_FIELDS' });
  });

  it('checks signatures on SOLVED -> APPROVAL per signature_stage and resubmission rule (D7)', () => {
    // BOTH: chỉ cần chữ ký KTV; cán bộ chi nhánh ký sau trên app ngân hàng (đổi luồng 15/12/2026).
    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          signs: [{ stage: 'SOLVED', signer_type: 'ENG', submission_no: 0, invalidated_at: null }],
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: true });

    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          signs: [],
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_SIGNATURES' });

    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'AT_APPROVAL',
          signs: [],
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: true });

    expect(
      canTransition(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          submission_no: 2,
          signs: fieldSigns(1),
        }),
        eng,
        'APPROVAL',
      ),
    ).toEqual({ ok: true });
  });
});

describe('canTransition – APPROVAL -> SUCCESS and APPROVAL -> REJECTED', () => {
  it('APPROVAL -> SUCCESS obeys signature_stage and role rules', () => {
    expect(
      canTransition(
        makeTicket({
          status: 'APPROVAL',
          signature_stage: 'BEFORE_SUBMIT',
          submission_no: 1,
          signs: fieldSigns(0),
        }),
        coord,
        'SUCCESS',
      ),
    ).toEqual({ ok: true });

    expect(
      canTransition(
        makeTicket({
          status: 'APPROVAL',
          signature_stage: 'BOTH',
          submission_no: 1,
          signs: [...fieldSigns(0), approvalSign(1)],
        }),
        coord,
        'SUCCESS',
      ),
    ).toEqual({ ok: false, reason: 'ROLE_NOT_ALLOWED' });

    expect(
      canTransition(
        makeTicket({
          status: 'APPROVAL',
          signature_stage: 'BOTH',
          submission_no: 2,
          signs: [...fieldSigns(1), approvalSign(2)],
        }),
        bankSigner,
        'SUCCESS',
      ),
    ).toEqual({ ok: true });

    expect(
      canTransition(
        makeTicket({
          status: 'APPROVAL',
          signature_stage: 'BOTH',
          submission_no: 2,
          signs: [...fieldSigns(1), approvalSign(1)],
        }),
        bankSigner,
        'SUCCESS',
      ),
    ).toEqual({ ok: false, reason: 'MISSING_SIGNATURES' });

    expect(
      canTransition(
        makeTicket({
          status: 'APPROVAL',
          signature_stage: 'AT_APPROVAL',
          submission_no: 1,
          signs: [approvalSign(1)],
        }),
        bankSigner,
        'SUCCESS',
      ),
    ).toEqual({ ok: true });
  });

  it('enforces CUSTOMER_SIGNER scope (customer, branch, status, signature_stage)', () => {
    const baseApproval = makeTicket({
      status: 'APPROVAL',
      signature_stage: 'BOTH',
      submission_no: 1,
      signs: [...fieldSigns(0), approvalSign(1)],
    });

    expect(canTransition(baseApproval, { ...bankSigner, customer_id: 2 }, 'SUCCESS')).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });

    expect(canTransition(baseApproval, { ...bankSigner, branch_ids: [99] }, 'SUCCESS')).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });

    expect(canTransition({ ...baseApproval, status: 'SOLVED' }, bankSigner, 'APPROVAL')).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });

    expect(
      canTransition({ ...baseApproval, signature_stage: 'BEFORE_SUBMIT' }, bankSigner, 'REJECTED'),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });

    const signerWithUnknownRole: RuleActor = {
      ...bankSigner,
      roles: ['CUSTOMER_SIGNER', 'QA'],
    };
    expect(canTransition(baseApproval, signerWithUnknownRole, 'SUCCESS')).toEqual({ ok: true });
    expect(
      canTransition(baseApproval, { ...signerWithUnknownRole, customer_id: 2 }, 'SUCCESS'),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
    expect(
      canTransition(
        { ...baseApproval, signature_stage: 'BEFORE_SUBMIT' },
        signerWithUnknownRole,
        'REJECTED',
      ),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });

    const mixedInternalAndSigner: RuleActor = {
      user_id: 99,
      roles: ['COORD', 'CUSTOMER_SIGNER'],
      station_ids: [1],
      led_team_engineer_ids: [],
      customer_id: 1,
      branch_ids: 'ALL',
    };
    expect(canTransition(baseApproval, mixedInternalAndSigner, 'SUCCESS')).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });
    expect(canTransition(baseApproval, mixedInternalAndSigner, 'REJECTED')).toEqual({
      ok: false,
      reason: 'OUT_OF_SCOPE',
    });
    expect(
      canTransition(makeTicket({ status: 'NEW' }), mixedInternalAndSigner, 'ASSIGN', {
        assignee: { user_id: 3, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
  });

  it('allows APPROVAL -> REJECTED without note for COORD and in-scope CUSTOMER_SIGNER', () => {
    const tBoth = makeTicket({ status: 'APPROVAL', signature_stage: 'BOTH', submission_no: 1 });
    expect(canTransition(tBoth, coord, 'REJECTED')).toEqual({ ok: true });
    expect(canTransition(tBoth, bankSigner, 'REJECTED')).toEqual({ ok: true });

    const tBefore = makeTicket({
      status: 'APPROVAL',
      signature_stage: 'BEFORE_SUBMIT',
      submission_no: 1,
    });
    expect(canTransition(tBefore, coord, 'REJECTED')).toEqual({ ok: true });
  });
});

describe('canTransition – DISCARD, invalid edges, and custom roles', () => {
  const nonClosedStatuses: TicketStatus[] = [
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

  it.each(nonClosedStatuses)('%s -> DISCARD requires note for COORD and ADMIN', (from) => {
    const t = makeTicket({ status: from, engineer_id: from === 'NEW' ? null : eng.user_id });

    expect(canTransition(t, coord, 'DISCARD', { note: 'Ngân hàng hủy yêu cầu' })).toEqual({
      ok: true,
    });
    expect(canTransition(t, admin, 'DISCARD', { note: 'Trùng yêu cầu' })).toEqual({ ok: true });
    expect(canTransition(t, coord, 'DISCARD')).toEqual({
      ok: false,
      reason: 'MISSING_FIELDS',
    });
    expect(canTransition(t, coord, 'DISCARD', { note: '   ' })).toEqual({
      ok: false,
      reason: 'MISSING_FIELDS',
    });
  });

  it('blocks invalid source/target edges including closed statuses and self-transitions', () => {
    expect(canTransition(makeTicket({ status: 'SUCCESS' }), admin, 'ASSIGN')).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED_FROM_STATUS',
    });
    expect(
      canTransition(makeTicket({ status: 'DISCARD' }), admin, 'DISCARD', { note: 'x' }),
    ).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED_FROM_STATUS',
    });
    expect(canTransition(makeTicket({ status: 'NEW' }), coord, 'NEW')).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED_FROM_STATUS',
    });
  });

  it('blocks custom-only role QA in same station with ROLE_NOT_ALLOWED on valid status edges', () => {
    expect(
      canTransition(
        makeTicket({ status: 'ASSIGN', engineer_id: eng.user_id }),
        qaCustomRole,
        'RECEIVING',
      ),
    ).toEqual({ ok: false, reason: 'ROLE_NOT_ALLOWED' });

    expect(canTransition(makeTicket({ status: 'NEW' }), qaCustomRole, 'ASSIGN')).toEqual({
      ok: false,
      reason: 'ROLE_NOT_ALLOWED',
    });
  });
});

describe('allowedTransitions', () => {
  it('lists allowed targets in TICKET_STATUSES order ignoring input opts', () => {
    expect(allowedTransitions(makeTicket({ status: 'NEW' }), coord)).toEqual(['ASSIGN', 'DISCARD']);

    expect(
      allowedTransitions(
        makeTicket({ status: 'APPROVAL', signature_stage: 'BOTH', submission_no: 1 }),
        coord,
      ),
    ).toEqual(['REJECTED', 'DISCARD']);

    expect(
      allowedTransitions(
        makeTicket({
          status: 'SOLVED',
          engineer_id: eng.user_id,
          signature_stage: 'BOTH',
          signs: [],
        }),
        eng,
      ),
    ).toEqual([]);
  });
});

describe('canRedispatch (FR-M5-41 / D4 / D12 / D38 / D42)', () => {
  const allowedStatuses: readonly TicketStatus[] = [
    'ASSIGN',
    'RECEIVING',
    'STARTOFF',
    'ARRIVED',
    'SOLVING',
    'SOLVED',
    'REJECTED',
  ];
  const blockedStatuses: readonly TicketStatus[] = ['NEW', 'APPROVAL', 'SUCCESS', 'DISCARD'];

  it.each(allowedStatuses)('allows COORD and ADMIN to redispatch at %s', (status) => {
    const ticket = makeTicket({ status, engineer_id: eng.user_id });
    expect(canRedispatch(ticket, coord)).toEqual({ ok: true });
    expect(canRedispatch(ticket, admin)).toEqual({ ok: true });
  });

  it.each(blockedStatuses)('blocks redispatch at %s with NOT_ALLOWED_FROM_STATUS', (status) => {
    const ticket = makeTicket({ status, engineer_id: status === 'NEW' ? null : eng.user_id });
    expect(canRedispatch(ticket, coord)).toEqual({ ok: false, reason: 'NOT_ALLOWED_FROM_STATUS' });
  });

  it('enforces scope and role checks on redispatch', () => {
    const ticket = makeTicket({ status: 'SOLVING', engineer_id: eng.user_id, station_id: 1 });
    expect(canRedispatch(ticket, coordOtherStation)).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
    expect(canRedispatch(ticket, eng)).toEqual({ ok: false, reason: 'ROLE_NOT_ALLOWED' });
    expect(canRedispatch(ticket, qaCustomRole)).toEqual({ ok: false, reason: 'ROLE_NOT_ALLOWED' });
    expect(
      canRedispatch(makeTicket({ status: 'SOLVING', engineer_id: eng.user_id }), {
        ...coord,
        user_id: 77,
        roles: ['TEAM_LEAD'],
        led_team_engineer_ids: [eng.user_id],
      }),
    ).toEqual({ ok: true });
    expect(
      canRedispatch(makeTicket({ status: 'SOLVING', engineer_id: 999 }), {
        ...coord,
        user_id: 77,
        roles: ['TEAM_LEAD'],
        led_team_engineer_ids: [eng.user_id],
      }),
    ).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
  });

  it('validates assignee when opts are provided', () => {
    const ticket = makeTicket({ status: 'ASSIGN', engineer_id: eng.user_id, station_id: 1 });
    expect(
      canRedispatch(ticket, coord, {
        assignee: { user_id: 4, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: true });
    expect(
      canRedispatch(ticket, coord, {
        assignee: { user_id: 4, in_ticket_station: false, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });
    expect(
      canRedispatch(ticket, coord, {
        assignee: { user_id: 4, in_ticket_station: true, is_engineer: false },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });
    expect(
      canRedispatch(
        ticket,
        {
          ...coord,
          user_id: 77,
          roles: ['TEAM_LEAD'],
          led_team_engineer_ids: [eng.user_id],
        },
        { assignee: { user_id: 4, in_ticket_station: true, is_engineer: true } },
      ),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });
  });

  it('blocks redispatch to the same engineer currently assigned to the ticket (D42 / FR-M5-41)', () => {
    const solvingTicket = makeTicket({ status: 'SOLVING', engineer_id: 11, station_id: 1 });
    expect(
      canRedispatch(solvingTicket, coord, {
        assignee: { user_id: 11, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: false, reason: 'ASSIGNEE_NOT_ALLOWED' });
    expect(
      canRedispatch(solvingTicket, coord, {
        assignee: { user_id: 12, in_ticket_station: true, is_engineer: true },
      }),
    ).toEqual({ ok: true });
  });
});

describe('bankSignActions (API-scoped BankTicketView)', () => {
  const makeBankTicket = (overrides: Partial<BankScopedTicket> = {}): BankScopedTicket => ({
    status: 'APPROVAL',
    signature_stage: 'BOTH',
    submission_no: 1,
    signs: [
      { stage: 'SOLVED', signer_type: 'ENG', submission_no: 1, invalidated_at: null },
      { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 1, invalidated_at: null },
    ],
    missing_fields: [],
    ...overrides,
  });

  it('allows sign and reject for CUSTOMER_SIGNER on APPROVAL BOTH with valid field signs', () => {
    expect(bankSignActions(makeBankTicket(), ['CUSTOMER_SIGNER'])).toEqual({
      canSign: true,
      canReject: true,
    });
  });

  it('allows sign and reject for CUSTOMER_SIGNER on APPROVAL AT_APPROVAL without field signs', () => {
    expect(
      bankSignActions(makeBankTicket({ signature_stage: 'AT_APPROVAL', signs: [] }), [
        'CUSTOMER_SIGNER',
      ]),
    ).toEqual({
      canSign: true,
      canReject: true,
    });
  });

  it('allows sign when BOTH has only the ENG field signature (branch officer signs here)', () => {
    expect(
      bankSignActions(
        makeBankTicket({
          signature_stage: 'BOTH',
          signs: [{ stage: 'SOLVED', signer_type: 'ENG', submission_no: 1, invalidated_at: null }],
        }),
        ['CUSTOMER_SIGNER'],
      ),
    ).toEqual({
      canSign: true,
      canReject: true,
    });
  });

  it('blocks sign but allows reject when BOTH is missing the ENG field signature', () => {
    expect(
      bankSignActions(
        makeBankTicket({
          signature_stage: 'BOTH',
          signs: [
            { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: 1, invalidated_at: null },
          ],
        }),
        ['CUSTOMER_SIGNER'],
      ),
    ).toEqual({
      canSign: false,
      canReject: true,
    });
  });

  it('blocks both sign and reject for BEFORE_SUBMIT, non-APPROVAL status, or non-CUSTOMER_SIGNER roles', () => {
    expect(
      bankSignActions(makeBankTicket({ signature_stage: 'BEFORE_SUBMIT' }), ['CUSTOMER_SIGNER']),
    ).toEqual({ canSign: false, canReject: false });

    expect(bankSignActions(makeBankTicket({ status: 'SUCCESS' }), ['CUSTOMER_SIGNER'])).toEqual({
      canSign: false,
      canReject: false,
    });

    expect(bankSignActions(makeBankTicket(), ['COORD'])).toEqual({
      canSign: false,
      canReject: false,
    });
  });
});
