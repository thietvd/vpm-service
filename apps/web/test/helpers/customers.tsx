import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError, type RequestOptions } from '@vpm/api-client';
import type {
  BranchDto,
  BranchType,
  CatalogItemDto,
  ContactDto,
  ContactGender,
  CustomerConfigDto,
  CustomerDto,
  Permission,
  UserPreferenceDto,
} from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { clearScopedWriteState } from '../../src/queries/scoped-write';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import { mockMediaWidth, type MockMediaController } from './media';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export const ME_ID = 5;
export const RAW_CANARY = 'CANARY_CUSTOMER_RAW';
export const ID_CANARY = 776655;
export const NOT_HANDLED = Symbol('not-handled');
const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };

export function makeCustomer(overrides: Partial<CustomerDto> = {}): CustomerDto {
  return {
    ...TIMES,
    id: 20,
    name: 'Khách Hai Mươi',
    alias: 'K20',
    register_address: 'Số 20 Đường Mẫu',
    email: 'khach.20@example.com',
    level: 'VIP',
    active: true,
    version: 1,
    ...overrides,
  };
}

export function makeBranch(overrides: Partial<BranchDto> = {}): BranchDto {
  return {
    ...TIMES,
    id: 31,
    customer_id: 20,
    name: 'Nhánh Một',
    address: 'Số 31 Đường Mẫu',
    type: 'ONSITE',
    cit_company: 'CIT Mẫu',
    latitude: 21.5,
    longitude: 105.25,
    version: 1,
    ...overrides,
  };
}

export function makeContact(overrides: Partial<ContactDto> = {}): ContactDto {
  return {
    ...TIMES,
    id: 51,
    customer_id: 20,
    name: 'Liên Hệ Một',
    gender: 'MALE',
    title: 'Chức danh mẫu',
    duty: 'Việc mẫu',
    office_phone: '0900000512',
    mobile_phone: '0900000511',
    home_phone: null,
    email: 'lien.he.51@example.com',
    version: 1,
    ...overrides,
  };
}

/** Cấu hình chưa lưu lần nào, như máy chủ trả. */
export const DEFAULT_CONFIG: CustomerConfigDto = {
  bank_notify_config: {
    to: [],
    cc: [],
    events: {
      NEW: false,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: false,
    },
  },
  d10_review_rules: [
    { match: 'prefix', pattern: 'Mẫu Đầu' },
    { match: 'contains', pattern: 'Mẫu Chứa' },
  ],
  is_default: true,
  version: null,
};

export function makeConfig(overrides: Partial<CustomerConfigDto> = {}): CustomerConfigDto {
  return {
    bank_notify_config: {
      to: ['nhan.1@example.com', 'nhan.2@example.com', 'nhan.3@example.com'],
      cc: ['gui.1@example.com'],
      events: { ...DEFAULT_CONFIG.bank_notify_config.events, NEW: true, SOLVED: true },
    },
    d10_review_rules: [
      { match: 'prefix', pattern: 'Quy tắc A' },
      { match: 'contains', pattern: 'Quy tắc B' },
      { match: 'prefix', pattern: 'Quy tắc C' },
    ],
    is_default: false,
    version: 1,
    ...overrides,
  };
}

function catalogItem(
  group: 'BRANCH_TYPE' | 'GENDER',
  code: BranchType | ContactGender,
  label: string,
  active: boolean,
): CatalogItemDto {
  return {
    ...TIMES,
    id: code.length,
    group,
    code,
    parent_code: null,
    label_vi: label,
    label_en: `${code} label`,
    sort: 1,
    active,
  };
}

/** Loại TEST đã ngừng dùng. */
export const BRANCH_TYPE_ITEMS: CatalogItemDto[] = [
  catalogItem('BRANCH_TYPE', 'ONSITE', 'Tại chỗ', true),
  catalogItem('BRANCH_TYPE', 'OFFSITE', 'Ngoài chỗ', true),
  catalogItem('BRANCH_TYPE', 'TEST', 'Chạy thử', false),
];

export const genderItems = (femaleActive = true): CatalogItemDto[] => [
  catalogItem('GENDER', 'MALE', 'Nam', true),
  catalogItem('GENDER', 'FEMALE', 'Nữ', femaleActive),
];

