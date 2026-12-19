import type { MeDto, Permission, RoleCode } from '@vpm/shared';
import { extractRoleCodes } from '../session/landing';
import { managementRoutes, type ManagementRoute } from './management';

export const PG_INT_MAX = 2_147_483_647;
const POSITIVE_INT_SEGMENT_RE = /^[1-9]\d*$/;

export interface RouteAccess {
  roles?: readonly RoleCode[];
  permission?: Permission;
  anyOfPermissions?: readonly Permission[];
  anyAuthenticated?: boolean;
}

export interface RouteRule {
  path: string;
  access: RouteAccess;
}

export function isValidRouteId(segment: string): boolean {
  if (!POSITIVE_INT_SEGMENT_RE.test(segment)) {
    return false;
  }
  const num = Number(segment);
  return Number.isSafeInteger(num) && num >= 1 && num <= PG_INT_MAX;
}

function getDemoRouteRules(): readonly RouteRule[] {
  if (import.meta.env.VITE_MOCK_API !== '1') {
    return [];
  }
  return [
    { path: '/', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/hop-thu', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/ticket', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/ticket/moi', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/ticket/:id', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/viec-cua-toi', access: { roles: ['ENG', 'TEAM_LEAD'] } },
    { path: '/viec-cua-toi/:id', access: { roles: ['ENG', 'TEAM_LEAD'] } },
    { path: '/cho-duyet', access: { roles: ['COORD'] } },
    { path: '/cho-duyet/:id', access: { roles: ['COORD'] } },
    { path: '/ky-xac-nhan', access: { roles: ['CUSTOMER_SIGNER'] } },
    { path: '/ky-xac-nhan/:id', access: { roles: ['CUSTOMER_SIGNER'] } },
    { path: '/khach-hang', access: { permission: 'customer.view' } },
    { path: '/thiet-bi', access: { permission: 'equipment.view' } },
    { path: '/bao-cao', access: { roles: ['ADMIN', 'COORD'] } },
    { path: '/nguoi-dung', access: { permission: 'user.manage' } },
    { path: '/sla', access: { permission: 'sla.manage' } },
    { path: '/tai-khoan', access: { anyAuthenticated: true } },
  ];
}

export function buildRealRouteRules(routes: readonly ManagementRoute[]): readonly RouteRule[] {
  return [
    ...routes.map((route) => ({
      path: route.path,
      access: route.access,
    })),
    { path: '/tai-khoan', access: { anyAuthenticated: true } },
  ];
}

function activeRouteRules(routes?: readonly ManagementRoute[]): readonly RouteRule[] {
  if (routes !== undefined) {
    return buildRealRouteRules(routes);
  }
  if (import.meta.env.VITE_MOCK_API === '1') {
    return getDemoRouteRules();
  }
  return buildRealRouteRules(managementRoutes);
}

function extractPathname(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//')) {
    return null;
  }
  if (path.includes('?') || path.includes('#')) {
    try {
      const parsed = new URL(path, 'http://localhost');
      return parsed.pathname;
    } catch {
      return null;
    }
  }
  return path;
}

function isStaticPattern(patternPath: string): boolean {
  return !patternPath.split('/').includes(':id');
}

function matchPattern(patternPath: string, pathname: string): boolean {
  const patternSegments = patternPath.split('/');
  const pathSegments = pathname.split('/');
  if (patternSegments.length !== pathSegments.length) {
    return false;
  }
  for (let i = 0; i < patternSegments.length; i += 1) {
    const expected = patternSegments[i]!;
    const actual = pathSegments[i]!;
    if (expected === ':id') {
      if (!isValidRouteId(actual)) {
        return false;
      }
    } else if (expected !== actual) {
      return false;
    }
  }
  return true;
}

function matchRouteRule(path: string, rules: readonly RouteRule[]): RouteRule | undefined {
  const pathname = extractPathname(path);
  if (pathname === null) {
    return undefined;
  }

  for (const rule of rules) {
    if (isStaticPattern(rule.path) && matchPattern(rule.path, pathname)) {
      return rule;
    }
  }
  for (const rule of rules) {
    if (!isStaticPattern(rule.path) && matchPattern(rule.path, pathname)) {
      return rule;
    }
  }
  return undefined;
}

export function hasRouteAccess(me: MeDto, access: RouteAccess): boolean {
  if (access.anyAuthenticated) {
    return true;
  }
  if (access.permission) {
    return me.permissions.includes(access.permission);
  }
  if (access.anyOfPermissions) {
    return access.anyOfPermissions.some((p) => me.permissions.includes(p));
  }
  if (access.roles) {
    const userRoles = extractRoleCodes(me.roles);
    return access.roles.some((r) => userRoles.includes(r));
  }
  return false;
}

export function isKnownRoute(path: string, routes?: readonly ManagementRoute[]): boolean {
  return matchRouteRule(path, activeRouteRules(routes)) !== undefined;
}

export function canEnter(path: string, me: MeDto, routes?: readonly ManagementRoute[]): boolean {
  const rule = matchRouteRule(path, activeRouteRules(routes));
  if (!rule) {
    return false;
  }
  return hasRouteAccess(me, rule.access);
}
