import type { TicketStatus } from '@vpm/shared';

export const OPEN_STATUSES = [
  'NEW',
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'REJECTED',
] as const satisfies readonly TicketStatus[];

export const OVERDUE_STATUSES = [
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'REJECTED',
] as const satisfies readonly TicketStatus[];

export const CLOSED_STATUSES = ['SUCCESS', 'DISCARD'] as const satisfies readonly TicketStatus[];

export type StatusGroup = 'OPEN' | 'APPROVAL' | 'CLOSED';

const CLOSED_SET: ReadonlySet<TicketStatus> = new Set(CLOSED_STATUSES);

export function statusGroup(status: TicketStatus): StatusGroup {
  if (status === 'APPROVAL') {
    return 'APPROVAL';
  }
  if (CLOSED_SET.has(status)) {
    return 'CLOSED';
  }
  return 'OPEN';
}
