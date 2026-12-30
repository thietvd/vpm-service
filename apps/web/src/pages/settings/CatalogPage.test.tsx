import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type {
  CatalogGroup,
  CatalogItemDto,
  MeDto,
  UpsertCatalogInput,
  UserPreferenceDto,
} from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../../test/helpers/k7';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { auditKeys } from '../../queries/audit';
import { equipmentKeys } from '../../queries/equipment';
import { queryClient } from '../../queries/query-client';
import { useUpsertCatalog } from '../../queries/settings';
import { buildAppRoutes } from '../../router';
import { SessionProvider, type SessionContextValue } from '../../session/SessionProvider';
import { useSession } from '../../session/useSession';
import { vpmTheme } from '../../theme/theme';
import { CatalogPage } from './CatalogPage';

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = vi.fn();
  }
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

function mockDesktop(isDesktop = true) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
}

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 71,
    username: 'admin.catalog',
    full_name: 'Quản trị danh mục',
    email: 'admin.catalog@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['catalog.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-ad03-1',
    ...overrides,
  };
}

function makeItem(overrides: Partial<CatalogItemDto> = {}): CatalogItemDto {
  return {
    id: 1,
    group: 'EQUIPMENT_STATUS',
    code: 'IN_USE',
    parent_code: null,
    label_vi: 'Đang sử dụng',
    label_en: 'In use',
    sort: 1,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const DEFAULT_PREF: UserPreferenceDto = {
  screen_code: 'AD-03',
  columns_json: [],
  filters_json: {},
};

const SAMPLE_STATUS_ITEMS: CatalogItemDto[] = [
  makeItem({
    id: 1,
    group: 'EQUIPMENT_STATUS',
    code: 'IN_USE',
    label_vi: 'Đang dùng',
    label_en: 'In use',
    sort: 1,
  }),
];

const SAMPLE_GENDER_ITEMS: CatalogItemDto[] = [
  makeItem({ id: 10, group: 'GENDER', code: 'MALE', label_vi: 'Nam', label_en: 'Male', sort: 1 }),
  makeItem({
    id: 11,
    group: 'GENDER',
    code: 'FEMALE',
    label_vi: 'Nữ',
    label_en: 'Female',
    sort: 2,
  }),
];

const SAMPLE_OS_ITEMS: CatalogItemDto[] = [
  makeItem({
    id: 20,
    group: 'OS',
    code: 'WIN10',
    label_vi: 'Windows 10',
    label_en: 'Windows 10',
    sort: 1,
  }),
];

const SAMPLE_LINE_ITEMS: CatalogItemDto[] = [
  makeItem({
    id: 30,
    group: 'EQUIPMENT_LINE',
    code: 'ATM',
    label_vi: 'Máy ATM',
    label_en: 'ATM Line',
    sort: 1,
    active: true,
  }),
  makeItem({
    id: 31,
    group: 'EQUIPMENT_LINE',
    code: 'CRM',
    label_vi: 'Máy CRM',
    label_en: 'CRM Line',
    sort: 2,
    active: true,
  }),
  makeItem({
    id: 32,
    group: 'EQUIPMENT_LINE',
    code: 'OLD_LINE',
    label_vi: 'Dòng cũ',
    label_en: 'Legacy Line',
    sort: 3,
    active: false,
  }),
];

const SAMPLE_TYPE_ITEMS: CatalogItemDto[] = [
  makeItem({
    id: 40,
    group: 'EQUIPMENT_TYPE',
    code: 'M100',
    parent_code: 'ATM',
    label_vi: 'Model 100',
    label_en: 'Model 100',
    sort: 5,
    active: true,
  }),
  makeItem({
    id: 41,
    group: 'EQUIPMENT_TYPE',
    code: 'M_LEGACY',
    parent_code: 'OLD_LINE',
    label_vi: 'Model cũ',
    label_en: 'Legacy Model',
    sort: 2,
    active: true,
  }),
];

function catalogFixtures(): Record<CatalogGroup, CatalogItemDto[]> {
  return {
    EQUIPMENT_STATUS: SAMPLE_STATUS_ITEMS,
    SERVICE_STATUS: [
      makeItem({
        id: 2,
        group: 'SERVICE_STATUS',
        code: 'IN_SERVICE',
        label_vi: 'Còn bảo trì',
        label_en: 'In service',
      }),
    ],
    BRANCH_TYPE: [
      makeItem({
        id: 3,
        group: 'BRANCH_TYPE',
        code: 'ONSITE',
        label_vi: 'Tại chỗ',
        label_en: 'Onsite',
      }),
    ],
    GENDER: SAMPLE_GENDER_ITEMS,
    OS: SAMPLE_OS_ITEMS,
    EQUIPMENT_LINE: SAMPLE_LINE_ITEMS,
    EQUIPMENT_TYPE: SAMPLE_TYPE_ITEMS,
  };
}

function defaultHandlers(overrides?: {
  me?: MeDto;
  catalogs?: Partial<Record<CatalogGroup, CatalogItemDto[]>>;
  pref?: UserPreferenceDto;
}) {
  const data = { ...catalogFixtures(), ...overrides?.catalogs };
  return [
    mswHttp.get('*/api/v1/me', () => HttpResponse.json(overrides?.me ?? makeMe())),
    mswHttp.get('*/api/v1/me/preferences', () =>
      HttpResponse.json(overrides?.pref ?? DEFAULT_PREF),
    ),
    mswHttp.get('*/api/v1/catalog/:group', ({ params }) => {
      const group = String(params['group']) as CatalogGroup;
      return HttpResponse.json(data[group] ?? []);
    }),
  ];
}

function renderCatalogApp(initialEntry = '/danh-muc') {
  const router = createMemoryRouter(buildAppRoutes(), { initialEntries: [initialEntry] });
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
}

function hookWrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <MantineProvider theme={vpmTheme}>
        <SessionProvider>{children}</SessionProvider>
      </MantineProvider>
    </QueryClientProvider>
  );
}

async function findComboboxOption(input: HTMLElement, label: string): Promise<HTMLElement> {
  let matched: HTMLElement | null = null;
  await waitFor(() => {
    const listboxId = input.getAttribute('aria-controls');
    const root: ParentNode = (listboxId ? document.getElementById(listboxId) : null) ?? document;
    const options = Array.from(root.querySelectorAll<HTMLElement>('[role="option"]'));
    matched = options.find((el) => (el.textContent ?? '').trim() === label) ?? null;
    expectSafe(matched !== null, 'combobox option must be rendered in its listbox');
  });
  return matched!;
}

async function selectCatalogGroup(groupLabel: string): Promise<void> {
  const groupInput = screen.getByTestId('catalog-group-select');
  groupInput.focus();
  fireEvent.click(groupInput);
  const option = await findComboboxOption(groupInput, groupLabel);
  fireEvent.click(option);
}

function expectCatalogLoading(): void {
  expectSafe(
    document.querySelector('[data-testid="loading-skeleton-row"]') !== null &&
      document.querySelector('[data-catalog-row]') === null &&
      screen.getByTestId<HTMLButtonElement>('catalog-save-button').disabled,
    'catalog must show loading with no draft and save disabled',
  );
}

function getRowElement(rowKey: string): HTMLElement {
  const el = document.querySelector(`[data-catalog-row="${rowKey}"]`);
  expectSafe(el instanceof HTMLElement, 'catalog row must be rendered');
  return el as HTMLElement;
}

function getRowFieldInput(rowKey: string, field: string): HTMLInputElement {
  const row = getRowElement(rowKey);
  const input = row.querySelector(`[data-catalog-field="${field}"] input`);
  expectSafe(input instanceof HTMLInputElement, 'catalog field input must be rendered');
  return input as HTMLInputElement;
}

function getLinkedErrorText(input: HTMLElement): string | null {
  const describedBy = input.getAttribute('aria-describedby');
  if (!describedBy) {
    return null;
  }
  const errorEl = describedBy
    .split(/\s+/)
    .map((id) => document.getElementById(id))
    .find((el) => el?.className.includes('error') || el?.id.endsWith('-error'));
  return errorEl?.textContent ?? null;
}

