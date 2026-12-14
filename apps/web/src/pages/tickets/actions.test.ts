import type { MeDto, TicketStatus } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { getTicketCoordinatorActions } from './actions';

const coordNorth: MeDto = {
  id: 2,
  username: 'dieuphoi.mb',
  full_name: 'Điều phối viên Miền Bắc',
  email: 'dieuphoi.mb@example.com',
  phone: '09xx xxx 102',
  locale: 'vi',
  must_change_password: false,
  roles: ['COORD'],
  permissions: ['team.manage'],
  stations: { all: false, ids: [1] },
  team_id: null,
  csrf_token: 'csrf',
};

const customQa: MeDto = {
  ...coordNorth,
  id: 99,
  username: 'qa',
  roles: ['QA'],
};

function makeTicketInput(status: TicketStatus, stationId = 1, engineerId: number | null = 3) {
  return {
    status,
    station_id: stationId,
    customer_id: 1,
    branch_id: 1,
    engineer_id: status === 'NEW' ? null : engineerId,
    tms_closed_at: null,
  };
}

describe('getTicketCoordinatorActions (delegates to @vpm/ticket-rules)', () => {
  it('enables demo assign on NEW, official-only reassign + redispatch on REJECTED, and redispatch on ASSIGN..SOLVED', () => {
    expect(getTicketCoordinatorActions(makeTicketInput('NEW'), coordNorth)).toEqual({
      canAssign: true,
      canReassign: false,
      canRedispatch: false,
    });

    expect(getTicketCoordinatorActions(makeTicketInput('REJECTED'), coordNorth)).toEqual({
      canAssign: false,
      canReassign: true,
      canRedispatch: true,
    });

    for (const status of [
      'ASSIGN',
      'RECEIVING',
      'STARTOFF',
      'ARRIVED',
      'SOLVING',
      'SOLVED',
    ] as const) {
      expect(getTicketCoordinatorActions(makeTicketInput(status), coordNorth)).toEqual({
        canAssign: false,
        canReassign: false,
        canRedispatch: true,
      });
    }

    for (const status of ['APPROVAL', 'SUCCESS', 'DISCARD'] as const) {
      expect(getTicketCoordinatorActions(makeTicketInput(status), coordNorth)).toEqual({
        canAssign: false,
        canReassign: false,
        canRedispatch: false,
      });
    }
  });

  it('hides all coordinator actions when actor is out of station scope or lacks dispatch role', () => {
    expect(getTicketCoordinatorActions(makeTicketInput('NEW', 2), coordNorth)).toEqual({
      canAssign: false,
      canReassign: false,
      canRedispatch: false,
    });
    expect(getTicketCoordinatorActions(makeTicketInput('SOLVING', 2), coordNorth)).toEqual({
      canAssign: false,
      canReassign: false,
      canRedispatch: false,
    });
    expect(getTicketCoordinatorActions(makeTicketInput('NEW', 1), customQa)).toEqual({
      canAssign: false,
      canReassign: false,
      canRedispatch: false,
    });
    expect(getTicketCoordinatorActions(makeTicketInput('SOLVING', 1), customQa)).toEqual({
      canAssign: false,
      canReassign: false,
      canRedispatch: false,
    });
    expect(getTicketCoordinatorActions(makeTicketInput('NEW', 1), null)).toEqual({
      canAssign: false,
      canReassign: false,
      canRedispatch: false,
    });
  });
});
