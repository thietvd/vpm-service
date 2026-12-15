import { ROLE_CODES, type Permission, type RoleCode, type StepSource } from '@vpm/shared';
import {
  inTransitionScope,
  missingProcessFields,
  type RuleActor,
  type RuleTicket,
} from '@vpm/ticket-rules';
import type { MockAccount } from '../db/accounts';
import { getCustomerSignatureStage, type StoredTicket } from '../db/selectors';
import type { MockData } from '../db/store';

const KNOWN_ROLES: ReadonlySet<string> = new Set(ROLE_CODES);

export function rolesOf(account: MockAccount): RoleCode[] {
  return account.user.roles.filter((r): r is RoleCode => KNOWN_ROLES.has(r));
}

export function hasRole(account: MockAccount, role: RoleCode): boolean {
  return account.user.roles.includes(role);
}

export function hasAnyRole(account: MockAccount, roles: readonly RoleCode[]): boolean {
  return roles.some((r) => account.user.roles.includes(r));
}

export function hasPermission(account: MockAccount, permission: Permission): boolean {
  return account.permissions.includes(permission);
}

export function isCustomerSigner(account: MockAccount): boolean {
  return hasRole(account, 'CUSTOMER_SIGNER');
}

export function isInternalAccount(account: MockAccount): boolean {
  return !isCustomerSigner(account) && account.user.customer_id === null;
}

export function inStationScope(account: MockAccount, stationId: number): boolean {
  if (!isInternalAccount(account)) {
    return false;
  }
  return account.user.all_stations || account.user.station_ids.includes(stationId);
}

export function toRuleActor(account: MockAccount): RuleActor {
  const isSigner = isCustomerSigner(account);
  return {
    user_id: account.user.id,
    roles: [...account.user.roles],
    station_ids: isSigner ? [] : account.user.all_stations ? 'ALL' : [...account.user.station_ids],
    led_team_engineer_ids: [],
    customer_id: isSigner ? account.user.customer_id : null,
    branch_ids: isSigner ? (account.branch_ids.length === 0 ? 'ALL' : [...account.branch_ids]) : [],
  };
}

export function toRuleTicket(db: MockData, ticket: StoredTicket): RuleTicket {
  return {
    status: ticket.status,
    signature_stage: getCustomerSignatureStage(db, ticket.customer_id),
    engineer_id: ticket.engineer_id,
    station_id: ticket.station_id,
    customer_id: ticket.customer_id,
    branch_id: ticket.branch_id,
    submission_no: ticket.submission_no,
    signs: ticket.signs,
    tms_closed_at: ticket.tms_closed_at,
    missing_fields: missingProcessFields(ticket),
  };
}

export function canReadTicket(db: MockData, ticket: StoredTicket, account: MockAccount): boolean {
  if (isCustomerSigner(account)) {
    return inTransitionScope(toRuleTicket(db, ticket), toRuleActor(account));
  }
  if (!inStationScope(account, ticket.station_id)) {
    return false;
  }
  if (hasRole(account, 'ADMIN') || hasRole(account, 'COORD')) {
    return true;
  }
  if (hasRole(account, 'TEAM_LEAD')) {
    return inTransitionScope(toRuleTicket(db, ticket), toRuleActor(account));
  }
  if (hasRole(account, 'ENG')) {
    return ticket.engineer_id === account.user.id;
  }
  return true;
}

export function stepSourceFor(account: MockAccount): StepSource {
  if (hasAnyRole(account, ['ENG', 'TEAM_LEAD']) && !hasAnyRole(account, ['ADMIN', 'COORD'])) {
    return 'APP';
  }
  return 'WEB';
}
