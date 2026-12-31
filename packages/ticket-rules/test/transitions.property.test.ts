import type { RoleCode, SignatureStage, TicketStatus } from '@vpm/shared';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  allowedTransitions,
  canTransition,
  type RuleActor,
  type RuleSign,
  type RuleTicket,
  type TransitionAssignee,
  type TransitionOptions,
} from '../src/index.js';

const SEED = 20270101;
const NUM_RUNS = 500;

const ALL_STATUSES: readonly TicketStatus[] = [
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
];

const ALL_ROLE_CODES: readonly RoleCode[] = [
  'ADMIN',
  'COORD',
  'TEAM_LEAD',
  'ENG',
  'CUSTOMER_SIGNER',
];

const INTERNAL_ROLE_CODES: readonly RoleCode[] = ['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG'];

const VALID_REASONS = new Set<string>([
  'OUT_OF_SCOPE',
  'NOT_ALLOWED_FROM_STATUS',
  'ROLE_NOT_ALLOWED',
  'NOT_ASSIGNEE',
  'ASSIGNEE_NOT_ALLOWED',
  'MISSING_FIELDS',
  'MISSING_SIGNATURES',
]);

const ID = fc.integer({ min: 1, max: 2 });

const RANDOM_SIGN: fc.Arbitrary<RuleSign> = fc.record({
  stage: fc.constantFrom<'SOLVED' | 'APPROVAL'>('SOLVED', 'APPROVAL'),
  signer_type: fc.constantFrom<'ENG' | 'CUSTOMER'>('ENG', 'CUSTOMER'),
  submission_no: ID,
  invalidated_at: fc.option(fc.constant('2027-01-10T00:00:00Z')),
});

function fullValidSigns(submissionNo: number): RuleSign[] {
  return [
    { stage: 'SOLVED', signer_type: 'ENG', submission_no: submissionNo, invalidated_at: null },
    { stage: 'SOLVED', signer_type: 'CUSTOMER', submission_no: submissionNo, invalidated_at: null },
    {
      stage: 'APPROVAL',
      signer_type: 'CUSTOMER',
      submission_no: submissionNo,
      invalidated_at: null,
    },
  ];
}

const TICKET_BASE: fc.Arbitrary<Omit<RuleTicket, 'status'>> = ID.chain((submission_no) =>
  fc.record({
    signature_stage: fc.constantFrom<SignatureStage>('BEFORE_SUBMIT', 'AT_APPROVAL', 'BOTH'),
    engineer_id: fc.option(ID),
    station_id: ID,
    customer_id: ID,
    branch_id: fc.option(ID),
    submission_no: fc.constant(submission_no),
    signs: fc.oneof(
      fc.array(RANDOM_SIGN, { minLength: 0, maxLength: 5 }),
      fc.constant(fullValidSigns(submission_no)),
    ),
    tms_closed_at: fc.option(fc.constant('2027-01-10T00:00:00Z')),
    missing_fields: fc.oneof(
      { weight: 2, arbitrary: fc.constant<readonly string[]>([]) },
      { weight: 1, arbitrary: fc.constant<readonly string[]>(['fault_cause']) },
    ),
  }),
);

const SCOPE_IDS: fc.Arbitrary<readonly number[] | 'ALL'> = fc.constantFrom<
  readonly number[] | 'ALL'
>('ALL', [1], [1, 2]);

const ACTOR_ROLES: fc.Arbitrary<readonly string[]> = fc.oneof(
  fc.constantFrom<RoleCode>(...ALL_ROLE_CODES).map((r) => [r]),
  fc.subarray([...ALL_ROLE_CODES], { minLength: 2, maxLength: ALL_ROLE_CODES.length }),
);

const ACTOR: fc.Arbitrary<RuleActor> = fc.record({
  user_id: ID,
  roles: ACTOR_ROLES,
  station_ids: SCOPE_IDS,
  led_team_engineer_ids: fc.subarray([1, 2]),
  customer_id: fc.option(ID),
  branch_ids: SCOPE_IDS,
});

const UNKNOWN_ROLE_ACTOR: fc.Arbitrary<RuleActor> = fc.record({
  user_id: ID,
  roles: fc.constantFrom<readonly string[]>([], ['LA'], ['LA', 'admin']),
  station_ids: SCOPE_IDS,
  led_team_engineer_ids: fc.subarray([1, 2]),
  customer_id: fc.option(ID),
  branch_ids: SCOPE_IDS,
});

