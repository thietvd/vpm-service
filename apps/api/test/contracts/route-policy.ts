import { PERMISSIONS, type Permission, type RoleCode } from '@vpm/shared';

type DefaultRole = Exclude<RoleCode, 'CUSTOMER_SIGNER'>;

interface PermissionPolicy {
  kind: 'PERMISSION';
  anyOf: readonly Permission[];
  roles: readonly DefaultRole[];
  webOnly?: true;
}

/**
 * `PUBLIC`: no session. `LOGIN`: any signed-in user, with the reason. Otherwise one of `anyOf` is
 * needed, and `roles` are the default roles that have it. `webOnly`: a session of the app gets
 * `WEB_SESSION_REQUIRED` (specification 3.3: the writes of users, roles, stations and settings).
 */
export type RoutePolicy = { kind: 'PUBLIC' } | { kind: 'LOGIN'; reason: string } | PermissionPolicy;

const open: RoutePolicy = { kind: 'PUBLIC' };
const login = (reason: string): RoutePolicy => ({ kind: 'LOGIN', reason });
const need = (
  anyOf: Permission | readonly Permission[],
  ...roles: readonly DefaultRole[]
): PermissionPolicy => ({
  kind: 'PERMISSION',
  anyOf: typeof anyOf === 'string' ? [anyOf] : anyOf,
  roles,
});

/** Specification 3.3, as granted up to now: tickets come with their phase. */
export const DEFAULT_PERMISSIONS: Readonly<Record<RoleCode, readonly Permission[]>> = {
  ADMIN: PERMISSIONS,
  COORD: [
    'customer.view',
    'contact.manage',
    'equipment.view',
    'team.view',
    'team.manage',
    'audit.view',
    'email.handle',
  ],
  TEAM_LEAD: ['team.view'],
  ENG: [],
  CUSTOMER_SIGNER: [],
};

/**
 * Written by hand from the specification (3.3, 9.2) and, where it names no permission, from the
 * approved plans (`gd1/1-2-nen-tang-api.md`, `gd2/2-2-man-hinh-email`, `gd2/2-3-van-hanh-thu`).
 * Never copy it from the controllers: when the two differ, the specification decides, and an open
 * question goes to the owner.
 */