export interface Captured {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
}

/** `serve` trả lời như máy chủ, để ca giữ phản hồi lại rồi mới cho chạy. */
export type CustomerHandler = (request: Captured, serve: () => unknown) => unknown;

/** Giờ giả đứng yên, chỉ tăng khi GET trả về, để bản tải sau ghi luôn mới hơn mốc ghi. */
export const advanceClock = () => vi.setSystemTime(Date.now() + 1);

/** Dạng chuỗi không phụ thuộc thứ tự khóa của đối tượng, nhưng giữ thứ tự phần tử mảng. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
}

/** Như máy chủ: chỉ tăng phiên bản khi có trường đổi thật. */
function applyChange<T extends { version: number }>(current: T, patch: object): T {
  const next = { ...current, ...patch };
  return canonicalJson(next) === canonicalJson(current)
    ? current
    : { ...next, version: current.version + 1 };
}

/** Làm như máy chủ: lệch phiên bản thì 409, đúng thì lưu. */
function applyPut<T extends { version: number }>(current: T, body: Record<string, unknown>): T {
  const { base_version: baseVersion, ...rest } = body;
  if (baseVersion !== current.version) {
    throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY, {
      current_version: current.version,
    });
  }
  return applyChange(current, rest);
}

/** Như trên, nhưng lần lưu đầu luôn tạo dòng mới dù giá trị trùng mặc định. */
function applyConfigPut(
  current: CustomerConfigDto,
  body: Record<string, unknown>,
): CustomerConfigDto {
  if (current.version !== null) {
    return applyPut({ ...current, version: current.version }, body);
  }
  if (body['base_version'] !== null) {
    throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY, { current_version: null });
  }
  const { bank_notify_config: notify, d10_review_rules: rules } = body as Pick<
    CustomerConfigDto,
    'bank_notify_config' | 'd10_review_rules'
  >;
  return { bank_notify_config: notify, d10_review_rules: rules, is_default: false, version: 1 };
}

export interface MockOptions {
  customers?: CustomerDto[];
  branches?: BranchDto[];
  contacts?: ContactDto[];
  /** Cấu hình theo khách hàng. Khách hàng không khai thì là bộ mặc định chưa lưu. */
  configs?: Record<number, CustomerConfigDto>;
  handler?: CustomerHandler;
  preference?: Partial<UserPreferenceDto>;
}