const INTERNAL_ACTOR: fc.Arbitrary<RuleActor> = fc.record({
  user_id: ID,
  roles: fc.subarray([...INTERNAL_ROLE_CODES], {
    minLength: 1,
    maxLength: INTERNAL_ROLE_CODES.length,
  }),
  station_ids: fc.constantFrom<readonly number[]>([], [1], [2]),
  led_team_engineer_ids: fc.subarray([1, 2]),
  customer_id: fc.option(ID),
  branch_ids: SCOPE_IDS,
});

const ASSIGNEE: fc.Arbitrary<TransitionAssignee> = fc.record({
  user_id: ID,
  in_ticket_station: fc.boolean(),
  is_engineer: fc.boolean(),
});

const OPTS: fc.Arbitrary<TransitionOptions | undefined> = fc.option(
  fc.record(
    {
      assignee: ASSIGNEE,
      note: fc.constantFrom('', ' ', 'x'),
    },
    { requiredKeys: [] },
  ),
  { nil: undefined },
);

const GEN_T07_21_24 = fc.tuple(TICKET_BASE, ACTOR, OPTS);
const GEN_T07_22 = fc.tuple(TICKET_BASE, UNKNOWN_ROLE_ACTOR, OPTS);
const GEN_T07_23 = fc.tuple(TICKET_BASE, INTERNAL_ACTOR, OPTS);