describe('AD-03 and AD-04 route & nav permission independence (09-1)', () => {
  it('09-1: only catalog.manage opens /danh-muc, shows nav:catalog only, and denies /cau-hinh with 0 GET /settings', async () => {
    mockDesktop(true);
    let settingsGetCount = 0;

    server.use(
      ...defaultHandlers({ me: makeMe({ permissions: ['catalog.manage'] }) }),
      mswHttp.get('*/api/v1/settings', () => {
        settingsGetCount += 1;
        return HttpResponse.json({});
      }),
    );

    const view = renderCatalogApp('/danh-muc');

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('settings:catalog.title') }) !== null,
        'catalog page heading must render with catalog.manage',
      );
    });

    const nav = document.querySelector('nav');
    expectSafe(nav instanceof HTMLElement, 'navigation sidebar must render');
    const navLinks = Array.from((nav as HTMLElement).querySelectorAll('a')).map((a) =>
      a.getAttribute('href'),
    );
    expectSafe(navLinks.includes('/danh-muc'), 'menu must include /danh-muc for catalog.manage');
    expectSafe(
      !navLinks.includes('/cau-hinh'),
      'menu must omit /cau-hinh when settings.manage is missing',
    );
    expectSafe(settingsGetCount === 0, 'opening /danh-muc must not prefetch /settings');
    view.unmount();

    // Opening /cau-hinh directly with only catalog.manage must show NoAccessPage with 0 GET /settings
    renderCatalogApp('/cau-hinh');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage must render on /cau-hinh with only catalog.manage',
      );
    });
    expectSafe(settingsGetCount === 0, 'denied /cau-hinh must issue 0 GET /settings');
  });

  it('09-1: only settings.manage denies /danh-muc with NoAccessPage and 0 GET /catalog, while showing nav:settings only', async () => {
    mockDesktop(true);
    let catalogGetCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ permissions: ['settings.manage'] })),
      ),
      mswHttp.get('*/api/v1/catalog/:group', () => {
        catalogGetCount += 1;
        return HttpResponse.json([]);
      }),
    );

    renderCatalogApp('/danh-muc');

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage must render on /danh-muc when catalog.manage is missing',
      );
    });

    const nav = document.querySelector('nav');
    const navLinks = Array.from((nav as HTMLElement).querySelectorAll('a')).map((a) =>
      a.getAttribute('href'),
    );
    expectSafe(
      !navLinks.includes('/danh-muc'),
      'menu must omit /danh-muc when catalog.manage is missing',
    );
    expectSafe(
      navLinks.includes('/cau-hinh'),
      'menu must include /cau-hinh when settings.manage is granted',
    );
    expectSafe(catalogGetCount === 0, 'denied /danh-muc must send zero GET /catalog requests');
  });

  it('09-1 [Sol 8]: both permissions open both /danh-muc and /cau-hinh in menu order; neither denies both routes with 0 GET /settings', async () => {
    mockDesktop(true);
    const settingsPayload = {
      timezone: { value: '+07:00', default: '+07:00' },
      bam_don_threshold_seconds: { value: 90, default: 60 },
      offline_max_delay_hours: { value: 12, default: 24 },
      eml_retention_months: { value: 36, default: 24 },
      'auth.max_failed_logins': { value: 7, default: 5 },
      'auth.lockout_minutes': { value: 20, default: 15 },
      'auth.session_idle_minutes': { value: 45, default: 30 },
      'auth.session_absolute_hours': { value: 24, default: 12 },
      'email.queue_wait_minutes': { value: 20, default: 15 },
      'email.queue_max_waiting': { value: 5, default: 10 },
    };
    server.use(
      ...defaultHandlers({ me: makeMe({ permissions: ['catalog.manage', 'settings.manage'] }) }),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(settingsPayload)),
    );

    const viewBothCatalog = renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('settings:catalog.title') }) !== null,
        'catalog page must load with both permissions',
      );
    });
    const navBoth = Array.from(document.querySelectorAll('nav a')).map((a) =>
      a.getAttribute('href'),
    );
    const catalogIdx = navBoth.indexOf('/danh-muc');
    const settingsIdx = navBoth.indexOf('/cau-hinh');
    expectSafe(
      catalogIdx !== -1 && settingsIdx !== -1 && catalogIdx < settingsIdx,
      'menu must display /danh-muc (order 70) before /cau-hinh (order 80)',
    );
    viewBothCatalog.unmount();

    const viewBothSettings = renderCatalogApp('/cau-hinh');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('settings:title') }) !== null,
        'settings page must also open when both permissions are granted',
      );
    });
    viewBothSettings.unmount();

    // Neither permission: deny BOTH /danh-muc and /cau-hinh with 0 GET /settings and 0 GET /catalog
    server.resetHandlers();
    queryClient.clear();
    let settingsGetWhenNeither = 0;
    let catalogGetWhenNeither = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
      mswHttp.get('*/api/v1/settings', () => {
        settingsGetWhenNeither += 1;
        return HttpResponse.json(settingsPayload);
      }),
      mswHttp.get('*/api/v1/catalog/:group', () => {
        catalogGetWhenNeither += 1;
        return HttpResponse.json([]);
      }),
    );

    const viewNeitherCatalog = renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage must render on /danh-muc when neither permission is granted',
      );
    });
    const navNeither = Array.from(document.querySelectorAll('nav a')).map((a) =>
      a.getAttribute('href'),
    );
    expectSafe(
      !navNeither.includes('/danh-muc') && !navNeither.includes('/cau-hinh'),
      'menu must hide both /danh-muc and /cau-hinh when both permissions are absent',
    );
    viewNeitherCatalog.unmount();

    renderCatalogApp('/cau-hinh');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage must render on /cau-hinh when neither permission is granted',
      );
    });
    expectSafe(
      settingsGetWhenNeither === 0 && catalogGetWhenNeither === 0,
      'neither permission must send zero GET /settings and zero GET /catalog',
    );
  });
});