export function mockCustomerApi({
  customers: initialCustomers = [makeCustomer(), makeCustomer({ id: 21, name: 'Khách Hai Mốt' })],
  branches: initialBranches = [
    makeBranch(),
    makeBranch({ id: 41, customer_id: 21, name: 'Nhánh B' }),
  ],
  contacts: initialContacts = [
    makeContact(),
    makeContact({ id: 61, customer_id: 21, name: 'Liên Hệ B' }),
  ],
  configs: initialConfigs = { 20: makeConfig(), 21: makeConfig() },
  handler,
  preference = {},
}: MockOptions = {}) {
  const customers = new Map(initialCustomers.map((item) => [item.id, item]));
  const branches = new Map(initialBranches.map((item) => [item.id, item]));
  const contacts = new Map(initialContacts.map((item) => [item.id, item]));
  const configs = new Map(
    Object.entries(initialConfigs).map(([id, config]) => [Number(id), config] as const),
  );
  let savedPreference: Partial<UserPreferenceDto> = preference;
  const requests: Captured[] = [];

  const serve = ({ method, path, query, body }: Captured): unknown => {
    const customerId = Number(/^\/customers\/(\d+)$/.exec(path)?.[1]);
    const branchOwner = Number(/^\/customers\/(\d+)\/branches$/.exec(path)?.[1]);
    const branchId = Number(/^\/customers\/\d+\/branches\/(\d+)$/.exec(path)?.[1]);
    if (path === '/me/preferences') {
      if (method === 'PUT') savedPreference = body;
      return { screen_code: 'CU-01', columns_json: null, filters_json: null, ...savedPreference };
    }
    if (method === 'GET' && path === '/catalog/BRANCH_TYPE') return BRANCH_TYPE_ITEMS;
    if (method === 'GET' && path === '/catalog/GENDER') return genderItems();
    const contactOwner = Number(/^\/customers\/(\d+)\/contacts$/.exec(path)?.[1]);
    const contactId = Number(/^\/customers\/\d+\/contacts\/(\d+)$/.exec(path)?.[1]);
    const configOwner = Number(/^\/customers\/(\d+)\/config$/.exec(path)?.[1]);
    if (method === 'GET' && contactOwner) {
      const q = query['q'];
      const found = [...contacts.values()].filter(
        (item) =>
          item.customer_id === contactOwner &&
          (typeof q !== 'string' || item.name.includes(q) || item.mobile_phone.includes(q)),
      );
      const page = Number(query['page'] ?? 1);
      return { items: found.slice((page - 1) * 50, page * 50), total: found.length };
    }
    if (method === 'POST' && contactOwner) {
      const created = makeContact({ id: 902, customer_id: contactOwner, ...body });
      contacts.set(created.id, created);
      return created;
    }
    if (method === 'PUT' && contacts.has(contactId)) {
      const next = applyPut(contacts.get(contactId)!, body);
      contacts.set(contactId, next);
      return next;
    }
    if (configOwner) {
      const current = configs.get(configOwner) ?? DEFAULT_CONFIG;
      if (method === 'GET') return current;
      const next = applyConfigPut(current, body);
      configs.set(configOwner, next);
      return next;
    }
    if (method === 'GET' && path === '/customers') {
      const found = [...customers.values()].filter(
        (item) =>
          (query['active'] === undefined || item.active === query['active']) &&
          (typeof query['q'] !== 'string' || item.name.includes(query['q'])),
      );
      const page = Number(query['page'] ?? 1);
      return { items: found.slice((page - 1) * 50, page * 50), total: found.length };
    }
    if (method === 'POST' && path === '/customers') {
      const created = makeCustomer({ id: 900, ...body });
      customers.set(created.id, created);
      return created;
    }
    if (customers.has(customerId)) {
      if (method === 'GET') return customers.get(customerId);
      const next = applyPut(customers.get(customerId)!, body);
      customers.set(customerId, next);
      return next;
    }
    if (method === 'GET' && branchOwner) {
      return [...branches.values()].filter((item) => item.customer_id === branchOwner);
    }
    if (method === 'POST' && branchOwner) {
      const created = makeBranch({ id: 901, customer_id: branchOwner, ...body });
      branches.set(created.id, created);
      return created;
    }
    if (method === 'PUT' && branches.has(branchId)) {
      const next = applyPut(branches.get(branchId)!, body);
      branches.set(branchId, next);
      return next;
    }
    throw new Error('Yêu cầu ngoài dự kiến');
  };

  vi.spyOn(http, 'request').mockImplementation(
    (method: string, path: string, opts?: RequestOptions) => {
      const request: Captured = {
        method,
        path,
        query: { ...opts?.query },
        body: (opts?.body ?? {}) as Record<string, unknown>,
      };
      requests.push(request);
      return Promise.resolve().then(() => {
        const handled = handler ? handler(request, () => serve(request)) : NOT_HANDLED;
        if (handled !== NOT_HANDLED) return handled;
        if (method === 'GET') advanceClock();
        return serve(request);
      });
    },
  );

  return {
    requests,
    customers,
    branches,
    contacts,
    configs,
    /** Lệnh ghi của khách hàng, chi nhánh, liên hệ, cấu hình. Không tính lưu tùy chọn cột. */
    writes: () =>
      requests.filter((item) => item.method !== 'GET' && item.path !== '/me/preferences'),
    gets: (path: string) => requests.filter((item) => item.method === 'GET' && item.path === path),
    preferenceWrites: () =>
      requests.filter((item) => item.method === 'PUT' && item.path === '/me/preferences'),
    /** Người khác vừa lưu ở nơi khác. Không đụng cache của màn. */
    editElsewhere: (kind: EditKind['kind'], id: number, patch: Record<string, unknown>) => {
      const store = { customer: customers, branch: branches, contact: contacts }[kind] as Map<
        number,
        { version: number }
      >;
      store.set(id, applyChange(store.get(id)!, patch));
    },
    /** Người khác vừa lưu cấu hình, kể cả lần lưu đầu. Không đụng cache của màn. */
    editConfigElsewhere: (customerId: number, patch: Partial<CustomerConfigDto>) => {
      const current = configs.get(customerId) ?? DEFAULT_CONFIG;
      configs.set(
        customerId,
        current.version === null
          ? { ...current, ...patch, is_default: false, version: 1 }
          : applyChange({ ...current, version: current.version }, patch),
      );
    },
  };
}

