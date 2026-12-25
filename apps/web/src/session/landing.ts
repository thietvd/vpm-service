import { ROLE_CODES, type RoleCode } from '@vpm/shared';

const VALID_ROLE_SET = new Set<string>(ROLE_CODES);

export function extractRoleCodes(roles: readonly string[]): RoleCode[] {
  return roles.filter((r): r is RoleCode => VALID_ROLE_SET.has(r));
}

export function landingFor(roles: readonly RoleCode[]): string {
  if (import.meta.env.VITE_MOCK_API === '1') {
    if (roles.includes('ADMIN') || roles.includes('COORD')) {
      return '/';
    }
    if (roles.includes('ENG') || roles.includes('TEAM_LEAD')) {
      return '/viec-cua-toi';
    }
    if (roles.includes('CUSTOMER_SIGNER')) {
      return '/ky-xac-nhan';
    }
  }
  return '/tai-khoan';
}
