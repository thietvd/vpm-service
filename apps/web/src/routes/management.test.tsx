import { PERMISSIONS, type MeDto, type Permission } from '@vpm/shared';
import type { RouteObject } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCREEN_ROUTES } from '../../e2e/real/screen-routes';
import i18n from '../i18n';
import { getNavItems } from '../layout/nav-items';
import { buildAppRoutes } from '../router';
import { accountRoutes } from './account';
import { authRoutes } from './auth';
import { managementRoutes, type ManagementRoute, type ManagementRouteAccess } from './management';
import { canEnter, isKnownRoute } from './route-access';

/** Đường đầy đủ của mọi route có `path` trong cây, kể cả route lồng nhau. */
function pathsOf(routes: readonly RouteObject[], base = ''): string[] {
  return routes.flatMap(({ path, children }) => {
    const own = path === undefined || path.startsWith('/') ? (path ?? base) : `${base}/${path}`;
    return [...(path === undefined ? [] : [own]), ...pathsOf(children ?? [], own)];
  });
}

interface ExpectedScreen {
  code: string;
  path: string;
  /** Rỗng: màn không thuộc nhóm route quản trị. Nhiều quyền: chỉ cần có một. */
  anyOf: readonly Permission[];
  source: 'auth' | 'account' | 'management';
  titleKey: string;
  inMenu: boolean;
  vi: string;
  en: string;
}