export const ADMIN_PERMISSIONS: Permission[] = [
  'customer.view',
  'customer.manage',
  'contact.manage',
];
export const COORD_PERMISSIONS: Permission[] = ['customer.view', 'contact.manage'];

export function customerSession(
  permissions: Permission[] = ADMIN_PERMISSIONS,
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

interface RouterProbe {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  navigate: (to: string | -1) => void;
}

/** Dựng đúng hai route thật của khách hàng, để đi tới, quay lại và đổi khách hàng như người dùng. */
export function renderCustomers(
  path = '/khach-hang',
  {
    session = customerSession(),
    queryClient = createTestQueryClient(),
  }: { session?: FakeSessionController; queryClient?: QueryClient } = {},
) {
  const Wrapper = session.createWrapper(queryClient);
  const router: { current: RouterProbe | null } = { current: null };
  let shown = true;
  const listeners = new Set<() => void>();
  function Probe() {
    const { pathname, search, hash, state } = useLocation() as Omit<RouterProbe, 'navigate'>;
    const navigate = useNavigate();
    router.current = {
      pathname,
      search,
      hash,
      state,
      navigate: (to) => void (typeof to === 'number' ? navigate(to) : navigate(to)),
    };
    return null;
  }
  function Screen({ component: Page }: { component: ComponentType }) {
    const visible = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => shown,
    );
    // Như ProtectedShell: đổi phạm vi thì dựng lại cả cây màn.
    const { scopeSeq } = useSession();
    return visible ? <Page key={scopeSeq} /> : null;
  }
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Probe />
            <Routes>
              {managementRoutes
                .filter((route) => route.path.startsWith('/khach-hang'))
                .map((route) => (
                  <Route
                    key={route.path}
                    path={route.path}
                    element={<Screen component={route.component} />}
                  />
                ))}
            </Routes>
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return {
    ...view,
    session,
    queryClient,
    router: () => router.current!,
    setShown: (next: boolean) => {
      shown = next;
      for (const listener of listeners) listener();
    },
  };
}

export const dialog = () => screen.getByRole('dialog');
export const noDialog = () => screen.queryByRole('dialog') === null;
export const field = (name: string) =>
  within(dialog()).getByRole<HTMLInputElement>('textbox', { name });
export const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });
export const saveButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', { name: i18n.t('customers:sync.save') });
/** Nút của trang, tìm được cả khi hộp đang mở. */
export const pageButton = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name, hidden: true });
export const hasButton = (name: string) =>
  screen.queryAllByRole('button', { name, hidden: true }).length > 0;

export async function clickReady(name: string): Promise<void> {
  await waitForSafe(() => !pageButton(name).disabled, 'Nút phải bấm được');
  fireEvent.click(pageButton(name));
}

export function choose(scope: HTMLElement, label: string, option: string): void {
  const combobox = within(scope).getByRole('combobox', { name: label });
  fireEvent.click(combobox);
  const listbox = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
  const target = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === option,
  );
  expectSafe(target !== undefined, 'Danh sách phải có lựa chọn cần chọn');
  fireEvent.click(target!);
}

/** Trang có đang hiện chuỗi này không, tính cả giá trị trong ô nhập. */
export function pageShows(text: string): boolean {
  const values = Array.from(document.querySelectorAll('input'), (input) => input.value);
  return [document.body.textContent ?? '', ...values].some((item) => item.includes(text));
}