describe('CatalogPage (AD-03)', () => {
  it('09-3 & 09-4 [Sol 8]: adds model with active parent, edits existing labels and non-zero sort to 0, clears parent to null and deactivates with include_inactive=true', async () => {
    mockDesktop(true);
    const seenGetUrls: string[] = [];
    const capturedPuts: Array<{ group: string; items: Array<Record<string, unknown>> }> = [];

    server.use(
      mswHttp.get('*/api/v1/catalog/:group', ({ request, params }) => {
        seenGetUrls.push(request.url);
        const group = String(params['group']) as CatalogGroup;
        return HttpResponse.json(catalogFixtures()[group] ?? []);
      }),
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/:group', async ({ params, request }) => {
        const body = (await request.json()) as { items: Array<Record<string, unknown>> };
        capturedPuts.push({ group: String(params['group']), items: body.items });
        return HttpResponse.json([
          makeItem({
            id: 40,
            group: 'EQUIPMENT_TYPE',
            code: 'M100',
            parent_code: null,
            label_vi: 'Model 100 Sửa',
            label_en: 'Model 100 Edited',
            sort: 0,
            active: false,
          }),
          makeItem({
            id: 42,
            group: 'EQUIPMENT_TYPE',
            code: 'M200',
            parent_code: 'CRM',
            label_vi: 'Model 200',
            label_en: 'Model 200 EN',
            sort: 0,
            active: true,
          }),
        ]);
      }),
    );

    renderCatalogApp('/danh-muc');

    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:1"]') !== null,
        'initial group row must load',
      );
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));

    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:40"]') !== null,
        'EQUIPMENT_TYPE rows must load after group switch',
      );
    });

    expectSafe(
      seenGetUrls.some(
        (u) => u.includes('/catalog/EQUIPMENT_TYPE') && u.includes('include_inactive=true'),
      ) &&
        seenGetUrls.some(
          (u) => u.includes('/catalog/EQUIPMENT_LINE') && u.includes('include_inactive=true'),
        ),
      'admin GET for EQUIPMENT_TYPE and EQUIPMENT_LINE must include include_inactive=true',
    );

    // Add a new model row
    fireEvent.click(screen.getByTestId('catalog-add-row'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="new:1"]') !== null,
        'new draft row must appear on Add click',
      );
    });

    fireEvent.change(getRowFieldInput('new:1', 'code'), { target: { value: 'M200' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_vi'), { target: { value: 'Model 200' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_en'), { target: { value: 'Model 200 EN' } });
    fireEvent.change(getRowFieldInput('new:1', 'sort'), { target: { value: '0' } });

    const newParentInput = getRowFieldInput('new:1', 'parent_code');
    newParentInput.focus();
    fireEvent.click(newParentInput);
    const crmOpt = await findComboboxOption(newParentInput, 'Máy CRM (CRM)');
    fireEvent.click(crmOpt);

    // Edit existing id:40 (loaded sort=5 -> change labels + sort to 0 + clear parent + deactivate)
    expectSafe(
      getRowFieldInput('id:40', 'sort').value === '5',
      'existing row id:40 must start with non-zero sort 5 before editing to 0',
    );
    fireEvent.change(getRowFieldInput('id:40', 'label_vi'), { target: { value: 'Model 100 Sửa' } });
    fireEvent.change(getRowFieldInput('id:40', 'label_en'), {
      target: { value: 'Model 100 Edited' },
    });
    fireEvent.change(getRowFieldInput('id:40', 'sort'), { target: { value: '0' } });
    const clearBtn = document.querySelector('[data-catalog-clear-parent="id:40"]');
    expectSafe(clearBtn instanceof HTMLButtonElement, 'clear parent button must exist on id:40');
    fireEvent.click(clearBtn as HTMLButtonElement);
    fireEvent.click(getRowFieldInput('id:40', 'active'));

    fireEvent.click(screen.getByTestId('catalog-save-button'));

    await waitFor(() => {
      expectSafe(capturedPuts.length === 1, 'saving must send exactly one PUT');
    });
    expectSafe(
      capturedPuts[0]!.group === 'EQUIPMENT_TYPE',
      'PUT target group must be EQUIPMENT_TYPE',
    );
    expectSafe(
      capturedPuts[0]!.items.length === 2,
      'PUT must send only modified id:40 and new M200, excluding unmodified id:41',
    );
    const sentM100 = capturedPuts[0]!.items.find((i) => i['code'] === 'M100');
    const sentM200 = capturedPuts[0]!.items.find((i) => i['code'] === 'M200');
    expectSafe(
      sentM100 !== undefined &&
        sentM100['parent_code'] === null &&
        sentM100['label_vi'] === 'Model 100 Sửa' &&
        sentM100['label_en'] === 'Model 100 Edited' &&
        sentM100['sort'] === 0 &&
        sentM100['active'] === false,
      'edited existing row must send parent_code null, updated vi/en labels, sort 0, and active false',
    );
    expectSafe(
      sentM200 !== undefined &&
        sentM200['parent_code'] === 'CRM' &&
        sentM200['label_vi'] === 'Model 200' &&
        sentM200['label_en'] === 'Model 200 EN' &&
        sentM200['sort'] === 0,
      'new model row must send exact parent_code, labels, and sort 0',
    );
  });

  it('09-5: fixed group GENDER hides Add button while saving edited label; OS allows Add and surfaces 422 CATALOG_NOT_EXTENSIBLE', async () => {
    mockDesktop(true);
    let genderPutCount = 0;

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/GENDER', () => {
        genderPutCount += 1;
        return HttpResponse.json([
          makeItem({
            id: 10,
            group: 'GENDER',
            code: 'MALE',
            label_vi: 'Nam giới',
            label_en: 'Male',
            sort: 1,
          }),
          SAMPLE_GENDER_ITEMS[1]!,
        ]);
      }),
      mswHttp.put('*/api/v1/catalog/OS', () =>
        HttpResponse.json(
          { code: 'CATALOG_NOT_EXTENSIBLE', message: 'not extensible' },
          { status: 422 },
        ),
      ),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.GENDER'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:10"]') !== null, 'GENDER loaded');
    });
    expectSafe(
      screen.queryByTestId('catalog-add-row') === null,
      'Add button must be hidden on fixed group GENDER',
    );

    fireEvent.change(getRowFieldInput('id:10', 'label_vi'), { target: { value: 'Nam giới' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));
    await waitFor(() => {
      expectSafe(
        genderPutCount === 1 && screen.queryByRole('status') !== null,
        'fixed group GENDER must still allow saving label edits',
      );
    });
    expectSafe(
      getRowFieldInput('id:10', 'label_vi').value === 'Nam giới',
      'saved GENDER label must display updated value on screen',
    );

    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:20"]') !== null, 'OS loaded');
    });
    expectSafe(
      screen.queryByTestId('catalog-add-row') !== null,
      'Add button must render on extensible group OS',
    );

    fireEvent.click(screen.getByTestId('catalog-add-row'));
    fireEvent.change(getRowFieldInput('new:1', 'code'), { target: { value: 'LINUX' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_vi'), { target: { value: 'Linux' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_en'), { target: { value: 'Linux' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));

    await waitFor(() => {
      const errBanner = screen.queryByTestId('catalog-save-error');
      expectSafe(
        errBanner !== null &&
          (errBanner.textContent ?? '').includes(i18n.t('errors:CATALOG_NOT_EXTENSIBLE')),
        '422 CATALOG_NOT_EXTENSIBLE must show translated error alert',
      );
    });
    expectSafe(
      getRowFieldInput('new:1', 'code').value === 'LINUX',
      'draft must be preserved after 422 CATALOG_NOT_EXTENSIBLE',
    );
  });

  it('09-6 [Terra 1 & Sol 6]: displays full untruncated inactive parent notice, blocks invalid parent, maps server 422 CATALOG_PARENT_INVALID to parent_code and re-translates vi/en', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/EQUIPMENT_TYPE', () => {
        putCount += 1;
        return HttpResponse.json(
          {
            code: 'CATALOG_PARENT_INVALID',
            message: 'parent invalid',
            details: { field: 'parent_code' },
          },
          { status: 422 },
        );
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:41"]') !== null,
        'EQUIPMENT_TYPE loaded',
      );
    });

    // Terra 1: full untruncated inactive parent notice rendered outside single-line Select input
    const legacyParentInput = getRowFieldInput('id:41', 'parent_code');
    await waitFor(() => {
      const notice = document.querySelector('[data-catalog-inactive-parent="id:41"]');
      expectSafe(
        notice !== null && notice.textContent === 'Dòng cũ (OLD_LINE) — đã ngừng dùng',
        'inactive parent notice must render full label, code, and inactive note outside Select',
      );
    });

    // Open dropdown on legacy row and confirm inactive option is disabled
    legacyParentInput.focus();
    fireEvent.click(legacyParentInput);
    const inactiveOption = await findComboboxOption(
      legacyParentInput,
      'Dòng cũ (OLD_LINE) — đã ngừng dùng',
    );
    expectSafe(
      inactiveOption.getAttribute('aria-disabled') === 'true' ||
        inactiveOption.hasAttribute('data-disabled'),
      'inactive parent option must be disabled in Select dropdown',
    );

    // Editing label on id:41 while parent is still inactive OLD_LINE -> client validation blocks PUT
    fireEvent.change(getRowFieldInput('id:41', 'label_vi'), { target: { value: 'Model cũ sửa' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));

    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(legacyParentInput) === i18n.t('settings:catalog.errors.parent_invalid'),
        'editing row with inactive parent must report parent_invalid on parent_code field',
      );
    });
    expectSafe(putCount === 0, 'invalid inactive parent must send zero PUT requests');

    // Clear id:41 parent -> notice disappears; save id:40 -> hits server 422 CATALOG_PARENT_INVALID
    fireEvent.click(document.querySelector('[data-catalog-clear-parent="id:41"]') as HTMLElement);
    expectSafe(
      document.querySelector('[data-catalog-inactive-parent="id:41"]') === null,
      'clearing inactive parent must remove inactive parent notice',
    );

    fireEvent.change(getRowFieldInput('id:40', 'label_vi'), { target: { value: 'Model 100 sửa' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));

    const activeParentInput = getRowFieldInput('id:40', 'parent_code');
    await waitFor(() => {
      expectSafe(
        putCount === 1 &&
          getLinkedErrorText(activeParentInput) === i18n.t('errors:CATALOG_PARENT_INVALID'),
        'server 422 CATALOG_PARENT_INVALID must attach translated error to parent_code field',
      );
    });
    expectSafe(
      document.querySelector('[data-catalog-code-error="id:40"]') === null,
      'server 422 CATALOG_PARENT_INVALID must not attach error to code field',
    );

    // Sol 6: switch vi -> en after 422 -> parent_code field error updates to English while draft stays intact
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      getLinkedErrorText(getRowFieldInput('id:40', 'parent_code')) ===
        i18n.t('errors:CATALOG_PARENT_INVALID'),
      '422 CATALOG_PARENT_INVALID field error must re-translate to english on language change',
    );
    expectSafe(
      getRowFieldInput('id:40', 'label_vi').value === 'Model 100 sửa' &&
        getRowFieldInput('id:41', 'label_vi').value === 'Model cũ sửa' &&
        getRowFieldInput('id:41', 'parent_code').value === '' &&
        document.querySelector('[data-catalog-clear-parent="id:41"]') === null,
      'both labels and the cleared parent must survive re-translating the 422 error',
    );
  });

  it('09-7 [Sol 6 & Sol 10]: maps server 409 CONFLICT to code field, keeps draft, re-enables save, and re-translates vi/en', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        return HttpResponse.json(
          { code: 'CONFLICT', message: 'duplicate', details: { field: 'code' } },
          { status: 409 },
        );
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:20"]') !== null, 'OS loaded');
    });

    fireEvent.click(screen.getByTestId('catalog-add-row'));
    const codeInput = getRowFieldInput('new:1', 'code');
    fireEvent.change(codeInput, { target: { value: 'WIN11' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_vi'), {
      target: { value: 'Windows 11 Việt' },
    });
    fireEvent.change(getRowFieldInput('new:1', 'label_en'), { target: { value: 'Windows 11' } });

    const saveBtn = screen.getByTestId<HTMLButtonElement>('catalog-save-button');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(
        putCount === 1 && getLinkedErrorText(codeInput) === i18n.t('errors:CONFLICT'),
        '409 CONFLICT must attach translated error to code field',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      getLinkedErrorText(getRowFieldInput('new:1', 'code')) === i18n.t('errors:CONFLICT'),
      '409 CONFLICT code field error must re-translate to english on language change',
    );
    expectSafe(
      getRowFieldInput('new:1', 'code').value === 'WIN11' &&
        getRowFieldInput('new:1', 'label_vi').value === 'Windows 11 Việt' &&
        getRowFieldInput('new:1', 'label_en').value === 'Windows 11',
      'draft code and both labels must remain intact after translating 409',
    );
    expectSafe(!saveBtn.disabled, 'save button must re-enable after 409');
    expectSafe(putCount === 1, '409 CONFLICT must not auto-retry');
  });

  it('09-13 [Sol 6 & Sol 10]: handles 429 LOCK_TIMEOUT on catalog without retry, keeping all edited fields and re-translating vi/en', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        return HttpResponse.json(
          { code: 'RATE_LIMITED', message: 'locked', details: { reason: 'LOCK_TIMEOUT' } },
          { status: 429 },
        );
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:20"]') !== null, 'OS loaded');
    });

    fireEvent.click(screen.getByTestId('catalog-add-row'));
    const codeInput = getRowFieldInput('new:1', 'code');
    const labelViInput = getRowFieldInput('new:1', 'label_vi');
    const labelEnInput = getRowFieldInput('new:1', 'label_en');
    fireEvent.change(codeInput, { target: { value: 'UBUNTU24' } });
    fireEvent.change(labelViInput, { target: { value: 'Ubuntu 24' } });
    fireEvent.change(labelEnInput, { target: { value: 'Ubuntu 24 EN' } });

    const saveBtn = screen.getByTestId<HTMLButtonElement>('catalog-save-button');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      const errBanner = screen.queryByTestId('catalog-save-error');
      expectSafe(
        errBanner !== null && (errBanner.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
        '429 LOCK_TIMEOUT must show translated LOCK_TIMEOUT alert',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    const errBannerEn = screen.queryByTestId('catalog-save-error');
    expectSafe(
      errBannerEn !== null &&
        (errBannerEn.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
      '429 LOCK_TIMEOUT alert must switch to english on language change',
    );
    expectSafe(
      codeInput.value === 'UBUNTU24' &&
        labelViInput.value === 'Ubuntu 24' &&
        labelEnInput.value === 'Ubuntu 24 EN',
      'all edited catalog fields must remain intact after 429 LOCK_TIMEOUT',
    );
    expectSafe(!saveBtn.disabled, 'save button must re-enable after 429 LOCK_TIMEOUT');
    expectSafe(putCount === 1, '429 LOCK_TIMEOUT must not automatically retry PUT');
  });

  it('09-9 [Sol 8]: column preferences save optional columns to AD-03 with exact empty filters_json object even on non-default group with draft edits', async () => {
    mockDesktop(true);
    const putPrefBodies: Array<Record<string, unknown>> = [];

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putPrefBodies.push(body);
        return HttpResponse.json({
          screen_code: 'AD-03',
          columns_json: body['columns_json'],
          filters_json: body['filters_json'],
        });
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    // Switch to non-default group OS and edit an existing draft row
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:20"]') !== null, 'OS loaded');
    });
    fireEvent.change(getRowFieldInput('id:20', 'label_vi'), { target: { value: 'Win 10 Nháp' } });

    fireEvent.click(screen.getByRole('button', { name: i18n.t('preferences:columns') }));
    const dialog = await screen.findByRole('dialog');
    const modalCheckboxes = Array.from(dialog.querySelectorAll('input[type="checkbox"]')).map(
      (cb) => (cb as HTMLInputElement).labels?.[0]?.textContent?.trim() ?? '',
    );
    expectExactIdSet(
      modalCheckboxes,
      [
        i18n.t('settings:catalog.columns.parent_code'),
        i18n.t('settings:catalog.columns.sort'),
        i18n.t('settings:catalog.columns.active'),
      ],
      'column picker must only offer optional columns (never hideable code/label_vi/label_en)',
    );

    const sortCheckbox = await screen.findByRole('checkbox', {
      name: i18n.t('settings:catalog.columns.sort'),
    });
    fireEvent.click(sortCheckbox);
    fireEvent.click(screen.getByRole('button', { name: i18n.t('preferences:save') }));

    await waitFor(() => {
      expectSafe(putPrefBodies.length === 1, 'saving column preferences must send one PUT');
    });
    const sent = putPrefBodies[0]!;
    expectSafe(sent['screen_code'] === 'AD-03', 'preferences PUT must target screen_code AD-03');
    const hasFiltersKey = Object.prototype.hasOwnProperty.call(sent, 'filters_json');
    const rawFilters = sent['filters_json'];
    expectSafe(
      hasFiltersKey &&
        typeof rawFilters === 'object' &&
        rawFilters !== null &&
        !Array.isArray(rawFilters) &&
        Object.keys(rawFilters).length === 0,
      'AD-03 preferences PUT must explicitly carry empty plain object filters_json: {}',
    );
    expectSafe(
      Array.isArray(sent['columns_json']) && !(sent['columns_json'] as string[]).includes('sort'),
      'unchecked sort column must be omitted from saved columns_json',
    );
  });

  for (const layout of ['desktop', 'mobile']) {
    it(`09-9 [Sol 5] ${layout}: required columns stay visible and hidden columns appear for new rows and server 422`, async () => {
      mockDesktop(layout === 'desktop');
      let putCount = 0;

      // Preference saves ONLY ['active'] -> parent_code and sort are hidden!
      server.use(
        ...defaultHandlers({
          pref: { screen_code: 'AD-03', columns_json: ['active'], filters_json: {} },
        }),
        mswHttp.put('*/api/v1/catalog/EQUIPMENT_TYPE', () => {
          putCount += 1;
          return HttpResponse.json(
            {
              code: 'CATALOG_PARENT_INVALID',
              message: 'parent invalid',
              details: { field: 'parent_code' },
            },
            { status: 422 },
          );
        }),
      );

      const view = renderCatalogApp('/danh-muc');
      await waitFor(() => {
        expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
      });

      // Switch to closed group GENDER -> code, label_vi, label_en are ALWAYS visible even with only ['active'] saved
      await selectCatalogGroup(i18n.t('settings:catalog.groups.GENDER'));
      await waitFor(() => {
        expectSafe(document.querySelector('[data-catalog-row="id:10"]') !== null, 'GENDER loaded');
      });
      expectSafe(
        getRowElement('id:10').querySelector('[data-catalog-field="code"]') !== null &&
          document.querySelector('[data-catalog-row="id:10"] [data-catalog-field="label_vi"]') !==
            null &&
          document.querySelector('[data-catalog-row="id:10"] [data-catalog-field="label_en"]') !==
            null &&
          document.querySelector('[data-catalog-row="id:10"] [data-catalog-field="sort"]') === null,
        'required code/labels must remain visible while hidden optional sort stays hidden',
      );

      // Switch to EQUIPMENT_TYPE -> parent_code is initially hidden; clicking Add auto-reveals parent_code & sort
      await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
      await waitFor(() => {
        expectSafe(
          document.querySelector('[data-catalog-row="id:41"]') !== null,
          'EQUIPMENT_TYPE loaded',
        );
      });
      expectSafe(
        document.querySelector('[data-catalog-row="id:41"] [data-catalog-field="parent_code"]') ===
          null,
        'parent_code starts hidden when omitted from saved preferences',
      );

      fireEvent.click(screen.getByTestId('catalog-add-row'));
      await waitFor(() => {
        expectSafe(
          document.querySelector(
            '[data-catalog-row="new:1"] [data-catalog-field="parent_code"]',
          ) !== null &&
            document.querySelector('[data-catalog-row="new:1"] [data-catalog-field="sort"]') !==
              null,
          'adding a new row must auto-reveal hidden parent_code and sort columns',
        );
      });

      // Use a valid active parent so only the server can reject this edit.
      await waitFor(() => {
        expectSafe(
          getRowFieldInput('id:40', 'parent_code').value === 'Máy ATM (ATM)',
          'active parent must finish loading before the server validation case',
        );
      });
      fireEvent.click(document.querySelector('[data-catalog-remove-row="new:1"]') as HTMLElement);
      expectSafe(
        document.querySelector('[data-catalog-row="id:40"] [data-catalog-field="parent_code"]') ===
          null,
        'removing new row restores hidden parent_code column',
      );

      fireEvent.change(getRowFieldInput('id:40', 'label_vi'), {
        target: { value: 'Model 100 sửa' },
      });
      fireEvent.click(screen.getByTestId('catalog-save-button'));
      await waitFor(() => {
        const revealedParent = document.querySelector(
          '[data-catalog-row="id:40"] [data-catalog-field="parent_code"] input',
        );
        expectSafe(
          putCount === 1 &&
            revealedParent instanceof HTMLInputElement &&
            getLinkedErrorText(revealedParent) === i18n.t('errors:CATALOG_PARENT_INVALID') &&
            document.querySelector('[data-catalog-clear-parent="id:40"]') !== null,
          'one server 422 must auto-reveal hidden parent_code column and clear button',
        );
      });

      view.unmount();
    });
  }

  it('D1, 09-S1 & Sol 3: ignores stale cache on remount, ignores late GET from previous group, ignores stale EQUIPMENT_LINE cache on error, and checks live queryClient state before PUT', async () => {
    mockDesktop(true);
    let putCount = 0;
    const staleKey = ['org', 'listCatalog', 71, 'EQUIPMENT_STATUS', { include_inactive: true }];
    queryClient.setQueryData(staleKey, [
      makeItem({
        id: 99,
        group: 'EQUIPMENT_STATUS',
        code: 'STALE',
        label_vi: 'Cũ',
        label_en: 'Old',
      }),
    ]);
    // Sol 3: pre-seed stale EQUIPMENT_LINE cache from a previous selection to prove it is NOT used when fresh GET fails
    const lineKey = ['org', 'listCatalog', 71, 'EQUIPMENT_LINE', { include_inactive: true }];
    queryClient.setQueryData(lineKey, SAMPLE_LINE_ITEMS);

    const statusDeferred = createDeferred<Response>();
    const osDeferred = createDeferred<Response>();
    let failParentLines = true;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(DEFAULT_PREF)),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_STATUS', () => statusDeferred.promise),
      mswHttp.get('*/api/v1/catalog/OS', () => osDeferred.promise),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_TYPE', () => HttpResponse.json(SAMPLE_TYPE_ITEMS)),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_LINE', () => {
        if (failParentLines) {
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 });
        }
        return HttpResponse.json(SAMPLE_LINE_ITEMS);
      }),
      mswHttp.put('*/api/v1/catalog/:group', () => {
        putCount += 1;
        return HttpResponse.json(SAMPLE_TYPE_ITEMS);
      }),
    );

    renderCatalogApp('/danh-muc');

    await waitFor(() => {
      expectSafe(
        queryClient.getQueryState(staleKey)?.fetchStatus === 'fetching',
        'the initial catalog GET must be pending',
      );
      expectCatalogLoading();
    });
    expectSafe(putCount === 0, 'pending initial catalog GET must send zero PUTs');

    // 09-S1: switch from EQUIPMENT_STATUS to OS while EQUIPMENT_STATUS is still pending
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));

    await act(async () => {
      osDeferred.resolve(HttpResponse.json(SAMPLE_OS_ITEMS));
      await Promise.resolve();
    });
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:20"]') !== null,
        'OS row must render',
      );
    });

    await act(async () => {
      statusDeferred.resolve(HttpResponse.json(SAMPLE_STATUS_ITEMS));
      await Promise.resolve();
    });
    expectSafe(
      document.querySelector('[data-catalog-row="id:20"]') !== null &&
        document.querySelector('[data-catalog-row="id:1"]') === null,
      'late GET from previous group must never overwrite current group rows',
    );

    // 09-S1 & Sol 3: switch to EQUIPMENT_TYPE while fresh EQUIPMENT_LINE GET fails despite stale cache
    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:40"]') !== null &&
          document.querySelector('[data-testid="catalog-parent-error"]') !== null,
        'EQUIPMENT_TYPE rows and parent error banner must render when EQUIPMENT_LINE fails',
      );
    });

    // Exact existing parent_code ATM on id:40 must remain preserved (not auto-cleared to null)
    const id40ParentInput = getRowFieldInput('id:40', 'parent_code');
    expectSafe(
      id40ParentInput.value.includes('ATM') &&
        document.querySelector('[data-catalog-clear-parent="id:40"]') !== null,
      'failed parent source must preserve exact existing parent_code ATM',
    );

    fireEvent.change(getRowFieldInput('id:40', 'label_vi'), { target: { value: 'Model 100 mới' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));
    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(id40ParentInput) === i18n.t('settings:catalog.errors.parent_not_loaded'),
        'stale EQUIPMENT_LINE cache must not bypass parent_not_loaded guard',
      );
    });
    expectSafe(putCount === 0, 'failed parent source must send 0 PUT');

    // Now allow EQUIPMENT_LINE retry to succeed, THEN mutate queryClient live state to missing before submit
    failParentLines = false;
    fireEvent.click(
      document.querySelector('[data-testid="catalog-parent-error"] button') as HTMLButtonElement,
    );
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-testid="catalog-parent-error"]') === null &&
          getRowFieldInput('id:40', 'parent_code').value === 'Máy ATM (ATM)',
        'retrying EQUIPMENT_LINE must clear error and show active parent label',
      );
    });

    // Remove EQUIPMENT_LINE from queryClient right before submit (simulating stale React render)
    queryClient.removeQueries({ queryKey: lineKey });
    const form = getRowFieldInput('id:40', 'label_vi').closest('form');
    expectSafe(form instanceof HTMLFormElement, 'catalog form must exist');
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(getRowFieldInput('id:40', 'parent_code')) ===
          i18n.t('settings:catalog.errors.parent_not_loaded'),
        'live queryClient check before PUT must block with parent_not_loaded when parent cache disappears',
      );
    });
    expectSafe(putCount === 0, 'live queryClient parent check must send 0 PUT');
  });

  it('09-S2: missing K7 data for the selected group blocks save and keeps the edit', async () => {
    mockDesktop();
    let putCount = 0;
    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/:group', () => {
        putCount += 1;
        return HttpResponse.json(SAMPLE_OS_ITEMS);
      }),
    );
    renderCatalogApp();
    await waitFor(() => getRowElement('id:1'));
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => getRowElement('id:20'));
    fireEvent.change(getRowFieldInput('id:20', 'label_vi'), { target: { value: 'Nháp OS' } });
    const save = screen.getByTestId<HTMLButtonElement>('catalog-save-button');
    expectSafe(!save.disabled, 'valid OS draft must be savable before cache removal');
    const requestSpy = vi.spyOn(http, 'request');
    queryClient.removeQueries({
      queryKey: ['org', 'listCatalog', 71, 'OS', { include_inactive: true }],
      exact: true,
    });
    await act(async () => {
      fireEvent.click(save);
      await Promise.resolve();
    });
    expectSafe(
      putCount === 0 && !requestSpy.mock.calls.some(([method]) => method === 'PUT'),
      'missing current group source must prevent every PUT',
    );
    expectSafe(
      getRowFieldInput('id:20', 'label_vi').value === 'Nháp OS',
      'blocked save must keep the edited OS draft',
    );
  });

  it('09-14 [09-S2 & 09-S3 Sol 4]: switching A -> B and A -> B -> A ignores old PUT callbacks and invalidates K7', async () => {
    mockDesktop(true);
    let osGetCount = 0;
    let putCount = 0;
    const put1Arrived = createDeferred<void>();
    const put1Deferred = createDeferred<Response>();
    const put2Arrived = createDeferred<void>();
    const put2Deferred = createDeferred<Response>();
    const bgGetDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/catalog/OS', () => {
        osGetCount += 1;
        if (osGetCount === 1) {
          return HttpResponse.json(SAMPLE_OS_ITEMS);
        }
        if (osGetCount === 2) {
          return bgGetDeferred.promise;
        }
        return HttpResponse.json(SAMPLE_OS_ITEMS);
      }),
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        if (putCount === 1) {
          put1Arrived.resolve();
          return put1Deferred.promise;
        }
        put2Arrived.resolve();
        return put2Deferred.promise;
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:20"]') !== null, 'OS loaded');
    });

    // Seed K7 caches including both include_inactive variants of an inactive group, equipment, and audit
    const seededK7 = seedK7Cache(queryClient, 71);
    const catalogActiveKey = ['org', 'listCatalog', 71, 'BRANCH_TYPE', null] as const;
    const catalogInactiveKey = [
      'org',
      'listCatalog',
      71,
      'BRANCH_TYPE',
      { include_inactive: true },
    ] as const;
    queryClient.setQueryData(catalogActiveKey, SAMPLE_GENDER_ITEMS);
    queryClient.setQueryData(catalogInactiveKey, SAMPLE_GENDER_ITEMS);

    // 09-S2: Background GET settling with different value must not overwrite user draft
    const labelInput = getRowFieldInput('id:20', 'label_vi');
    const osKey = ['org', 'listCatalog', 71, 'OS', { include_inactive: true }] as const;
    const updatedAtBefore = queryClient.getQueryState(osKey)?.dataUpdatedAt ?? 0;
    fireEvent.change(labelInput, { target: { value: 'Win 10 Nháp' } });

    void queryClient.invalidateQueries({ queryKey: osKey, exact: true });
    await act(async () => {
      bgGetDeferred.resolve(
        HttpResponse.json([
          makeItem({
            id: 20,
            group: 'OS',
            code: 'WIN10',
            label_vi: 'Server Overwrite',
            label_en: 'Windows 10',
            sort: 1,
          }),
        ]),
      );
      await Promise.resolve();
    });
    await waitFor(() => {
      const updatedAtAfter = queryClient.getQueryState(osKey)?.dataUpdatedAt ?? 0;
      const cached = queryClient.getQueryData<CatalogItemDto[]>(osKey);
      expectSafe(
        osGetCount >= 2 &&
          updatedAtAfter > updatedAtBefore &&
          cached?.[0]?.label_vi === 'Server Overwrite',
        'background GET must settle in query cache with updated server value',
      );
    });
    expectSafe(
      labelInput.value === 'Win 10 Nháp',
      'background GET must not overwrite edited catalog draft',
    );

    // 09-S2: Double submit while PUT is pending -> strictly 1 PUT
    const form = labelInput.closest('form');
    expectSafe(form instanceof HTMLFormElement, 'catalog inputs must sit inside a form');
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);
    await put1Arrived.promise;
    expectSafe(putCount === 1, 'repeated submit while pending must issue exactly one PUT');

    // 09-S3 (Sol 4): Switch group from OS -> GENDER while PUT(OS) is STILL pending!
    await selectCatalogGroup(i18n.t('settings:catalog.groups.GENDER'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:10"]') !== null,
        'GENDER must load while OS PUT is still pending',
      );
    });

    const equipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const auditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });
    const unrelatedKeys = seededK7.filter((k) => k[0] !== 'equipment' && k[0] !== 'audit');

    // Resolve PUT(OS) while user is on GENDER -> GENDER stays intact and K7 prefixes invalidate
    await act(async () => {
      put1Deferred.resolve(
        HttpResponse.json([
          makeItem({
            id: 20,
            group: 'OS',
            code: 'WIN10',
            label_vi: 'OS Stale Payload',
            label_en: 'Windows 10',
            sort: 1,
          }),
        ]),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expectK7Invalidated(
        queryClient,
        [catalogActiveKey, catalogInactiveKey, equipmentKey, auditKey],
        'catalog PUT resolving after group switch must invalidate listCatalog, equipment, and audit',
      );
    });
    expectK7Untouched(
      queryClient,
      unrelatedKeys,
      'catalog PUT must not invalidate unrelated K7 caches',
    );
    expectSafe(
      document.querySelector('[data-catalog-row="id:10"]') !== null &&
        document.querySelector('[data-catalog-row="id:20"]') === null,
      'PUT(OS) resolving after switching to GENDER must never overwrite GENDER table',
    );

    // A -> B -> A selection generation guard while PUT #2 (OS) is pending
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:20"]') !== null,
        'OS must load again for A -> B -> A test',
      );
    });
    fireEvent.change(getRowFieldInput('id:20', 'label_vi'), { target: { value: 'OS Round 2' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));
    await put2Arrived.promise;

    await selectCatalogGroup(i18n.t('settings:catalog.groups.GENDER'));
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:10"]') !== null, 'switched to B');
    });
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
    expectCatalogLoading();

    act(() => {
      put2Deferred.resolve(
        HttpResponse.json([
          makeItem({
            id: 20,
            group: 'OS',
            code: 'WIN10',
            label_vi: 'Old Seq 1 Response',
            label_en: 'Windows 10',
            sort: 1,
          }),
        ]),
      );
    });
    await waitFor(() => {
      expectSafe(
        putCount === 2 &&
          queryClient.isMutating() === 0 &&
          queryClient.getQueryState(osKey)?.fetchStatus === 'idle' &&
          document.querySelector('[data-catalog-row="id:20"]') !== null,
        'second PUT and the new selection GET must finish before inspecting the draft',
      );
    });
    expectSafe(
      getRowFieldInput('id:20', 'label_vi').value === 'Windows 10' &&
        screen.queryByText(i18n.t('settings:catalog.saved')) === null,
      'old selection success must not populate the new OS draft or show a saved banner',
    );
    fireEvent.change(getRowFieldInput('id:20', 'label_vi'), { target: { value: 'Fresh Seq 3' } });
    expectSafe(
      getRowFieldInput('id:20', 'label_vi').value === 'Fresh Seq 3',
      'new selection must allow a fresh edit',
    );
  });

  for (const firstStatus of [200, 500]) {
    it(`09-S3: returning to OS waits for PUT ${firstStatus} and a fresh GET before editing again`, async () => {
      mockDesktop();
      const firstPut = createDeferred<void>();
      const refresh = createDeferred<void>();
      const backgroundStarted = createDeferred<void>();
      const background = createDeferred<void>();
      const bodies: UpsertCatalogInput[] = [];
      let stored = SAMPLE_OS_ITEMS[0]!;
      let settled = false;
      let refreshStarted = false;
      let lastRead: CatalogItemDto | undefined;
      const osKey = ['org', 'listCatalog', 71, 'OS', { include_inactive: true }] as const;
      const expectedVi = firstStatus === 200 ? 'Nhãn mới' : 'Nhãn từ máy chủ';

      server.use(
        mswHttp.get('*/api/v1/catalog/OS', async () => {
          const snapshot = stored;
          if (!settled && bodies.length === 1 && firstStatus === 500) {
            backgroundStarted.resolve();
            await background.promise;
            return HttpResponse.json([snapshot]);
          }
          if (settled && bodies.length === 1) {
            refreshStarted = true;
            await refresh.promise;
          }
          lastRead = snapshot;
          return HttpResponse.json([snapshot]);
        }),
        ...defaultHandlers(),
        mswHttp.put('*/api/v1/catalog/OS', async ({ request }) => {
          const body = (await request.json()) as UpsertCatalogInput;
          bodies.push(body);
          if (bodies.length === 1) {
            await firstPut.promise;
            settled = true;
            if (firstStatus === 500) {
              stored = { ...stored, label_vi: 'Nhãn từ máy chủ' };
              return HttpResponse.json(
                { code: 'INTERNAL_ERROR', message: 'fail' },
                { status: 500 },
              );
            }
          }
          stored = { ...stored, ...body.items[0] };
          return HttpResponse.json([stored]);
        }),
      );

      renderCatalogApp();
      await waitFor(() => getRowElement('id:1'));
      await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
      await waitFor(() => getRowElement('id:20'));
      fireEvent.change(getRowFieldInput('id:20', 'label_vi'), { target: { value: 'Nhãn mới' } });
      fireEvent.click(screen.getByTestId('catalog-save-button'));
      await waitFor(() => {
        expectSafe(
          bodies.length === 1 && bodies[0]?.items[0]?.label_vi === 'Nhãn mới',
          'first OS PUT must submit the Vietnamese edit',
        );
      });
      await selectCatalogGroup(i18n.t('settings:catalog.groups.GENDER'));
      await waitFor(() => getRowElement('id:10'));
      if (firstStatus === 500) {
        // Another reader can still have the same K7 key in flight while OS is off screen.
        void queryClient.refetchQueries({ queryKey: osKey, exact: true, type: 'all' });
        await backgroundStarted.promise;
      }
      await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));
      expectCatalogLoading();
      expectSafe(
        queryClient.getQueryState(osKey)?.fetchStatus === 'idle',
        'OS must defer its GET while the previous PUT is pending',
      );

      background.resolve();
      firstPut.resolve();
      await waitFor(() => {
        expectSafe(
          refreshStarted && queryClient.isMutating() === 0,
          'OS must start a fresh GET once its previous mutation settles',
        );
      });
      expectCatalogLoading();
      expectSafe(
        document.querySelector('[data-testid="catalog-save-error"]') === null,
        'the previous selection must not publish its error',
      );
      refresh.resolve();
      await waitFor(() => {
        expectSafe(
          getRowFieldInput('id:20', 'label_vi').value === expectedVi,
          'new OS draft must come from the post-mutation GET',
        );
      });
      fireEvent.change(getRowFieldInput('id:20', 'label_en'), { target: { value: 'New English' } });
      fireEvent.click(screen.getByTestId('catalog-save-button'));
      await waitFor(() => {
        const second = bodies[1]?.items;
        expectSafe(
          bodies.length === 2 &&
            second?.length === 1 &&
            second[0]?.code === 'WIN10' &&
            second[0].label_vi === expectedVi &&
            second[0].label_en === 'New English',
          'second OS PUT must retain the refreshed Vietnamese label and the English edit',
        );
        const cached = queryClient.getQueryData<CatalogItemDto[]>(osKey)?.[0];
        expectSafe(
          queryClient.isMutating() === 0 &&
            lastRead?.label_vi === expectedVi &&
            lastRead.label_en === 'New English' &&
            cached?.label_vi === expectedVi &&
            cached.label_en === 'New English',
          'final OS GET must persist both labels in the cache',
        );
      });
    });
  }

  it('09-14 [09-S3 Sol 4]: PUT completing after leaving screen in same scope invalidates K7 caches and re-entry triggers fresh GET', async () => {
    mockDesktop(true);
    let statusGetCount = 0;
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_STATUS', () => {
        statusGetCount += 1;
        return HttpResponse.json([
          makeItem({
            id: 1,
            group: 'EQUIPMENT_STATUS',
            code: 'IN_USE',
            label_vi: statusGetCount === 1 ? 'Đang dùng' : 'Đang hoạt động mới',
            label_en: 'In use',
            sort: 1,
          }),
        ]);
      }),
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/EQUIPMENT_STATUS', () => putDeferred.promise),
    );

    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <SessionProvider>
              <CatalogPage />
            </SessionProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    seedK7Cache(queryClient, 71);
    const otherCatalogKey = ['org', 'listCatalog', 71, 'OS', null] as const;
    queryClient.setQueryData(otherCatalogKey, SAMPLE_OS_ITEMS);
    const equipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const auditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });

    fireEvent.change(getRowFieldInput('id:1', 'label_vi'), { target: { value: 'Đang hoạt động' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));

    // Unmount CatalogPage while PUT is still pending in same scope
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <SessionProvider>
              <div data-testid="left-catalog-screen" />
            </SessionProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json([
          makeItem({
            id: 1,
            group: 'EQUIPMENT_STATUS',
            code: 'IN_USE',
            label_vi: 'Đang hoạt động mới',
            label_en: 'In use',
            sort: 1,
          }),
        ]),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expectK7Invalidated(
        queryClient,
        [otherCatalogKey, equipmentKey, auditKey],
        'off-screen catalog PUT success must invalidate listCatalog, equipment, and audit',
      );
    });

    // Re-enter CatalogPage in the same scope -> triggers fresh GET and renders updated server label
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <SessionProvider>
              <CatalogPage />
            </SessionProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expectSafe(
        statusGetCount === 2 &&
          document.querySelector('[data-catalog-row="id:1"]') !== null &&
          getRowFieldInput('id:1', 'label_vi').value === 'Đang hoạt động mới',
        're-entering CatalogPage after off-screen PUT must issue fresh GET and display updated label',
      );
    });
  });

  it('09-14 [09-S3 Sol 4]: distinguishes saved status from post-save GET reload failure on CatalogPage and retries GET without repeating PUT', async () => {
    mockDesktop(true);
    let getCount = 0;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_STATUS', () => {
        getCount += 1;
        if (getCount === 2) {
          return HttpResponse.json(
            { code: 'INTERNAL_ERROR', message: 'reload fail' },
            { status: 500 },
          );
        }
        return HttpResponse.json([
          makeItem({
            id: 1,
            group: 'EQUIPMENT_STATUS',
            code: 'IN_USE',
            label_vi: getCount === 1 ? 'Đang dùng' : 'Đang dùng mới',
            label_en: 'In use',
            sort: 1,
          }),
        ]);
      }),
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/EQUIPMENT_STATUS', () => {
        putCount += 1;
        return HttpResponse.json([
          makeItem({
            id: 1,
            group: 'EQUIPMENT_STATUS',
            code: 'IN_USE',
            label_vi: 'Đang dùng mới',
            label_en: 'In use',
            sort: 1,
          }),
        ]);
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    fireEvent.change(getRowFieldInput('id:1', 'label_vi'), { target: { value: 'Đang dùng mới' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('status') !== null &&
          document.querySelector('[data-testid="catalog-reload-error"]') !== null,
        'both saved banner and catalog reload error must appear when post-save GET fails',
      );
    });
    expectSafe(putCount === 1, 'failed post-save catalog GET must not repeat PUT');

    const retryBtn = document.querySelector('[data-testid="catalog-reload-error"] button');
    expectSafe(retryBtn instanceof HTMLButtonElement, 'catalog reload error must offer retry');
    fireEvent.click(retryBtn as HTMLButtonElement);

    await waitFor(() => {
      expectSafe(
        getCount === 3 && document.querySelector('[data-testid="catalog-reload-error"]') === null,
        'retry must refetch catalog GET and clear reload error on success',
      );
    });
    expectSafe(putCount === 1, 'retrying catalog GET must never resend PUT');
  });

  it('09-14 [Sol 2 pre-HTTP]: queued upsertCatalog with old expectedScope sends 0 PUT after scope change for same userId', async () => {
    let allowAudit = true;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 71,
            permissions: allowAudit ? ['catalog.manage', 'audit.view'] : ['catalog.manage'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        return HttpResponse.json(SAMPLE_OS_ITEMS);
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpsertCatalog();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('catalog.manage'),
        'session must authenticate with catalog.manage before capturing scope',
      );
    });

    const staleExpectedScope = result.current.session.getScopeGeneration();
    const staleMutateAsync = result.current.mutation.mutateAsync;

    allowAudit = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    const { session } = result.current;
    expectSafe(
      session.me?.id === 71 &&
        session.getScopeGeneration() > staleExpectedScope &&
        session.can('catalog.manage') &&
        !session.isRevalidating &&
        !session.isLoggingOut,
      'scope must advance while the same user remains authorized to write',
    );
    const outcome = await staleMutateAsync({
      group: 'OS',
      input: {
        items: [
          {
            code: 'WIN11',
            parent_code: null,
            label_vi: 'Windows 11',
            label_en: 'Windows 11',
            sort: 2,
            active: true,
          },
        ],
      },
      expectedScope: staleExpectedScope,
    });

    expectSafe(putCount === 0, 'stale scope guard must block catalog PUT before HTTP is sent');
    expectSafe(
      outcome.status === 'stale',
      'queued catalog mutation released after scope change must return stale',
    );
  });

  it('09-14 [Sol 2 late success]: revoking catalog.manage for same userId after PUT arrives discards 200 without touching new scope cache', async () => {
    let allowCatalog = true;
    const putArrived = createDeferred<void>();
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 71,
            permissions: allowCatalog ? ['catalog.manage', 'audit.view'] : ['audit.view'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putArrived.resolve();
        return putDeferred.promise;
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpsertCatalog();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('catalog.manage'),
        'session must authenticate with catalog.manage before PUT starts',
      );
    });

    const scopeBefore = result.current.session.scopeSeq;
    const expectedScope = result.current.session.getScopeGeneration();
    let outcome: unknown = null;
    const pendingPut = result.current.mutation
      .mutateAsync({
        group: 'OS',
        input: {
          items: [
            {
              code: 'WIN11',
              parent_code: null,
              label_vi: 'Windows 11',
              label_en: 'Windows 11',
              sort: 2,
              active: true,
            },
          ],
        },
        expectedScope,
      })
      .then((res) => {
        outcome = res;
      });

    await putArrived.promise;

    allowCatalog = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    await waitFor(() => {
      expectSafe(
        result.current.session.scopeSeq > scopeBefore &&
          !result.current.session.can('catalog.manage'),
        'revoking catalog.manage for same userId must increment scopeSeq',
      );
    });

    const newCatalogKey = ['org', 'listCatalog', 71, 'OS', null] as const;
    const adminKey = ['org', 'listCatalog', 71, 'OS', { include_inactive: true }] as const;
    const newEquipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const newAuditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });
    const freshItems = SAMPLE_OS_ITEMS.map((item) => ({ ...item, label_vi: 'Phiên mới' }));
    queryClient.setQueryData(newCatalogKey, freshItems);
    queryClient.setQueryData(adminKey, freshItems);
    queryClient.setQueryData(newEquipmentKey, { seeded: true });
    queryClient.setQueryData(newAuditKey, { seeded: true });
    const freshEquipment = queryClient.getQueryData(newEquipmentKey);
    const freshAudit = queryClient.getQueryData(newAuditKey);
    const cancel = vi.spyOn(queryClient, 'cancelQueries');

    await act(async () => {
      putDeferred.resolve(HttpResponse.json(SAMPLE_OS_ITEMS));
      await pendingPut;
    });

    expectSafe(
      typeof outcome === 'object' &&
        outcome !== null &&
        'status' in outcome &&
        (outcome as { status: string }).status === 'stale',
      'stale catalog PUT resolving 200 after scope change must return stale',
    );
    expectSafe(cancel.mock.calls.length === 0, 'late PUT must not cancel new scope reads');
    expectSafe(
      queryClient.getQueryData(adminKey) === freshItems &&
        queryClient.getQueryData(newCatalogKey) === freshItems &&
        queryClient.getQueryData(newEquipmentKey) === freshEquipment &&
        queryClient.getQueryData(newAuditKey) === freshAudit,
      'late catalog response must preserve new catalog, equipment and audit data',
    );
    expectK7Untouched(
      queryClient,
      [adminKey, newCatalogKey, newEquipmentKey, newAuditKey],
      'stale catalog PUT 200 from revoked scope must not touch new scope cache',
    );
  });

  it('09-14 [Sol 2 late error]: revoking catalog.manage for same userId after PUT arrives discards 500 error without throwing or touching new scope cache', async () => {
    let allowCatalog = true;
    const putArrived = createDeferred<void>();
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 71,
            permissions: allowCatalog ? ['catalog.manage', 'audit.view'] : ['audit.view'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putArrived.resolve();
        return putDeferred.promise;
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpsertCatalog();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('catalog.manage'),
        'session must authenticate with catalog.manage before PUT starts',
      );
    });

    const scopeBefore = result.current.session.scopeSeq;
    const expectedScope = result.current.session.getScopeGeneration();
    let outcome: unknown = null;
    const pendingPut = result.current.mutation
      .mutateAsync({
        group: 'OS',
        input: {
          items: [
            {
              code: 'WIN11',
              parent_code: null,
              label_vi: 'Windows 11',
              label_en: 'Windows 11',
              sort: 2,
              active: true,
            },
          ],
        },
        expectedScope,
      })
      .then((res) => {
        outcome = res;
      });

    await putArrived.promise;

    allowCatalog = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    await waitFor(() => {
      expectSafe(
        result.current.session.scopeSeq > scopeBefore &&
          !result.current.session.can('catalog.manage'),
        'revoking catalog.manage for same userId must increment scopeSeq',
      );
    });

    const newCatalogKey = ['org', 'listCatalog', 71, 'OS', null] as const;
    const adminKey = ['org', 'listCatalog', 71, 'OS', { include_inactive: true }] as const;
    const newEquipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const newAuditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });
    const freshItems = SAMPLE_OS_ITEMS.map((item) => ({ ...item, label_vi: 'Phiên mới' }));
    queryClient.setQueryData(newCatalogKey, freshItems);
    queryClient.setQueryData(adminKey, freshItems);
    queryClient.setQueryData(newEquipmentKey, { seeded: true });
    queryClient.setQueryData(newAuditKey, { seeded: true });
    const freshEquipment = queryClient.getQueryData(newEquipmentKey);
    const freshAudit = queryClient.getQueryData(newAuditKey);

    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'late fail' }, { status: 500 }),
      );
      await pendingPut;
    });

    expectSafe(
      typeof outcome === 'object' &&
        outcome !== null &&
        'status' in outcome &&
        (outcome as { status: string }).status === 'stale',
      'stale catalog PUT error after scope change must return stale without throwing',
    );
    expectSafe(
      queryClient.getQueryData(adminKey) === freshItems &&
        queryClient.getQueryData(newCatalogKey) === freshItems &&
        queryClient.getQueryData(newEquipmentKey) === freshEquipment &&
        queryClient.getQueryData(newAuditKey) === freshAudit,
      'late catalog response must preserve new catalog, equipment and audit data',
    );
    expectK7Untouched(
      queryClient,
      [adminKey, newCatalogKey, newEquipmentKey, newAuditKey],
      'stale catalog PUT 500 from revoked scope must not touch new scope cache',
    );
  });

  it('switches catalog title, group labels, columns, and full inactive parent notice between vi and en', async () => {
    mockDesktop(true);
    server.use(...defaultHandlers());

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
    await waitFor(() => {
      const notice = document.querySelector('[data-catalog-inactive-parent="id:41"]');
      expectSafe(
        notice !== null && notice.textContent === 'Dòng cũ (OLD_LINE) — đã ngừng dùng',
        'vietnamese inactive parent notice must render',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    expectSafe(
      screen.queryByRole('heading', { name: 'System catalogs' }) !== null,
      'english catalog heading must render after language switch',
    );
    const noticeEn = document.querySelector('[data-catalog-inactive-parent="id:41"]');
    expectSafe(
      noticeEn !== null && noticeEn.textContent === 'Legacy Line (OLD_LINE) — inactive',
      'english inactive parent notice must render after language switch',
    );
  });
});
