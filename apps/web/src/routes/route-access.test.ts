import type { MeDto } from '@vpm/shared';
import { IconBuildingBank, IconDeviceDesktop, IconUpload, IconUsers } from '@tabler/icons-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildManagementNavItems } from '../layout/nav-items';
import { landingFor } from '../session/landing';
import { collectManagementRoutes, type ManagementRoute } from './management';
import { canEnter, hasRouteAccess, isKnownRoute, isValidRouteId } from './route-access';

const DummyPage = () => null;

const SAMPLE_MANAGEMENT_ROUTES: readonly ManagementRoute[] = [
  {
    path: '/nguoi-dung',
    component: DummyPage,
    titleKey: 'nav:users',
    access: { anyOfPermissions: ['user.manage', 'role.manage'] },
    nav: { order: 40, labelKey: 'nav:users', icon: IconUsers },
  },
  {
    path: '/khach-hang',
    component: DummyPage,
    titleKey: 'nav:customers',
    access: { permission: 'customer.view' },
    nav: { order: 10, labelKey: 'nav:customers', icon: IconBuildingBank },
  },
  {
    path: '/khach-hang/:id',
    component: DummyPage,
    titleKey: 'nav:customerDetail',
    access: { permission: 'customer.view' },
  },
  {
    // Intentionally registered BEFORE /thiet-bi/nhap to verify static route precedence
    path: '/thiet-bi/:id',
    component: DummyPage,
    titleKey: 'nav:equipmentDetail',
    access: { permission: 'equipment.view' },
  },
  {
    path: '/thiet-bi/nhap',
    component: DummyPage,
    titleKey: 'nav:equipmentImport',
    access: { permission: 'equipment.manage' },
    nav: { order: 30, labelKey: 'nav:equipmentImport', icon: IconUpload },
  },
  {
    path: '/thiet-bi',
    component: DummyPage,
    titleKey: 'nav:equipment',
    access: { permission: 'equipment.view' },
    nav: { order: 20, labelKey: 'nav:equipment', icon: IconDeviceDesktop },
  },
];

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 1,
    username: 'test.user',
    full_name: 'Test User',
    email: 'test@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: [],
    permissions: [],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf',
    ...overrides,
  };
}

describe('landingFor', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('maps all 5 ROLE_CODES and empty roles according to W12 in demo mode', () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    expect(landingFor(['ADMIN'])).toBe('/');
    expect(landingFor(['COORD'])).toBe('/');
    expect(landingFor(['ENG'])).toBe('/viec-cua-toi');
    expect(landingFor(['TEAM_LEAD'])).toBe('/viec-cua-toi');
    expect(landingFor(['CUSTOMER_SIGNER'])).toBe('/ky-xac-nhan');
    expect(landingFor([])).toBe('/tai-khoan');
  });

  it('picks first landing in priority order for multi-role accounts in demo mode', () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    expect(landingFor(['ENG', 'COORD'])).toBe('/');
    expect(landingFor(['CUSTOMER_SIGNER', 'TEAM_LEAD'])).toBe('/viec-cua-toi');
  });

  it('always returns /tai-khoan in real mode for all roles', () => {
    vi.stubEnv('VITE_MOCK_API', '0');
    expect(landingFor(['ADMIN'])).toBe('/tai-khoan');
    expect(landingFor(['COORD'])).toBe('/tai-khoan');
    expect(landingFor(['ENG'])).toBe('/tai-khoan');
    expect(landingFor(['TEAM_LEAD'])).toBe('/tai-khoan');
    expect(landingFor(['CUSTOMER_SIGNER'])).toBe('/tai-khoan');
    expect(landingFor([])).toBe('/tai-khoan');
  });
});

describe('canEnter (demo mode 1.3 regression)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('blocks COORD from /nguoi-dung', () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    const coord = makeMe({
      roles: ['COORD'],
      permissions: [
        'customer.view',
        'contact.manage',
        'equipment.view',
        'team.view',
        'team.manage',
        'audit.view',
      ],
    });
    expect(canEnter('/nguoi-dung', coord)).toBe(false);
    expect(canEnter('/khach-hang', coord)).toBe(true);
    expect(canEnter('/cho-duyet/12', coord)).toBe(true);
  });

  it('allows a custom role with user.manage permission into /nguoi-dung', () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    const custom = makeMe({
      roles: ['CUSTOM_HR'],
      permissions: ['user.manage'],
    });
    expect(canEnter('/nguoi-dung', custom)).toBe(true);
    expect(canEnter('/', custom)).toBe(false);
    expect(canEnter('/tai-khoan', custom)).toBe(true);
  });

  it('validates positive integer :id params and rejects unknown routes', () => {
    vi.stubEnv('VITE_MOCK_API', '1');
    const admin = makeMe({ roles: ['ADMIN'], permissions: ['user.manage'] });
    expect(canEnter('/ticket/5', admin)).toBe(true);
    expect(canEnter('/ticket/0', admin)).toBe(false);
    expect(canEnter('/ticket/abc', admin)).toBe(false);
    expect(canEnter('/khong-ton-tai', admin)).toBe(false);
    expect(canEnter('/dang-nhap', admin)).toBe(false);
  });
});

