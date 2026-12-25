import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type {
  AuditLogDto,
  ContactDto,
  EquipmentDetailDto,
  EquipmentListItemDto,
  EquipmentModuleNodeDto,
  Permission,
  UserPreferenceDto,
} from '@vpm/shared';
import { render, screen } from '@testing-library/react';
import { useEffect, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import i18n from '../../src/i18n';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import {
  advanceClock,
  apiError,
  canonicalJson,
  makeBranch,
  makeContact,
  makeCustomer,
  NOT_HANDLED,
  settle,
  type Captured,
  type CustomerHandler,
} from './customers';
import {
  CATALOG_ITEMS,
  equipmentSession,
  ME_ID,
  mockEquipmentApi,
  type renderEquipment,
} from './equipment';
import { makeEquipmentDetail, OS_ITEMS } from './equipment-form';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import type { FakeSessionController } from './session';

export interface DetailMockOptions {
  /** Máy chủ đang giữ, mặc định một máy 101. */
  details?: EquipmentDetailDto[];
  /** Danh sách của EQ-01. Không truyền thì luôn theo `details`, kể cả sau khi ghi. */
  equipment?: EquipmentListItemDto[];
  /** Liên hệ của mọi khách. */
  customerContacts?: ContactDto[];
  modules?: EquipmentModuleNodeDto[];
  log?: AuditLogDto[];
  bios?: string | null;
  /** Phản hồi của POST, thêm vào `details`. */
  created?: EquipmentDetailDto;
  /** Chạy trước mọi thứ. `serve` trả lời như máy chủ nhưng không tăng giờ: ca tự gọi `advanceClock`. */
  handler?: CustomerHandler;
}

export function makeModule(
  overrides: Partial<EquipmentModuleNodeDto> = {},
): EquipmentModuleNodeDto {
  return {
    id: 1,
    equipment_id: 101,
    parent_id: null,
    sparepart_code: 'LK-1',
    description: null,
    brand: null,
    model_type: null,
    serial_no: null,
    factory_serial_no: null,
    hardware_version: null,
    software_version: null,
    made_date: null,
    warranty_start: null,
    warranty_end: null,
    ticket_id: null,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    children: [],
    ...overrides,
  };
}

export function makeLog(overrides: Partial<AuditLogDto> = {}): AuditLogDto {
  return {
    id: 1,
    entity: 'equipment',
    entity_id: '101',
    field: 'note',
    old_value: null,
    new_value: 'Ghi chú mới',
    user_id: 7,
    at: '2026-12-20T08:00:00Z',
    source: 'WEB',
    ...overrides,
  };
}
export const manyLogs = (count: number) =>
  Array.from({ length: count }, (_, index) => makeLog({ id: index + 1 }));

/** Tên như `mockEquipmentApi` trả ở các danh sách chọn. */
const CUSTOMERS = [makeCustomer(), makeCustomer({ id: 21, name: 'Khách Hai Mốt' })];
const BRANCHES = [makeBranch(), makeBranch({ id: 41, customer_id: 21, name: 'Nhánh B' })];
const STATIONS = [
  { id: 1, name: 'Trạm Cha' },
  { id: 2, name: 'Trạm Con' },
  { id: 3, name: 'Trạm Cháu' },
  { id: 9, name: 'Trạm Ngoài' },
];
const SLA_LEVELS = [
  { id: 4, name: 'Mức Bốn' },
  { id: 5, name: 'Mức Năm' },
];

function byId<T extends { id: number }>(items: readonly T[], id: number): T {
  const found = items.find((item) => item.id === id);
  if (found === undefined) throw new Error('Id ngoài dữ liệu mẫu');
  return found;
}
const refOf = (items: readonly { id: number; name: string }[], id: number) => {
  const { name } = byId(items, id);
  return { id, name };
};

/** Máy chủ trả tên theo id. Id không đổi thì giữ nguyên tên mà ca đã đặt. */
function withRefs(current: EquipmentDetailDto, next: EquipmentDetailDto): EquipmentDetailDto {
  const result = { ...next };
  if (next.equipment_type !== current.equipment_type) {
    result.equipment_line =
      CATALOG_ITEMS.EQUIPMENT_TYPE.find(({ code }) => code === next.equipment_type)?.parent_code ??
      null;
  }
  if (next.customer_id !== current.customer_id) {
    result.customer = refOf(CUSTOMERS, next.customer_id);
  }
  if (next.branch_id !== current.branch_id) {
    result.branch =
      next.branch_id === null
        ? null
        : {
            ...refOf(BRANCHES, next.branch_id),
            address: byId(BRANCHES, next.branch_id).address,
          };
  }
  if (next.station_id !== current.station_id) {
    result.station = refOf(STATIONS, next.station_id);
  }
  if (next.sla_level_id !== current.sla_level_id) {
    result.sla_level = next.sla_level_id === null ? null : refOf(SLA_LEVELS, next.sla_level_id);
  }
  return result;
}

/** Danh sách của EQ-01 không có liên hệ. */
function toListItem(item: EquipmentDetailDto): EquipmentListItemDto {
  const result: Partial<EquipmentDetailDto> & EquipmentListItemDto = { ...item };
  delete result.contacts;
  return result;
}

const sameIds = (left: readonly number[], right: readonly number[]) =>
  [...new Set(left)].sort((a, b) => a - b).join() ===
  [...new Set(right)].sort((a, b) => a - b).join();

function pageOf<T>(items: readonly T[], query: Captured['query']): { items: T[]; total: number } {
  const page = Number(query['page'] ?? 1);
  const size = Number(query['page_size'] ?? 50);
  return { items: items.slice((page - 1) * size, page * size), total: items.length };
}

/** Các route của EQ-02, làm như máy chủ. Phần còn lại do `mockEquipmentApi` trả. */
export function mockEquipmentDetailApi({
  details = [makeEquipmentDetail()],
  equipment,
  customerContacts = [
    makeContact(),
    makeContact({ id: 61, customer_id: 21, name: 'Liên Hệ B', mobile_phone: '0900000611' }),
  ],
  modules = [],
  log = [],
  bios = null,
  created = makeEquipmentDetail({ id: 900, serial_no: 'SN-0900' }),
  handler,
}: DetailMockOptions = {}) {
  const store = new Map(details.map((item) => [item.id, item]));
  const passwords = new Map<number, string | null>();
  const passwordOf = (id: number) => (passwords.has(id) ? passwords.get(id)! : bios);
  const list = equipment ?? [];
  let savedPreference: Partial<UserPreferenceDto> = {};

  const save = (next: EquipmentDetailDto) => {
    store.set(next.id, next);
    if (equipment === undefined) {
      list.splice(0, list.length, ...[...store.values()].map(toListItem));
    }
  };
  details.forEach(save);

  const updateMachine = (current: EquipmentDetailDto, body: Captured['body']) => {
    const { base_version: baseVersion, bios_password: password, ...rest } = body;
    if (baseVersion !== current.version) {
      throw apiError(409, 'STALE_VERSION', { current_version: current.version });
    }
    if (rest['customer_id'] !== current.customer_id && current.contacts.length > 0) {
      throw apiError(422, 'EQUIPMENT_HAS_CONTACTS', { field: 'customer_id' });
    }
    const next = withRefs(current, { ...current, ...rest });
    const previousPassword = passwordOf(current.id);
    // Không gửi khóa BIOS thì giữ, `null` hay chuỗi rỗng thì xóa.
    const nextPassword =
      password === undefined ? previousPassword : (password as string | null) || null;
    if (password !== undefined) {
      passwords.set(current.id, nextPassword);
      next.has_bios_password = nextPassword !== null;
    }
    const isChanged =
      canonicalJson(next) !== canonicalJson(current) || nextPassword !== previousPassword;
    if (isChanged) save({ ...next, version: current.version + 1 });
    return store.get(current.id)!;
  };

  /** Không tăng `version` của máy, và lệch tập id thì 409 không có `details`, như máy chủ. */
  const updateContacts = (current: EquipmentDetailDto, body: Captured['body']) => {
    const ids = body['contact_ids'] as number[];
    const currentIds = current.contacts.map(({ id }) => id);
    if (!sameIds(body['base_contact_ids'] as number[], currentIds)) {
      throw apiError(409, 'STALE_VERSION');
    }
    const known = new Map(
      [...customerContacts, ...[...store.values()].flatMap((item) => item.contacts)].map(
        (contact) => [contact.id, contact],
      ),
    );
    const contacts = [...new Set(ids)].map((id) => known.get(id));
    if (contacts.some((contact) => contact?.customer_id !== current.customer_id)) {
      throw apiError(422, 'CONTACT_NOT_OF_CUSTOMER');
    }
    const next = contacts as ContactDto[];
    save({ ...current, contacts: next });
    return next;
  };

  const serveMachine = (id: number, part: string | undefined, request: Captured): unknown => {
    const { method, query, body } = request;
    const current = store.get(id);
    if (current === undefined) throw apiError(404, 'NOT_FOUND');
    if (method === 'PUT') {
      if (part === undefined) return updateMachine(current, body);
      return part === 'contacts' ? updateContacts(current, body) : NOT_HANDLED;
    }
    if (method !== 'GET') return NOT_HANDLED;
    switch (part) {
      case undefined:
        return current;
      case 'modules':
        return modules;
      case 'tickets':
        return { items: [], total: 0 };
      case 'log':
        return pageOf(log, query);
      case 'bios-password':
        return { bios_password: passwordOf(id) };
      default:
        return NOT_HANDLED;
    }
  };

  const serveCustomer = (id: number, part: string | undefined, query: Captured['query']) => {
    if (part === undefined) {
      const customer = CUSTOMERS.find((item) => item.id === id);
      if (customer === undefined) throw apiError(404, 'NOT_FOUND');
      return customer;
    }
    const { q } = query;
    return pageOf(
      customerContacts.filter(
        (item) =>
          item.customer_id === id &&
          (typeof q !== 'string' || item.name.includes(q) || item.mobile_phone.includes(q)),
      ),
      query,
    );
  };

  const serveDetail = (request: Captured): unknown => {
    const { method, path, query, body } = request;
    if (
      path === '/me/preferences' &&
      (method === 'PUT' ? body : query)['screen_code'] === 'EQ-02'
    ) {
      if (method === 'PUT') savedPreference = body;
      return { screen_code: 'EQ-02', columns_json: null, filters_json: null, ...savedPreference };
    }
    if (method === 'POST' && path === '/equipment') {
      save(created);
      return created;
    }
    if (method === 'GET' && path === '/catalog/OS') return OS_ITEMS;
    const machine = /^\/equipment\/(\d+)(?:\/([\w-]+))?$/.exec(path);
    if (machine) return serveMachine(Number(machine[1]), machine[2], request);
    const customer = /^\/customers\/(\d+)(?:\/(contacts))?$/.exec(path);
    if (customer && method === 'GET') return serveCustomer(Number(customer[1]), customer[2], query);
    return NOT_HANDLED;
  };

  const { requests, gets } = mockEquipmentApi({
    equipment: list,
    handler: (request, serveBase) => {
      const handled = handler?.(request, () => {
        const own = serveDetail(request);
        return own === NOT_HANDLED ? serveBase() : own;
      });
      if (handler !== undefined && handled !== NOT_HANDLED) return handled;
      const own = serveDetail(request);
      // `mockEquipmentApi` chỉ tăng giờ cho GET do chính nó trả.
      if (own !== NOT_HANDLED && request.method === 'GET') advanceClock();
      return own;
    },
  });

  return {
    requests,
    gets,
    /** Lệnh ghi của máy và liên hệ. Không tính lưu tùy chọn cột. */
    writes: () =>
      requests.filter((item) => item.method !== 'GET' && item.path !== '/me/preferences'),
    /** Người khác vừa sửa: thay bản cùng id máy chủ đang giữ. Không đụng cache của màn. */
    setDetail: save,
  };
}

/** Giá trị đứng ngay sau nhãn trong một khối của EQ-02. `null` là khối không có mục đó. */
export function factOf(panelTestId: string, label: string): string | null {
  const found = Array.from(screen.getByTestId(panelTestId).querySelectorAll('p')).find(
    (item) => item.textContent === label,
  );
  return found?.nextElementSibling?.textContent ?? null;
}

type EquipmentView = ReturnType<typeof renderEquipment>;
type RouterProbe = ReturnType<EquipmentView['router']>;

const BlankPage = () => null;

/** Như `renderEquipment`, nhưng dựng mọi route thật của thiết bị và mở được đường dẫn bất kỳ. */
export function renderEquipmentDetail({
  path = '/thiet-bi/101',
  session = equipmentSession(),
  queryClient = createTestQueryClient(),
}: {
  path?: string;
  session?: FakeSessionController;
  queryClient?: QueryClient;
} = {}): EquipmentView {
  const Wrapper = session.createWrapper(queryClient);
  let probe: RouterProbe | null = null;
  function Probe() {
    const { pathname, search, hash, state } = useLocation() as Omit<RouterProbe, 'navigate'>;
    const navigate = useNavigate();
    useEffect(() => {
      probe = {
        pathname,
        search,
        hash,
        state,
        navigate: (to) => void (typeof to === 'number' ? navigate(to) : navigate(to)),
      };
    }, [pathname, search, hash, state, navigate]);
    return null;
  }
  function Screen({ component: Page }: { component: ComponentType }) {
    // Như ProtectedShell: đổi phạm vi thì dựng lại cả cây màn.
    const { scopeSeq } = useSession();
    return <Page key={scopeSeq} />;
  }
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Probe />
            <Routes>
              {managementRoutes
                .filter((route) => route.path.startsWith('/thiet-bi'))
                .map((route) => (
                  <Route
                    key={route.path}
                    path={route.path}
                    element={<Screen component={route.component} />}
                  />
                ))}
              <Route path="/tai-khoan" element={<BlankPage />} />
            </Routes>
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return { ...view, session, queryClient, router: () => probe! };
}

/** Đủ mọi quyền mà EQ-02 dùng tới. */
export const DETAIL_PERMISSIONS: Permission[] = [
  'equipment.view',
  'equipment.manage',
  'equipment.view_sensitive',
  'contact.manage',
  'customer.view',
  'sla.manage',
];
export const DETAIL_PATH = '/equipment/101';
export const DETAIL_KEY = ['equipment', 'getEquipment', ME_ID, 101];

/** Tên các khối đang hiện, theo thứ tự trên trang. */
export const shownPanels = () =>
  Array.from(document.querySelectorAll('section[data-testid^="equipment-"]'), (item) =>
    item.getAttribute('data-testid')!.replace('equipment-', ''),
  );

/** Mở màn máy 101 và chờ mọi khối đọc xong. */
export async function openDetailPage(
  options: DetailMockOptions = {},
  {
    permissions = DETAIL_PERMISSIONS,
    queryClient = createTestQueryClient(),
  }: { permissions?: Permission[]; queryClient?: QueryClient } = {},
) {
  const api = mockEquipmentDetailApi(options);
  const view = renderEquipmentDetail({ session: equipmentSession(permissions), queryClient });
  await waitForSafe(() => shownPanels().length === 7, 'Trang phải dựng đủ bảy khối');
  await settle();
  return { ...api, ...view };
}

/** Các yêu cầu đã gửi, dạng `GET /equipment/101`. */
export const trafficOf = (requests: readonly Captured[]) =>
  requests.map(({ method, path }) => `${method} ${path}`).join();
