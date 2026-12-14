import { describe, expect, it } from 'vitest';
import { SIGNATURE_STAGES, type TicketStatus } from '@vpm/shared';
import { buttonsFor, type RuleActor, type RuleTicket, type TicketButton } from '../src/index.js';

const engActor: RuleActor = {
  user_id: 3,
  roles: ['ENG'],
  station_ids: [1],
  led_team_engineer_ids: [],
  customer_id: null,
  branch_ids: [],
};

const teamLeadActor: RuleActor = {
  user_id: 3,
  roles: ['TEAM_LEAD'],
  station_ids: [1],
  led_team_engineer_ids: [4],
  customer_id: null,
  branch_ids: [],
};

function makeTicket(status: TicketStatus, overrides: Partial<RuleTicket> = {}): RuleTicket {
  return {
    status,
    signature_stage: 'BOTH',
    engineer_id: 3,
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

describe('buttonsFor (spec 10.3)', () => {
  it.each<[TicketStatus, TicketButton[]]>([
    ['NEW', []],
    ['ASSIGN', ['RECEIVE']],
    ['RECEIVING', ['SET_OFF', 'PAUSE', 'EDIT_APPOINTMENT']],
    ['STARTOFF', ['ARRIVE', 'EDIT_APPOINTMENT']],
    ['ARRIVED', ['START', 'PAUSE', 'EDIT_APPOINTMENT']],
    ['SOLVING', ['COMPLETE', 'PAUSE', 'EDIT_APPOINTMENT', 'ADD_PART', 'TAKE_PHOTO']],
    ['SOLVED', ['SIGN', 'EDIT_TIMES', 'EDIT_APPOINTMENT', 'SUBMIT']],
    ['APPROVAL', []],
    ['REJECTED', ['EDIT', 'EDIT_APPOINTMENT', 'TAKE_PHOTO', 'RESIGN', 'RECOMPLETE']],
    ['SUCCESS', []],
    ['DISCARD', []],
  ])('returns exact ordered buttons for %s across all signature_stages', (status, expected) => {
    for (const signature_stage of SIGNATURE_STAGES) {
      const t = makeTicket(status, { signature_stage });
      expect(buttonsFor(t, engActor)).toEqual(expected);
      expect(buttonsFor(t, teamLeadActor)).toEqual(expected);
    }
  });

  it('keeps SIGN on SOLVED and RESIGN on REJECTED even when signature_stage is AT_APPROVAL', () => {
    expect(buttonsFor(makeTicket('SOLVED', { signature_stage: 'AT_APPROVAL' }), engActor)).toEqual([
      'SIGN',
      'EDIT_TIMES',
      'EDIT_APPOINTMENT',
      'SUBMIT',
    ]);
    expect(
      buttonsFor(makeTicket('REJECTED', { signature_stage: 'AT_APPROVAL' }), engActor),
    ).toEqual(['EDIT', 'EDIT_APPOINTMENT', 'TAKE_PHOTO', 'RESIGN', 'RECOMPLETE']);
  });

  it.each<[TicketStatus, TicketButton[]]>([
    ['ASSIGN', ['RECEIVE', 'CALL_BRANCH']],
    ['RECEIVING', ['SET_OFF', 'PAUSE', 'EDIT_APPOINTMENT', 'CALL_BRANCH']],
    ['STARTOFF', ['ARRIVE', 'EDIT_APPOINTMENT', 'CALL_BRANCH']],
  ])('appends CALL_BRANCH for %s when tms_closed_at is set (D13)', (status, expected) => {
    const t = makeTicket(status, { tms_closed_at: '2026-12-14T10:00:00+07:00' });
    expect(buttonsFor(t, engActor)).toEqual(expected);
  });

  it.each<TicketStatus>(['ARRIVED', 'SOLVING', 'SOLVED', 'REJECTED', 'APPROVAL'])(
    'does not append CALL_BRANCH for %s when tms_closed_at is set',
    (status) => {
      const t = makeTicket(status, { tms_closed_at: '2026-12-14T10:00:00+07:00' });
      expect(buttonsFor(t, engActor)).not.toContain('CALL_BRANCH');
    },
  );

  it('returns empty array for non-assignee, non-engineer role, or out-of-station actor', () => {
    const assigned = makeTicket('ASSIGN', { engineer_id: 3, station_id: 1 });

    expect(buttonsFor(assigned, { ...engActor, user_id: 4 })).toEqual([]);
    expect(buttonsFor(assigned, { ...engActor, roles: ['COORD'] })).toEqual([]);
    expect(buttonsFor(assigned, { ...engActor, station_ids: [2] })).toEqual([]);
  });
});