const EXPECTED_SCREENS: readonly ExpectedScreen[] = [
  {
    code: 'AUTH-01',
    path: '/dang-nhap',
    anyOf: [],
    source: 'auth',
    titleKey: 'nav:login',
    inMenu: false,
    vi: 'Đăng nhập',
    en: 'Sign in',
  },
  {
    code: 'AUTH-02',
    path: '/tai-khoan',
    anyOf: [],
    source: 'account',
    titleKey: 'nav:account',
    inMenu: true,
    vi: 'Tài khoản',
    en: 'Account',
  },
  {
    code: 'AD-01',
    path: '/nguoi-dung',
    anyOf: ['user.manage', 'role.manage'],
    source: 'management',
    titleKey: 'nav:users',
    inMenu: true,
    vi: 'Người dùng',
    en: 'Users',
  },
  {
    code: 'AD-02',
    path: '/tram',
    anyOf: ['station.manage'],
    source: 'management',
    titleKey: 'nav:stations',
    inMenu: true,
    vi: 'Trạm dịch vụ',
    en: 'Service stations',
  },
  {
    code: 'AD-03',
    path: '/danh-muc',
    anyOf: ['catalog.manage'],
    source: 'management',
    titleKey: 'nav:catalog',
    inMenu: true,
    vi: 'Danh mục',
    en: 'Catalogs',
  },
  {
    code: 'AD-04',
    path: '/cau-hinh',
    anyOf: ['settings.manage'],
    source: 'management',
    titleKey: 'nav:settings',
    inMenu: true,
    vi: 'Cấu hình hệ thống',
    en: 'System settings',
  },
  {
    code: 'AD-05',
    path: '/nhat-ky',
    anyOf: ['audit.view'],
    source: 'management',
    titleKey: 'nav:audit',
    inMenu: true,
    vi: 'Nhật ký thao tác',
    en: 'Audit log',
  },
  {
    code: 'AD-06',
    path: '/nhom-ktv',
    anyOf: ['team.manage'],
    source: 'management',
    titleKey: 'nav:teams',
    inMenu: true,
    vi: 'Nhóm KTV',
    en: 'Technician teams',
  },
  {
    code: 'CU-01',
    path: '/khach-hang',
    anyOf: ['customer.view'],
    source: 'management',
    titleKey: 'nav:customers',
    inMenu: true,
    vi: 'Khách hàng',
    en: 'Customers',
  },
  {
    code: 'CU-02',
    path: '/khach-hang/:id',
    anyOf: ['customer.view'],
    source: 'management',
    titleKey: 'nav:customerDetail',
    inMenu: false,
    vi: 'Chi tiết khách hàng',
    en: 'Customer detail',
  },
  {
    code: 'EQ-01',
    path: '/thiet-bi',
    anyOf: ['equipment.view'],
    source: 'management',
    titleKey: 'nav:equipment',
    inMenu: true,
    vi: 'Thiết bị',
    en: 'Equipment',
  },
  {
    code: 'EQ-02',
    path: '/thiet-bi/:id',
    anyOf: ['equipment.view'],
    source: 'management',
    titleKey: 'nav:equipmentDetail',
    inMenu: false,
    vi: 'Chi tiết thiết bị',
    en: 'Equipment detail',
  },
  {
    code: 'EQ-03',
    path: '/thiet-bi/nhap',
    anyOf: ['equipment.manage'],
    source: 'management',
    titleKey: 'nav:equipmentImport',
    inMenu: true,
    vi: 'Nhập thiết bị',
    en: 'Import equipment',
  },
  {
    code: 'SLA-01',
    path: '/sla',
    anyOf: ['sla.manage'],
    source: 'management',
    titleKey: 'nav:sla',
    inMenu: true,
    vi: 'Mức SLA',
    en: 'SLA levels',
  },
  {
    code: 'SLA-02',
    path: '/lich-lam-viec',
    anyOf: ['sla.manage'],
    source: 'management',
    titleKey: 'nav:calendars',
    inMenu: true,
    vi: 'Lịch làm việc',
    en: 'Work calendars',
  },
  {
    code: 'EM-01',
    path: '/hop-thu',
    anyOf: ['email.handle'],
    source: 'management',
    titleKey: 'nav:mailbox',
    inMenu: true,
    vi: 'Hộp thư',
    en: 'Mailbox',
  },
  {
    code: 'EM-01 chi tiết',
    path: '/hop-thu/:id',
    anyOf: ['email.handle'],
    source: 'management',
    titleKey: 'nav:mailboxDetail',
    inMenu: false,
    vi: 'Chi tiết thư',
    en: 'Email detail',
  },
  {
    code: 'EM-02',
    path: '/hang-doi-thu',
    anyOf: ['email.handle'],
    source: 'management',
    titleKey: 'nav:mailboxQueue',
    inMenu: true,
    vi: 'Hàng đợi thư',
    en: 'Mail queue',
  },
  {
    code: 'EM-03',
    path: '/kiem-tra-doc-thu',
    anyOf: ['email.handle'],
    source: 'management',
    titleKey: 'nav:emailReviews',
    inMenu: true,
    vi: 'Kiểm tra đọc thư',
    en: 'Email reading review',
  },
  {
    code: 'EM-04',
    path: '/mau-email',
    anyOf: ['email_template.manage'],
    source: 'management',
    titleKey: 'nav:emailTemplates',
    inMenu: true,
    vi: 'Mẫu email',
    en: 'Email templates',
  },
  {
    code: 'EM-04 chi tiết',
    path: '/mau-email/:id',
    anyOf: ['email_template.manage'],
    source: 'management',
    titleKey: 'nav:emailTemplateDetail',
    inMenu: false,
    vi: 'Chi tiết mẫu email',
    en: 'Email template detail',
  },
  {
    code: 'EM-05',
    path: '/giam-sat-thu',
    anyOf: ['email_template.manage'],
    source: 'management',
    titleKey: 'nav:emailHealth',
    inMenu: true,
    vi: 'Giám sát thư',
    en: 'Mail monitoring',
  },
];

/** Thứ tự menu của ADMIN, chép từ cột thứ tự của kế hoạch. */
const EXPECTED_MENU: readonly string[] = [
  '/hop-thu',
  '/hang-doi-thu',
  '/kiem-tra-doc-thu',
  '/khach-hang',
  '/thiet-bi',
  '/thiet-bi/nhap',
  '/nguoi-dung',
  '/tram',
  '/nhom-ktv',
  '/danh-muc',
  '/cau-hinh',
  '/sla',
  '/lich-lam-viec',
  '/mau-email',
  '/giam-sat-thu',
  '/nhat-ky',
  '/tai-khoan',
];

interface ActualRoutes {
  auth: readonly RouteObject[];
  account: readonly RouteObject[];
  management: readonly ManagementRoute[];
}

const REAL_ROUTES: ActualRoutes = {
  auth: authRoutes,
  account: accountRoutes,
  management: managementRoutes,
};

function accessOf(access: ManagementRouteAccess): string {
  return 'permission' in access ? access.permission : [...access.anyOfPermissions].sort().join('|');
}