/** Chữ lỗi gắn với đúng ô qua aria-describedby. */
export function errorTextOf(label: string): string {
  const scope = within(dialog());
  const control =
    scope.queryByRole('textbox', { name: label }) ??
    scope.queryByRole('combobox', { name: label }) ??
    scope.queryByRole('checkbox', { name: label });
  const ids = control?.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

export const bodyIs = (body: Record<string, unknown>, expected: Record<string, unknown>) =>
  Object.keys(body).length === Object.keys(expected).length &&
  Object.entries(expected).every(([key, value]) => Object.hasOwn(body, key) && body[key] === value);

/** Ô có đúng câu lỗi này, gắn qua aria-describedby. */
export function hasFieldError(label: string, text: string): boolean {
  const control = Array.from(dialog().querySelectorAll('input')).find(
    (input) => input.labels?.[0]?.textContent?.replace(/\s*\*$/, '') === label,
  );
  const ids = control?.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.some((id) => document.getElementById(id)?.textContent === text);
}

/** So tham số GET trong bộ nhớ, bỏ qua khóa `undefined`. Đưa vào expectSafe để không in từ khóa. */
export const queryIs = (
  query: Record<string, unknown> | undefined,
  expected: Record<string, unknown>,
) =>
  query !== undefined &&
  bodyIs(
    Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined)),
    expected,
  );

/** Chờ hết việc đang xếp hàng. TanStack Query báo kết quả qua setTimeout(0), nên chờ vi tác vụ là chưa đủ. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
}

/** Dựng và dọn chung cho các tệp kiểm CU-01, CU-02. Chỉ giả `Date`, không giả bộ hẹn giờ. */
export function setupCustomerTests(): void {
  let media: MockMediaController;

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T08:00:00Z') });
    clearScopedWriteState();
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    clearScopedWriteState();
    vi.useRealTimers();
    await i18n.changeLanguage('vi');
  });
}

/** Ba loại bản ghi sửa bằng hộp ở CU-02, để một ca chạy cho cả ba. */
export const EDIT_KINDS = [
  {
    kind: 'customer',
    label: 'thông tin',
    id: 20,
    openButton: 'Sửa thông tin',
    /** Nút của khối còn hiện cả khi danh sách lỗi. */
    blockButton: 'Sửa thông tin',
    nameField: 'Tên khách hàng',
    otherField: 'Địa chỉ đăng ký',
    nameKey: 'name',
    otherKey: 'register_address',
    oldName: 'Khách Hai Mươi',
    oldOther: 'Số 20 Đường Mẫu',
    getPath: '/customers/20',
    putPath: '/customers/20',
    queryKey: ['customers', 'getCustomer', 5, 20],
  },
  {
    kind: 'branch',
    label: 'chi nhánh',
    id: 31,
    openButton: 'Sửa chi nhánh Nhánh Một',
    blockButton: 'Thêm chi nhánh',
    nameField: 'Tên chi nhánh',
    otherField: 'Địa chỉ',
    nameKey: 'name',
    otherKey: 'address',
    oldName: 'Nhánh Một',
    oldOther: 'Số 31 Đường Mẫu',
    getPath: '/customers/20/branches',
    putPath: '/customers/20/branches/31',
    queryKey: ['customers', 'listBranches', 5, 20],
  },
  {
    kind: 'contact',
    label: 'liên hệ',
    id: 51,
    openButton: 'Sửa liên hệ Liên Hệ Một',
    blockButton: 'Thêm liên hệ',
    nameField: 'Tên liên hệ',
    otherField: 'Chức danh',
    nameKey: 'name',
    otherKey: 'title',
    oldName: 'Liên Hệ Một',
    oldOther: 'Chức danh mẫu',
    getPath: '/customers/20/contacts',
    putPath: '/customers/20/contacts/51',
    queryKey: ['customers', 'listContacts', 5, 20, { page: 1, page_size: 50 }],
  },
] as const;

export type EditKind = (typeof EDIT_KINDS)[number];

/** Tải lại đúng một nguồn như lần tải nền, không chờ kết quả. */
export const refetchInBackground = (queryClient: QueryClient, queryKey: readonly unknown[]) =>
  void queryClient.refetchQueries({ queryKey, exact: true });

export const apiError = (status: number, code: string, details?: Record<string, unknown>) =>
  new ApiRequestError(status, code, `${RAW_CANARY} ${ID_CANARY}`, details);