describe('real mode route-access, 32-bit :id validation, anyOfPermissions, and nav ordering (Task 5)', () => {
  it.each(['0', '01', 'abc', '-1', '1.5', '2147483648', '99999999999999999999'])(
    'rejects invalid :id segment %j on both /khach-hang/:id and /thiet-bi/:id',
    (badId) => {
      const me = makeMe({
        roles: ['ADMIN'],
        permissions: ['customer.view', 'equipment.view', 'equipment.manage'],
      });
      expect(isValidRouteId(badId)).toBe(false);
      expect(isKnownRoute(`/khach-hang/${badId}`, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
      expect(canEnter(`/khach-hang/${badId}`, me, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
      expect(isKnownRoute(`/thiet-bi/${badId}`, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
      expect(canEnter(`/thiet-bi/${badId}`, me, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
    },
  );

  it.each(['1', '2147483647'])(
    'accepts valid 32-bit positive integer :id boundary %j and enforces permissions',
    (validId) => {
      const viewer = makeMe({
        roles: ['CUSTOM_VIEWER'],
        permissions: ['customer.view', 'equipment.view'],
      });
      const noPerms = makeMe({ roles: ['ENG'], permissions: [] });

      expect(isValidRouteId(validId)).toBe(true);
      expect(isKnownRoute(`/khach-hang/${validId}`, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
      expect(canEnter(`/khach-hang/${validId}`, viewer, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
      expect(canEnter(`/khach-hang/${validId}`, noPerms, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);

      expect(isKnownRoute(`/thiet-bi/${validId}`, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
      expect(canEnter(`/thiet-bi/${validId}`, viewer, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
      expect(canEnter(`/thiet-bi/${validId}`, noPerms, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
    },
  );

  it('always matches static /thiet-bi/nhap before dynamic /thiet-bi/:id', () => {
    const viewOnly = makeMe({ roles: ['COORD'], permissions: ['equipment.view'] });
    const manager = makeMe({ roles: ['ADMIN'], permissions: ['equipment.manage'] });

    expect(isKnownRoute('/thiet-bi/nhap', SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
    expect(canEnter('/thiet-bi/nhap', viewOnly, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
    expect(canEnter('/thiet-bi/nhap', manager, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
  });

  it('supports anyOfPermissions for AD-01 and customer.view for CU-01 including custom roles', () => {
    const userOnly = makeMe({ roles: ['CUSTOM_U'], permissions: ['user.manage'] });
    const roleOnly = makeMe({ roles: ['CUSTOM_R'], permissions: ['role.manage'] });
    const coord = makeMe({ roles: ['COORD'], permissions: ['customer.view'] });
    const empty = makeMe({ roles: ['CUSTOM_NONE'], permissions: [] });

    expect(canEnter('/nguoi-dung', userOnly, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
    expect(canEnter('/nguoi-dung', roleOnly, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
    expect(canEnter('/nguoi-dung', coord, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
    expect(canEnter('/nguoi-dung', empty, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);

    expect(canEnter('/khach-hang', coord, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
    expect(canEnter('/khach-hang', userOnly, SAMPLE_MANAGEMENT_ROUTES)).toBe(false);
    expect(hasRouteAccess(roleOnly, { anyOfPermissions: ['user.manage', 'role.manage'] })).toBe(
      true,
    );
  });

  it('rejects demo-only routes in real mode', () => {
    const admin = makeMe({
      roles: ['ADMIN'],
      permissions: ['user.manage', 'customer.view', 'equipment.view'],
    });
    for (const demoPath of [
      '/ticket',
      '/ticket/1',
      '/ticket/moi',
      '/hop-thu',
      '/viec-cua-toi',
      '/viec-cua-toi/1',
      '/cho-duyet',
      '/ky-xac-nhan',
      '/bao-cao',
    ]) {
      expect(isKnownRoute(demoPath, SAMPLE_MANAGEMENT_ROUTES), demoPath).toBe(false);
      expect(canEnter(demoPath, admin, SAMPLE_MANAGEMENT_ROUTES), demoPath).toBe(false);
    }
    expect(isKnownRoute('/tai-khoan', SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
    expect(canEnter('/tai-khoan', admin, SAMPLE_MANAGEMENT_ROUTES)).toBe(true);
  });

  it('collects management routes deterministically and sorts nav items by order ascending regardless of file order', () => {
    const usersRoute = SAMPLE_MANAGEMENT_ROUTES[0]!;
    const customersRoute = SAMPLE_MANAGEMENT_ROUTES[1]!;
    const customerDetailRoute = SAMPLE_MANAGEMENT_ROUTES[2]!;

    const forward = collectManagementRoutes({
      './management/a-customers.tsx': [customersRoute, customerDetailRoute],
      './management/b-users.tsx': [usersRoute],
    });
    const reversed = collectManagementRoutes({
      './management/z-users.tsx': [usersRoute],
      './management/a-customers.tsx': [customersRoute, customerDetailRoute],
    });

    const navForward = buildManagementNavItems(forward);
    const navReversed = buildManagementNavItems(reversed);

    expect(navForward.map((i) => ({ path: i.path, order: i.order }))).toEqual([
      { path: '/khach-hang', order: 10 },
      { path: '/nguoi-dung', order: 40 },
      { path: '/tai-khoan', order: 120 },
    ]);
    expect(navReversed.map((i) => ({ path: i.path, order: i.order }))).toEqual([
      { path: '/khach-hang', order: 10 },
      { path: '/nguoi-dung', order: 40 },
      { path: '/tai-khoan', order: 120 },
    ]);
  });
});