describe('canTransition and allowedTransitions properties (spec 5.5.1)', () => {
  it('T07-21 always returns { ok: true } or { ok: false, reason } from the 7 known codes', async () => {
    await fc.assert(
      fc.property(GEN_T07_21_24, ([baseTicket, actor, opts]) => {
        for (const from of ALL_STATUSES) {
          const ticket: RuleTicket = { ...baseTicket, status: from };
          for (const to of ALL_STATUSES) {
            const res = canTransition(ticket, actor, to, opts);
            if (res.ok) {
              if (Object.keys(res).length !== 1) {
                expect(res).toEqual({ ok: true });
              }
            } else {
              const keys = Object.keys(res);
              if (keys.length !== 2 || !('reason' in res)) {
                expect(keys.sort()).toEqual(['ok', 'reason']);
              }
              if (!VALID_REASONS.has(res.reason)) {
                expect(VALID_REASONS.has(res.reason)).toBe(true);
              }
            }
          }
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-22 blocks actors with no roles or only unknown roles on every transition', async () => {
    await fc.assert(
      fc.property(GEN_T07_22, ([baseTicket, actor, opts]) => {
        for (const from of ALL_STATUSES) {
          const ticket: RuleTicket = { ...baseTicket, status: from };
          const allowed = allowedTransitions(ticket, actor);
          if (allowed.length !== 0) {
            expect(allowed).toEqual([]);
          }
          for (const to of ALL_STATUSES) {
            const res = canTransition(ticket, actor, to, opts);
            if (res.ok) {
              expect(res.ok).toBe(false);
            }
          }
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-23 enforces station scope for internal-only actors', async () => {
    await fc.assert(
      fc.property(GEN_T07_23, ([baseTicket, actor, opts]) => {
        const inStation =
          actor.station_ids === 'ALL' || actor.station_ids.includes(baseTicket.station_id);
        const hasTeamLead = actor.roles.includes('TEAM_LEAD');

        for (const from of ALL_STATUSES) {
          const ticket: RuleTicket = { ...baseTicket, status: from };
          if (!inStation) {
            const allowed = allowedTransitions(ticket, actor);
            if (allowed.length !== 0) {
              expect(allowed).toEqual([]);
            }
            for (const to of ALL_STATUSES) {
              const res = canTransition(ticket, actor, to, opts);
              if (res.ok || res.reason !== 'OUT_OF_SCOPE') {
                expect(res).toEqual({ ok: false, reason: 'OUT_OF_SCOPE' });
              }
            }
          } else if (!hasTeamLead) {
            for (const to of ALL_STATUSES) {
              const res = canTransition(ticket, actor, to, opts);
              if (!res.ok && res.reason === 'OUT_OF_SCOPE') {
                expect(res.reason).not.toBe('OUT_OF_SCOPE');
              }
            }
          }
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-24 matches allowedTransitions in both directions with canTransition', async () => {
    await fc.assert(
      fc.property(GEN_T07_21_24, ([baseTicket, actor, opts]) => {
        for (const from of ALL_STATUSES) {
          const ticket: RuleTicket = { ...baseTicket, status: from };
          const allowed = allowedTransitions(ticket, actor);
          const allowedSet = new Set(allowed);
          if (allowedSet.size !== allowed.length) {
            expect(allowedSet.size).toBe(allowed.length);
          }

          for (const to of ALL_STATUSES) {
            if (canTransition(ticket, actor, to, opts).ok && !allowedSet.has(to)) {
              expect(allowedSet.has(to)).toBe(true);
            }
            const bestOpts: TransitionOptions | undefined =
              to === 'ASSIGN'
                ? {
                    assignee: {
                      user_id: actor.user_id,
                      in_ticket_station: true,
                      is_engineer: true,
                    },
                  }
                : to === 'DISCARD'
                  ? { note: 'x' }
                  : undefined;
            const expectedAllowed = canTransition(ticket, actor, to, bestOpts).ok;
            if (allowedSet.has(to) !== expectedAllowed) {
              expect(allowedSet.has(to)).toBe(expectedAllowed);
            }
          }
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('generators cover all required boundary categories at least 5 times', async () => {
    const s21 = await fc.sample(GEN_T07_21_24, { seed: SEED, numRuns: NUM_RUNS });
    const reasonRuns = new Map<string, number>([...VALID_REASONS].map((r) => [r, 0]));
    let singleCoordAdminOk = 0;
    let singleEngOk = 0;
    let singleTeamLeadOk = 0;
    let singleCustomerSignerOk = 0;
    let solvedToApprovalOk = 0;
    let toSuccessOk = 0;
    let multiRole = 0;

    for (const [baseTicket, actor, opts] of s21) {
      if (actor.roles.length >= 2) {
        multiRole++;
      }
      const seenReasons = new Set<string>();
      let anyOk = false;
      let hitSolvedToApproval = false;
      let hitToSuccess = false;

      for (const from of ALL_STATUSES) {
        const ticket: RuleTicket = { ...baseTicket, status: from };
        for (const to of ALL_STATUSES) {
          const res = canTransition(ticket, actor, to, opts);
          if (res.ok) {
            anyOk = true;
            if (from === 'SOLVED' && to === 'APPROVAL') hitSolvedToApproval = true;
            if (to === 'SUCCESS') hitToSuccess = true;
          } else {
            seenReasons.add(res.reason);
          }
        }
      }

      for (const reason of seenReasons) {
        reasonRuns.set(reason, (reasonRuns.get(reason) ?? 0) + 1);
      }
      if (anyOk && actor.roles.length === 1) {
        const role = actor.roles[0];
        if (role === 'ADMIN' || role === 'COORD') singleCoordAdminOk++;
        if (role === 'ENG') singleEngOk++;
        if (role === 'TEAM_LEAD') singleTeamLeadOk++;
        if (role === 'CUSTOMER_SIGNER') singleCustomerSignerOk++;
      }
      if (hitSolvedToApproval) solvedToApprovalOk++;
      if (hitToSuccess) toSuccessOk++;
    }

    for (const reason of VALID_REASONS) {
      expect(reasonRuns.get(reason) ?? 0).toBeGreaterThanOrEqual(5);
    }
    expect(singleCoordAdminOk).toBeGreaterThanOrEqual(5);
    expect(singleEngOk).toBeGreaterThanOrEqual(5);
    expect(singleTeamLeadOk).toBeGreaterThanOrEqual(5);
    expect(singleCustomerSignerOk).toBeGreaterThanOrEqual(5);
    expect(solvedToApprovalOk).toBeGreaterThanOrEqual(5);
    expect(toSuccessOk).toBeGreaterThanOrEqual(5);
    expect(multiRole).toBeGreaterThanOrEqual(5);

    const s22 = await fc.sample(GEN_T07_22, { seed: SEED, numRuns: NUM_RUNS });
    let emptyRoles = 0;
    let unknownRoles = 0;
    for (const [, actor] of s22) {
      if (actor.roles.length === 0) emptyRoles++;
      else unknownRoles++;
    }
    expect(emptyRoles).toBeGreaterThanOrEqual(5);
    expect(unknownRoles).toBeGreaterThanOrEqual(5);

    const s23 = await fc.sample(GEN_T07_23, { seed: SEED, numRuns: NUM_RUNS });
    let outOfStation = 0;
    let inStationNoTeamLead = 0;
    for (const [baseTicket, actor] of s23) {
      const inStation =
        actor.station_ids === 'ALL' || actor.station_ids.includes(baseTicket.station_id);
      if (!inStation) outOfStation++;
      else if (!actor.roles.includes('TEAM_LEAD')) inStationNoTeamLead++;
    }
    expect(outOfStation).toBeGreaterThanOrEqual(5);
    expect(inStationNoTeamLead).toBeGreaterThanOrEqual(5);
  });
});
