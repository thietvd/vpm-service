import type { MeDto, Permission, RoleCode } from '@vpm/shared';
import { extractRoleCodes } from '../session/landing';

interface RouteRule {
  pattern: RegExp;
  roles?: readonly RoleCode[];
  permission?: Permission;
  anyAuthenticated?: boolean;
}

const ROUTE_RULES: readonly RouteRule[] = [
  { pattern: /^\/$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/hop-thu$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/ticket$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/ticket\/moi$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/ticket\/[1-9]\d*$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/viec-cua-toi$/, roles: ['ENG', 'TEAM_LEAD'] },
  { pattern: /^\/viec-cua-toi\/[1-9]\d*$/, roles: ['ENG', 'TEAM_LEAD'] },
  { pattern: /^\/cho-duyet$/, roles: ['COORD'] },
  { pattern: /^\/cho-duyet\/[1-9]\d*$/, roles: ['COORD'] },
  { pattern: /^\/ky-xac-nhan$/, roles: ['CUSTOMER_SIGNER'] },
  { pattern: /^\/ky-xac-nhan\/[1-9]\d*$/, roles: ['CUSTOMER_SIGNER'] },
  { pattern: /^\/khach-hang$/, permission: 'customer.view' },
  { pattern: /^\/thiet-bi$/, permission: 'equipment.view' },
  { pattern: /^\/bao-cao$/, roles: ['ADMIN', 'COORD'] },
  { pattern: /^\/nguoi-dung$/, permission: 'user.manage' },
  { pattern: /^\/sla$/, permission: 'sla.manage' },
  { pattern: /^\/tai-khoan$/, anyAuthenticated: true },
];

export function hasRouteAccess(
  me: MeDto,
  access: { roles?: readonly RoleCode[]; permission?: Permission; anyAuthenticated?: boolean },
): boolean {
  if (access.anyAuthenticated) {
    return true;
  }
  if (access.permission) {
    return me.permissions.includes(access.permission);
  }
  if (access.roles) {
    const userRoles = extractRoleCodes(me.roles);
    return access.roles.some((r) => userRoles.includes(r));
  }
  return false;
}

export function isKnownRoute(path: string): boolean {
  let pathname = path;
  if (path.includes('?') || path.includes('#')) {
    try {
      pathname = new URL(path, 'http://localhost').pathname;
    } catch {
      return false;
    }
  }
  return ROUTE_RULES.some((r) => r.pattern.test(pathname));
}

export function canEnter(path: string, me: MeDto): boolean {
  let pathname = path;
  if (path.includes('?') || path.includes('#')) {
    try {
      pathname = new URL(path, 'http://localhost').pathname;
    } catch {
      return false;
    }
  }

  const rule = ROUTE_RULES.find((r) => r.pattern.test(pathname));
  if (!rule) {
    return false;
  }
  return hasRouteAccess(me, rule);
}