export const ROUTE_POLICY: Readonly<Record<string, RoutePolicy>> = {
  'GET /health': open,
  'POST /auth/login': open,
  'POST /auth/logout': login('own session'),
  'POST /auth/password': login('own password'),
  'GET /me': login('own profile'),
  'PUT /me': login('own profile'),
  'GET /me/preferences': login('own preferences'),
  'PUT /me/preferences': login('own preferences'),
  'GET /catalog/:group': login('labels of the codes, for every signed-in user'),
  'GET /stations': login('the service itself refuses users of a customer'),

  'GET /users': need('user.manage', 'ADMIN'),
  'GET /users/:id': need('user.manage', 'ADMIN'),
  'POST /users': { ...need('user.manage', 'ADMIN'), webOnly: true },
  'PUT /users/:id': { ...need('user.manage', 'ADMIN'), webOnly: true },
  'POST /users/:id/reset-password': { ...need('user.manage', 'ADMIN'), webOnly: true },
  'GET /roles': need('role.manage', 'ADMIN'),
  'POST /roles': { ...need('role.manage', 'ADMIN'), webOnly: true },
  'PUT /roles/:id': { ...need('role.manage', 'ADMIN'), webOnly: true },
  'POST /stations': { ...need('station.manage', 'ADMIN'), webOnly: true },
  'PUT /stations/:id': { ...need('station.manage', 'ADMIN'), webOnly: true },
  'GET /teams': need(['team.view', 'team.manage'], 'ADMIN', 'COORD', 'TEAM_LEAD'),
  'GET /teams/candidates': need('team.manage', 'ADMIN', 'COORD'),
  'POST /teams': need('team.manage', 'ADMIN', 'COORD'),
  'PUT /teams/:id': need('team.manage', 'ADMIN', 'COORD'),
  'PUT /catalog/:group': need('catalog.manage', 'ADMIN'),
  'GET /settings': need('settings.manage', 'ADMIN'),
  'PUT /settings': { ...need('settings.manage', 'ADMIN'), webOnly: true },
  'GET /audit': need('audit.view', 'ADMIN', 'COORD'),

  'GET /customers': need('customer.view', 'ADMIN', 'COORD'),
  'GET /customers/:id': need('customer.view', 'ADMIN', 'COORD'),
  'POST /customers': need('customer.manage', 'ADMIN'),
  'PUT /customers/:id': need('customer.manage', 'ADMIN'),
  'GET /customers/:id/branches': need('customer.view', 'ADMIN', 'COORD'),
  'POST /customers/:id/branches': need('customer.manage', 'ADMIN'),
  'PUT /customers/:id/branches/:branchId': need('customer.manage', 'ADMIN'),
  'GET /customers/:id/contacts': need('customer.view', 'ADMIN', 'COORD'),
  'POST /customers/:id/contacts': need('contact.manage', 'ADMIN', 'COORD'),
  'PUT /customers/:id/contacts/:contactId': need('contact.manage', 'ADMIN', 'COORD'),
  'GET /customers/:id/config': need('customer.manage', 'ADMIN'),
  'PUT /customers/:id/config': need('customer.manage', 'ADMIN'),

  'GET /equipment': need('equipment.view', 'ADMIN', 'COORD'),
  'GET /equipment/lookup': need('equipment.view', 'ADMIN', 'COORD'),
  'GET /equipment/export': need('equipment.view', 'ADMIN', 'COORD'),
  'GET /equipment/import/template': need('equipment.manage', 'ADMIN'),
  'POST /equipment/import': need('equipment.manage', 'ADMIN'),
  'POST /equipment/import-modules': need('equipment.manage', 'ADMIN'),
  'POST /equipment/import-contacts': need('equipment.manage', 'ADMIN'),
  'POST /equipment': need('equipment.manage', 'ADMIN'),
  'GET /equipment/:id': need('equipment.view', 'ADMIN', 'COORD'),
  'PUT /equipment/:id': need('equipment.manage', 'ADMIN'),
  'GET /equipment/:id/bios-password': need('equipment.view_sensitive', 'ADMIN'),
  'GET /equipment/:id/modules': need('equipment.view', 'ADMIN', 'COORD'),
  'GET /equipment/:id/contacts': need('equipment.view', 'ADMIN', 'COORD'),
  'PUT /equipment/:id/contacts': need('contact.manage', 'ADMIN', 'COORD'),
  'GET /equipment/:id/log': need('equipment.view', 'ADMIN', 'COORD'),
  'GET /equipment/:id/tickets': need('equipment.view', 'ADMIN', 'COORD'),

  'GET /sla/levels': need('sla.manage', 'ADMIN'),
  'POST /sla/levels': need('sla.manage', 'ADMIN'),
  'PUT /sla/levels/:id': need('sla.manage', 'ADMIN'),
  'GET /sla/calendars': need('sla.manage', 'ADMIN'),
  'GET /sla/calendars/:id': need('sla.manage', 'ADMIN'),
  'POST /sla/calendars': need('sla.manage', 'ADMIN'),
  'PUT /sla/calendars/:id': need('sla.manage', 'ADMIN'),
  'GET /sla/holidays': need('sla.manage', 'ADMIN'),
  'PUT /sla/holidays': need('sla.manage', 'ADMIN'),
  'GET /customers/:id/sla-config': need('sla.manage', 'ADMIN'),
  'PUT /customers/:id/sla-config': need('sla.manage', 'ADMIN'),

  'GET /emails': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/queue': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/queue/alert': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/:id': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/:id/source': need('email.handle', 'ADMIN', 'COORD'),
  'PUT /emails/:id/manual': need('email.handle', 'ADMIN', 'COORD'),
  'POST /emails/:id/ignore': need('email.handle', 'ADMIN', 'COORD'),
  'POST /emails/:id/reprocess': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/reviews': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/reviews/summary': need('email.handle', 'ADMIN', 'COORD'),
  'PUT /emails/:id/review': need('email.handle', 'ADMIN', 'COORD'),
  'GET /emails/health': need('email_template.manage', 'ADMIN'),
  'GET /emails/templates': need('email_template.manage', 'ADMIN'),
  'GET /emails/templates/:id': need('email_template.manage', 'ADMIN'),
  'PUT /emails/templates/:id': need('email_template.manage', 'ADMIN'),
  'PUT /emails/templates/:id/mode': need('email_template.manage', 'ADMIN'),
  'POST /emails/templates/:id/reprocess': need('email_template.manage', 'ADMIN'),
};
