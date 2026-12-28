export const AUDIT_ENTITY_OPTIONS = [
  'auth',
  'branch',
  'catalog',
  'contact',
  'customer',
  'customer_config',
  'email_message',
  'email_retention',
  'email_review',
  'email_template',
  'equipment',
  'equipment_contact',
  'equipment_export',
  'equipment_module',
  'role',
  'sla_commitment',
  'sla_config',
  'sla_level',
  'station',
  'system_setting',
  'team',
  'user',
  'user_preference',
  'work_calendar',
] as const;

export type AuditEntityCode = (typeof AUDIT_ENTITY_OPTIONS)[number];

export function getAllowedAuditEntities(canViewAuth: boolean): readonly AuditEntityCode[] {
  return canViewAuth
    ? AUDIT_ENTITY_OPTIONS
    : AUDIT_ENTITY_OPTIONS.filter((entity) => entity !== 'auth');
}
