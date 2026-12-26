export const PERMISSIONS = [
  'user.manage',
  'role.manage',
  'station.manage',
  'team.view',
  'team.manage',
  'catalog.manage',
  'settings.manage',
  'audit.view',
  'audit.view_auth',
  'customer.view',
  'customer.manage',
  'contact.manage',
  'equipment.view',
  'equipment.manage',
  'equipment.view_sensitive',
  'sla.manage',
  'email.handle',
  'email_template.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = ['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER'] as const;

export type RoleCode = (typeof ROLE_CODES)[number];
