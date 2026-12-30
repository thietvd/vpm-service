import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { RequestOptions } from '@vpm/api-client';
import type {
  CatalogItemDto,
  EquipmentListItemDto,
  EquipmentLookupResponse,
  EquipmentLookupResult,
  LookupItem,
  Permission,
  SlaLevelDto,
  StationDto,
  UserPreferenceDto,
} from '@vpm/shared';
import { fireEvent, render, screen, type RenderResult } from '@testing-library/react';
import { useEffect, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { vi } from 'vitest';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import type { EquipmentCatalogGroup } from '../../src/pages/equipment/equipment-filters';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import {
  advanceClock,
  choose,
  makeBranch,
  makeCustomer,
  NOT_HANDLED,
  setupCustomerTests,
  type Captured,
  type CustomerHandler,
} from './customers';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export {
  apiError,
  choose,
  NOT_HANDLED,
  pageShows,
  queryIs,
  refetchInBackground,
  settle,
  type Captured,
  type CustomerHandler,
} from './customers';

export const ME_ID = 5;

/** Không có khóa giá, như máy chủ trả cho phiên thiếu `equipment.view_sensitive`. */
export function makeEquipment(overrides: Partial<EquipmentListItemDto> = {}): EquipmentListItemDto {
  return {
    id: 101,
    serial_no: 'SN-0101',
    terminal_no: '00101',
    equipment_type: 'I60XL',
    equipment_line: 'VTM',
    model: 'Model Mẫu',
    manufacturer: null,
    distributor: null,
    customer_id: 20,
    customer: { id: 20, name: 'Khách Hai Mươi' },
    branch_id: 31,
    branch: { id: 31, name: 'Nhánh Một', address: 'Số 31 Đường Mẫu' },
    station_id: 1,
    station: { id: 1, name: 'Trạm Cha' },
    equipment_status: 'IN_USE',
    service_status: 'IN_SERVICE',
    sla_level_id: 4,
    sla_level: { id: 4, name: 'Mức Bốn' },
    contract_no: 'HD-0101',
    install_date: null,
    service_date: null,
    relocation_date: null,
    manufacture_date: null,
    ship_date: null,
    warranty_start: '2025-12-05',
    warranty_end: '2026-12-05',
    software_version: null,
    firmware_version: null,
    os: null,
    os_version: null,
    note: null,
    has_bios_password: false,
    module_count: 3,
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

export function makeLookupItem(overrides: Partial<LookupItem> = {}): LookupItem {
  return {
    equipment_id: 101,
    serial_no: 'SN-0101',
    terminal_no: '00101',
    customer: { id: 20, name: 'Khách Hai Mươi' },
    branch: { id: 31, name: 'Nhánh Một', address: 'Số 31 Đường Mẫu' },
    equipment_type: 'I60XL',
    model: 'Model Mẫu',
    station: { id: 1, name: 'Trạm Cha' },
    equipment_status: 'IN_USE',
    warranty_start: '2025-12-05',
    warranty_end: '2026-12-05',
    sla_level: { id: 4, name: 'Mức Bốn' },
    ...overrides,
  };
}

const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };

/** Mỗi mục: mã, nhãn vi, nhãn en, còn dùng, mã cha. */
type CatalogSeed = readonly [string, string, string, boolean, (string | null)?];

const catalogItems = (group: EquipmentCatalogGroup, seeds: readonly CatalogSeed[]) =>
  seeds.map(([code, label_vi, label_en, active, parent_code = null], index): CatalogItemDto => ({
    ...TIMES,
    id: index + 1,
    group,
    code,
    parent_code,
    label_vi,
    label_en,
    sort: index + 1,
    active,
  }));

/** Mục cuối của mỗi nhóm đã ngừng dùng. */
export const CATALOG_ITEMS: Record<EquipmentCatalogGroup, CatalogItemDto[]> = {
  EQUIPMENT_STATUS: catalogItems('EQUIPMENT_STATUS', [
    ['IN_USE', 'Đang sử dụng', 'In use', true],
    ['IN_STOCK', 'Trong kho', 'In stock', true],
    ['RETIRED', 'Đã thanh lý', 'Retired', false],
  ]),
  SERVICE_STATUS: catalogItems('SERVICE_STATUS', [
    ['IN_SERVICE', 'Đang phục vụ', 'In service', true],
    ['OUT_OF_SERVICE', 'Ngừng phục vụ', 'Out of service', false],
  ]),
  EQUIPMENT_TYPE: catalogItems('EQUIPMENT_TYPE', [
    ['I60XL', 'Máy I60XL', 'I60XL machine', true, 'VTM'],
    ['CDMP5500', 'Máy CDMP5500', 'CDMP5500 machine', true, 'CDM'],
    ['CM200', 'Máy CM200', 'CM200 machine', false],
  ]),
  EQUIPMENT_LINE: catalogItems('EQUIPMENT_LINE', [
    ['VTM', 'Dòng VTM', 'VTM line', true],
    ['CDM', 'Dòng CDM', 'CDM line', true],
    ['OLD', 'Dòng cũ', 'Old line', false],
  ]),
};

const station = (id: number, name: string, parent_id: number | null): StationDto => ({
  ...TIMES,
  id,
  parent_id,
  name,
  type: 'OPT',
  province: null,
  city: null,
  active: true,
  version: 1,
});

const STATIONS = [
  station(1, 'Trạm Cha', null),
  station(2, 'Trạm Con', 1),
  station(3, 'Trạm Cháu', 2),
  station(9, 'Trạm Ngoài', null),
];

const slaLevel = (id: number, name: string, active: boolean): SlaLevelDto => ({
  ...TIMES,
  id,
  name,
  active,
  commitments: { without_part: null, with_part: null },
});

/** Mức Năm đã ngừng dùng. */
const SLA_LEVELS = [slaLevel(4, 'Mức Bốn', true), slaLevel(5, 'Mức Năm', false)];

const CUSTOMERS = [makeCustomer(), makeCustomer({ id: 21, name: 'Khách Hai Mốt' })];
const BRANCHES = [makeBranch(), makeBranch({ id: 41, customer_id: 21, name: 'Nhánh B' })];

/** Như API: trạm đã chọn và mọi trạm con, cháu. */
function isUnderStation(id: number | null, root: unknown): boolean {
  if (id === null) return false;
  if (id === root) return true;
  return isUnderStation(STATIONS.find((item) => item.id === id)?.parent_id ?? null, root);
}

function matchesQuery(item: EquipmentListItemDto, query: Record<string, unknown>): boolean {
  return Object.entries(query).every(([key, value]) => {
    if (value === undefined || key === 'page' || key === 'page_size') return true;
    switch (key) {
      case 'serial_no':
      case 'terminal_no':
      case 'contract_no':
        return (
          typeof value === 'string' && (item[key] ?? '').toLowerCase().includes(value.toLowerCase())
        );
      case 'station_id':
        return isUnderStation(item.station_id, value);
      case 'has_sla':
        return (item.sla_level_id !== null) === value;
      case 'has_modules':
        return item.module_count > 0 === value;
      case 'equipment_type':
      case 'equipment_line':
      case 'equipment_status':
      case 'service_status':
      case 'customer_id':
      case 'branch_id':
      case 'sla_level_id':
        return item[key] === value;
      default:
        throw new Error('Bộ lọc ngoài dự kiến');
    }
  });
}

export interface EquipmentMockOptions {
  /** Đọc lại ở mỗi GET, nên ca kiểm thêm bớt máy ngay trên mảng này được. */
  equipment?: EquipmentListItemDto[];
  lookup?: EquipmentLookupResponse;
  preference?: Partial<UserPreferenceDto>;
  handler?: CustomerHandler;
}

export function mockEquipmentApi({
  equipment = [makeEquipment()],
  lookup = { result: 'KHONG_TIM_THAY', items: [] },
  preference = {},
  handler,
}: EquipmentMockOptions = {}) {
  let savedPreference = preference;
  const requests: Captured[] = [];

  const serve = ({ method, path, query, body }: Captured): unknown => {
    if (path === '/me/preferences') {
      if (method === 'PUT') savedPreference = body;
      return { screen_code: 'EQ-01', columns_json: null, filters_json: null, ...savedPreference };
    }
    if (method !== 'GET') throw new Error('Yêu cầu ngoài dự kiến');
    if (path === '/equipment') {
      const found = equipment.filter((item) => matchesQuery(item, query));
      const page = Number(query['page'] ?? 1);
      return { items: found.slice((page - 1) * 50, page * 50), total: found.length };
    }
    if (path === '/equipment/lookup') return lookup;
    if (path === '/stations') return STATIONS;
    if (path === '/sla/levels') return SLA_LEVELS;
    if (path === '/customers') return { items: CUSTOMERS, total: CUSTOMERS.length };
    const group = /^\/catalog\/(\w+)$/.exec(path)?.[1];
    if (group !== undefined && group in CATALOG_ITEMS) {
      return CATALOG_ITEMS[group as EquipmentCatalogGroup];
    }
    const branchOwner = Number(/^\/customers\/(\d+)\/branches$/.exec(path)?.[1]);
    if (branchOwner) return BRANCHES.filter((item) => item.customer_id === branchOwner);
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
    gets: (path: string) => requests.filter((item) => item.method === 'GET' && item.path === path),
    preferenceWrites: () =>
      requests.filter((item) => item.method === 'PUT' && item.path === '/me/preferences'),
  };
}

export function equipmentSession(
  permissions: Permission[] = ['equipment.view', 'customer.view', 'sla.manage'],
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

const BlankPage = () => null;

/** Dựng `/thiet-bi` thật và một trang trống `/tai-khoan`, để rời màn rồi quay lại như người dùng. */
export function renderEquipment({
  session = equipmentSession(),
  queryClient = createTestQueryClient(),
}: { session?: FakeSessionController; queryClient?: QueryClient } = {}): RenderResult & {
  session: FakeSessionController;
  queryClient: QueryClient;
  router: () => RouterProbe;
} {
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
    <MemoryRouter initialEntries={['/thiet-bi']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Probe />
            <Routes>
              {managementRoutes
                .filter((route) => route.path === '/thiet-bi')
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

/** Dựng và dọn như các tệp kiểm CU-01: chỉ giả `Date`, không giả bộ hẹn giờ. */
export function setupEquipmentTests(): void {
  setupCustomerTests();
}

// --- Thao tác và đọc trên màn EQ-01 ---

/** 101 máy (id 101–201), đủ ba trang. */
export const many = () =>
  Array.from({ length: 101 }, (_, index) =>
    makeEquipment({ id: 101 + index, serial_no: `SN-${101 + index}` }),
  );
export const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

export const FIRST_PAGE = { page: 1, page_size: 50 };
export const LIST_KEY = ['equipment', 'listEquipment', ME_ID];

export const rowIds = () =>
  screen
    .queryAllByTestId(/^equipment-row-/)
    .map((row) => Number(row.getAttribute('data-testid')!.replace('equipment-row-', '')));
export const waitForRows = (ids: number[]) =>
  waitForSafe(() => rowIds().join() === ids.join(), 'Danh sách phải hiện đúng máy');

function inputByLabel(selector: string, label: string): HTMLInputElement {
  const found = Array.from(document.querySelectorAll<HTMLInputElement>(selector)).find(
    (input) => input.labels?.[0]?.textContent === label,
  );
  if (found === undefined) throw new Error('Không tìm thấy ô nhập cần kiểm');
  return found;
}
/**
 * Ô nhập theo nhãn. Tìm thẳng qua nhãn vì bảng 50 dòng làm getByRole rất chậm. Bỏ nút chọn loại mã
 * của khối tra nhanh, vì nút đó cũng có nhãn "Terminal No.".
 */
export const control = (label: string) => inputByLabel('input:not([type="radio"])', label);
export const describedBy = (label: string) =>
  (control(label).getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

export async function pick(label: string, option: string): Promise<void> {
  await waitForSafe(() => !control(label).disabled, 'Ô lọc phải mở');
  choose(control(label).closest<HTMLElement>('.mantine-Select-root')!, label, option);
}
export const typeText = (label: string, value: string) =>
  fireEvent.change(control(label), { target: { value } });
/** Gửi biểu mẫu của ba ô chữ. Không tìm nút "Tìm", vì ô khách hàng cũng có nút cùng tên. */
export const submitText = () => fireEvent.submit(control('Số S/N').form!);

export const buttons = (name: string) =>
  Array.from(document.querySelectorAll('button')).filter(
    (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
  );
export async function openPage(page: number): Promise<void> {
  await waitForSafe(() => buttons(`Trang ${page}`).length === 1, 'Phải có nút chuyển trang');
  fireEvent.click(buttons(`Trang ${page}`)[0]!);
}
export const currentPage = () => document.querySelector('button[aria-current="page"]')?.textContent;

/** Lựa chọn của ô đang mở. Ô đóng thì Mantine không gắn danh sách vào ô. */
export const optionLabels = (label: string) =>
  Array.from(
    document
      .getElementById(control(label).getAttribute('aria-controls') ?? '')
      ?.querySelectorAll('[role="option"]') ?? [],
    (option) => option.textContent ?? '',
  );

/** Chữ ở đúng cột của một dòng, trong bảng danh sách hoặc bảng kết quả tra. */
export function cell(
  id: number,
  header: string,
  prefix: 'equipment-row' | 'lookup-item' = 'equipment-row',
): string | null | undefined {
  const row = screen.getByTestId(`${prefix}-${id}`);
  const headers = Array.from(
    row.closest('table')!.querySelectorAll('th'),
    (item) => item.textContent,
  );
  return row.children[headers.indexOf(header)]?.textContent;
}

// --- Khối tra nhanh ---

export const LOOKUP_KEY = ['equipment', 'lookupEquipment', ME_ID];
export const chooseNoType = (label: string) =>
  fireEvent.click(inputByLabel('input[type="radio"]', label));
/** Gửi biểu mẫu tra mã, như Enter ở ô mã. */
export const submitLookup = () => fireEvent.submit(control('Mã thiết bị').form!);
export function lookUp(code: string): void {
  typeText('Mã thiết bị', code);
  submitLookup();
}
/** Mã kết quả đang hiện, `null` là không có kết quả. */
export const lookupResult = () =>
  screen.queryByTestId('lookup-result')?.getAttribute('data-result') ?? null;
export const waitForLookup = (result: EquipmentLookupResult) =>
  waitForSafe(() => lookupResult() === result, 'Phải hiện đúng kết quả tra');
export const lookupIds = () =>
  screen
    .queryAllByTestId(/^lookup-item-/)
    .map((row) => Number(row.getAttribute('data-testid')!.replace('lookup-item-', '')));