function titleKeyOf(route: RouteObject): string | undefined {
  return (route.handle as { titleKey?: string } | undefined)?.titleKey;
}

/** Mỗi chỗ sai một dòng. Mảng rỗng nghĩa là khớp hết. */
function findMismatches(actual: ActualRoutes): string[] {
  const problems: string[] = [];
  for (const screen of EXPECTED_SCREENS) {
    if (screen.source !== 'management') {
      const found = actual[screen.source].filter((route) => route.path === screen.path);
      if (found.length !== 1) problems.push(`${screen.code}: số route ${found.length}`);
      else if (titleKeyOf(found[0]!) !== screen.titleKey)
        problems.push(`${screen.code}: sai tiêu đề`);
      continue;
    }
    const found = actual.management.filter((route) => route.path === screen.path);
    if (found.length !== 1) {
      problems.push(`${screen.code}: số route ${found.length}`);
      continue;
    }
    const route = found[0]!;
    if (accessOf(route.access) !== [...screen.anyOf].sort().join('|'))
      problems.push(`${screen.code}: sai quyền`);
    if (route.titleKey !== screen.titleKey) problems.push(`${screen.code}: sai tiêu đề`);
    if ((route.nav !== undefined) !== screen.inMenu) problems.push(`${screen.code}: sai mục menu`);
    if (route.nav && route.nav.labelKey !== screen.titleKey)
      problems.push(`${screen.code}: sai nhãn menu`);
  }
  // So theo cặp nhóm và đường dẫn: đường đã biết mà nằm sai nhóm cũng là thừa.
  const known = new Set(EXPECTED_SCREENS.map(({ source, path }) => `${source} ${path}`));
  for (const source of ['auth', 'account', 'management'] as const) {
    for (const { path } of actual[source]) {
      if (!known.has(`${source} ${path}`))
        problems.push(`Thừa route ${source} ${path ?? '(trống)'}`);
    }
  }
  const menu = getNavItems(actual.management).map((item) => item.path);
  if (menu.join(' ') !== EXPECTED_MENU.join(' ')) problems.push('Sai thứ tự menu');
  return problems;
}

/** Mã các màn có nhãn khác cột `vi`, `en`. `translate` là `i18n.getFixedT(locale)`. */
function findWrongLabels(translate: (locale: 'vi' | 'en', key: string) => string): string[] {
  return EXPECTED_SCREENS.flatMap((screen) =>
    (['vi', 'en'] as const)
      .filter((locale) => translate(locale, screen.titleKey) !== screen[locale])
      .map((locale) => `${screen.code} ${locale}`),
  );
}

function makeMe(permissions: readonly Permission[]): MeDto {
  return {
    id: 1,
    username: 'nguoi.thu',
    full_name: 'Người Thử',
    email: null,
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['E2E_KHAC'],
    permissions: [...permissions],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf',
  };
}

const concrete = (path: string): string => path.replace(':id', '1');

const withManagement = (
  change: (route: ManagementRoute) => ManagementRoute | null,
): ActualRoutes => ({
  ...REAL_ROUTES,
  management: managementRoutes.flatMap((route) => change(route) ?? []),
});

