import { ROLE_CODES, type RoleCode } from '@vpm/shared';
import type { RuleTicket } from './transitions.js';

export interface RuleActor {
  user_id: number;
  roles: readonly string[];
  station_ids: readonly number[] | 'ALL';
  led_team_engineer_ids: readonly number[];
  customer_id: number | null;
  branch_ids: readonly number[] | 'ALL';
}

const KNOWN_ROLE_SET: ReadonlySet<string> = new Set(ROLE_CODES);

export function knownRoles(actor: RuleActor): Set<RoleCode> {
  const result = new Set<RoleCode>();
  for (const role of actor.roles) {
    if (KNOWN_ROLE_SET.has(role)) {
      result.add(role as RoleCode);
    }
  }
  return result;
}

export function inStationScope(stationId: number, actor: RuleActor): boolean {
  return actor.station_ids === 'ALL' || actor.station_ids.includes(stationId);
}

export function isLedByOrSelf(engineerId: number, actor: RuleActor): boolean {
  return engineerId === actor.user_id || actor.led_team_engineer_ids.includes(engineerId);
}

function inCustomerSignerScope(t: RuleTicket, actor: RuleActor): boolean {
  if (t.status !== 'APPROVAL') {
    return false;
  }
  if (actor.customer_id === null || t.customer_id !== actor.customer_id) {
    return false;
  }
  if (actor.branch_ids !== 'ALL') {
    if (t.branch_id === null || !actor.branch_ids.includes(t.branch_id)) {
      return false;
    }
  }
  return t.signature_stage === 'AT_APPROVAL' || t.signature_stage === 'BOTH';
}

export function inTransitionScope(t: RuleTicket, actor: RuleActor): boolean {
  const roles = knownRoles(actor);
  const isOnlyCustomerSigner =
    roles.has('CUSTOMER_SIGNER') && actor.roles.every((r) => r === 'CUSTOMER_SIGNER');

  if (isOnlyCustomerSigner) {
    return inCustomerSignerScope(t, actor);
  }

  if (!inStationScope(t.station_id, actor)) {
    return false;
  }

  if (roles.has('TEAM_LEAD') && t.engineer_id !== null) {
    return isLedByOrSelf(t.engineer_id, actor);
  }

  return true;
}