describe('15 màn GĐ1, hộp thư và mẫu email: route, quyền, menu', () => {
  beforeEach(() => vi.stubEnv('VITE_MOCK_API', '0'));
  afterEach(() => vi.unstubAllEnvs());

  it('R1: route thật khớp bảng viết tay', () => {
    expect(findMismatches(REAL_ROUTES)).toEqual([]);
  });

  it.each([
    [
      'R2: thiếu route',
      withManagement((route) => (route.path === '/nhat-ky' ? null : route)),
      ['AD-05: số route 0', 'Sai thứ tự menu'],
    ],
    [
      'R3: sai quyền',
      withManagement((route) =>
        route.path === '/cau-hinh' ? { ...route, access: { permission: 'catalog.manage' } } : route,
      ),
      ['AD-04: sai quyền'],
    ],
    [
      'R4: thiếu một quyền trong nhóm',
      withManagement((route) =>
        route.path === '/nguoi-dung' ? { ...route, access: { permission: 'user.manage' } } : route,
      ),
      ['AD-01: sai quyền'],
    ],
    [
      'R5: thừa route',
      { ...REAL_ROUTES, auth: [...authRoutes, { path: '/bao-cao' }, { path: '/nguoi-dung' }] },
      ['Thừa route auth /bao-cao', 'Thừa route auth /nguoi-dung'],
    ],
    [
      'R6: sai thứ tự menu',
      withManagement((route) =>
        route.path === '/tram' && route.nav
          ? { ...route, nav: { ...route.nav, order: 56 } }
          : route,
      ),
      ['Sai thứ tự menu'],
    ],
    [
      'R7: màn chi tiết lọt vào menu',
      withManagement((route) =>
        route.path === '/thiet-bi/:id'
          ? { ...route, nav: managementRoutes.find(({ path }) => path === '/thiet-bi')!.nav! }
          : route,
      ),
      ['EQ-02: sai mục menu', 'EQ-02: sai nhãn menu', 'Sai thứ tự menu'],
    ],
  ] as const)('%s thì bị bắt', (_name, actual, problems) => {
    expect(findMismatches(actual)).toEqual(problems);
  });

  it.each(EXPECTED_SCREENS.filter(({ source }) => source === 'management'))(
    'R8: $code chỉ mở cho người có quyền cần thiết',
    ({ path, anyOf }) => {
      for (const permission of anyOf) {
        expect(canEnter(concrete(path), makeMe([permission]), managementRoutes)).toBe(true);
      }
      const others = PERMISSIONS.filter((item) => !anyOf.includes(item));
      expect(canEnter(concrete(path), makeMe(others), managementRoutes)).toBe(false);
    },
  );

  it('R9: nhãn vi, en đúng bảng, dùng nhầm khóa thì bị bắt', () => {
    const translate = (locale: 'vi' | 'en', key: string): string => i18n.getFixedT(locale)(key);
    expect(findWrongLabels(translate)).toEqual([]);
    expect(
      findWrongLabels((locale, key) => translate(locale, key === 'nav:users' ? 'nav:teams' : key)),
    ).toEqual(['AD-01 vi', 'AD-01 en']);
  });

  it('R10: id sai và đường /moi không phải route', () => {
    for (const base of ['/khach-hang', '/thiet-bi', '/hop-thu', '/mau-email']) {
      for (const id of ['moi', '0', '-1', '01', '1.5', 'abc', '2147483648']) {
        expect(isKnownRoute(`${base}/${id}`, managementRoutes), `${base}/${id}`).toBe(false);
      }
      expect(isKnownRoute(`${base}/2147483647`, managementRoutes)).toBe(true);
    }
  });

  it('R11: route tĩnh thắng route :id, kể cả khi đứng sau', () => {
    const find = (path: string) => managementRoutes.find((route) => route.path === path)!;
    const onlyView = makeMe(['equipment.view']);
    expect(canEnter('/thiet-bi/nhap', onlyView, managementRoutes)).toBe(false);
    // Đường tĩnh là số thì cả hai mẫu cùng khớp, nên chỉ còn luật ưu tiên quyết định.
    const routes = [find('/thiet-bi/:id'), { ...find('/thiet-bi/nhap'), path: '/thiet-bi/1' }];
    expect(canEnter('/thiet-bi/1', onlyView, routes)).toBe(false);
    expect(canEnter('/thiet-bi/1', makeMe(['equipment.manage']), routes)).toBe(true);
    expect(canEnter('/thiet-bi/2', onlyView, routes)).toBe(true);
  });

  it('R12: đường dẫn bộ e2e phân quyền đi qua đúng bằng tập route cần đăng nhập', () => {
    // Cả cây router, trừ trang đăng nhập, chuyển hướng ở `/` và trang không tìm thấy.
    const notScreens = ['/dang-nhap', '/', '/*'];
    const all = pathsOf(buildAppRoutes());
    expect(all).toEqual(expect.arrayContaining(notScreens));
    const real = all.filter((path) => !notScreens.includes(path));
    const listed: readonly string[] = Object.values(SCREEN_ROUTES);
    expect({
      thiếu: real.filter((path) => !listed.includes(path)),
      thừa: listed.filter((path) => !real.includes(path)),
    }).toEqual({ thiếu: [], thừa: [] });
    expect(listed.length, 'Hai màn không được chung đường dẫn').toBe(new Set(listed).size);
  });
});
