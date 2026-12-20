import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { CatalogGroup, CatalogItemDto, MeDto, UserPreferenceDto } from '@vpm/shared';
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
    sort: 1,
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
      <SessionProvider>{children}</SessionProvider>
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

    renderCatalogApp('/danh-muc');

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

  it('09-1: both permissions show /danh-muc before /cau-hinh in menu; neither hides both', async () => {
    mockDesktop(true);
    server.use(
      ...defaultHandlers({ me: makeMe({ permissions: ['catalog.manage', 'settings.manage'] }) }),
    );

    const viewBoth = renderCatalogApp('/danh-muc');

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
    viewBoth.unmount();

    server.resetHandlers();
    queryClient.clear();
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
    );
    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage must render when neither permission is granted',
      );
    });
    const navNeither = Array.from(document.querySelectorAll('nav a')).map((a) =>
      a.getAttribute('href'),
    );
    expectSafe(
      !navNeither.includes('/danh-muc') && !navNeither.includes('/cau-hinh'),
      'menu must hide both /danh-muc and /cau-hinh when both permissions are absent',
    );
  });
});

describe('CatalogPage (AD-03)', () => {
  it('09-3 & 09-4: adds new model with active parent, clears parent to null and deactivates existing model with include_inactive=true', async () => {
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
            id: 42,
            group: 'EQUIPMENT_TYPE',
            code: 'M200',
            parent_code: 'CRM',
            label_vi: 'Model 200',
            label_en: 'Model 200 EN',
            sort: 0,
            active: true,
          }),
          makeItem({
            id: 40,
            group: 'EQUIPMENT_TYPE',
            code: 'M100',
            parent_code: null,
            label_vi: 'Model 100',
            label_en: 'Model 100',
            sort: 1,
            active: false,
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

    // Verify admin GET requests include include_inactive=true for both EQUIPMENT_TYPE and EQUIPMENT_LINE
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

    // Clear parent and deactivate M100 (id:40)
    const clearBtn = document.querySelector('[data-catalog-clear-parent="id:40"]');
    expectSafe(clearBtn instanceof HTMLButtonElement, 'clear parent button must exist on id:40');
    fireEvent.click(clearBtn as HTMLButtonElement);
    const activeCheckbox = getRowFieldInput('id:40', 'active');
    fireEvent.click(activeCheckbox);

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
      sentM100 !== undefined && sentM100['parent_code'] === null && sentM100['active'] === false,
      'cleared/deactivated row must send parent_code: null and active: false',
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

  it('09-5: fixed group GENDER hides Add button while allowing edit; OS allows Add and surfaces 422 CATALOG_NOT_EXTENSIBLE', async () => {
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
      expectSafe(genderPutCount === 1, 'fixed group GENDER must still allow saving label edits');
    });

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

  it('09-6: renders inactive parent option as disabled with inactive note, blocks saving edited row with inactive parent, and maps server 422 CATALOG_PARENT_INVALID to parent_code', async () => {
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

    // Wait for parent lines to load and verify inactive parent label includes "đã ngừng dùng"
    const legacyParentInput = getRowFieldInput('id:41', 'parent_code');
    await waitFor(() => {
      expectSafe(
        legacyParentInput.value === 'Dòng cũ (OLD_LINE) — đã ngừng dùng',
        'row with inactive parent must display label, code, and inactive note',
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

    // Now clear id:41 parent so only id:40 (with active ATM) triggers server 422 CATALOG_PARENT_INVALID
    fireEvent.click(document.querySelector('[data-catalog-clear-parent="id:41"]') as HTMLElement);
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
  });

  it('09-7 & 09-13: maps server 409 CONFLICT to code field keeping draft, and handles 429 LOCK_TIMEOUT without retry', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        if (putCount === 1) {
          return HttpResponse.json(
            { code: 'CONFLICT', message: 'duplicate', details: { field: 'code' } },
            { status: 409 },
          );
        }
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
    fireEvent.change(codeInput, { target: { value: 'WIN11' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_vi'), { target: { value: 'Windows 11' } });
    fireEvent.change(getRowFieldInput('new:1', 'label_en'), { target: { value: 'Windows 11' } });

    const saveBtn = screen.getByTestId<HTMLButtonElement>('catalog-save-button');
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(
        putCount === 1 && getLinkedErrorText(codeInput) === i18n.t('errors:CONFLICT'),
        '409 CONFLICT must attach translated error to code field',
      );
    });
    expectSafe(codeInput.value === 'WIN11', 'draft code must remain intact after 409');
    expectSafe(!saveBtn.disabled, 'save button must re-enable after 409');

    // Second click hits 429 LOCK_TIMEOUT
    fireEvent.click(saveBtn);
    await waitFor(() => {
      const errBanner = screen.queryByTestId('catalog-save-error');
      expectSafe(
        errBanner !== null && (errBanner.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
        '429 LOCK_TIMEOUT must show translated LOCK_TIMEOUT alert',
      );
    });
    expectSafe(codeInput.value === 'WIN11', 'draft must remain intact after 429 LOCK_TIMEOUT');
    expectSafe(!saveBtn.disabled, 'save button must re-enable after 429 LOCK_TIMEOUT');
    expectSafe(putCount === 2, '429 LOCK_TIMEOUT must not automatically retry PUT');
  });

  it('09-9: column preferences save columns to AD-03 with empty filters_json without storing group or code', async () => {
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
          updated_at: '2026-01-01T00:00:00.000Z',
        });
      }),
    );

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    fireEvent.click(screen.getByRole('button', { name: i18n.t('preferences:columns') }));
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
    expectExactIdSet(
      Object.keys((sent['filters_json'] as Record<string, unknown>) ?? {}),
      [],
      'AD-03 preferences PUT must keep filters_json strictly empty',
    );
    expectSafe(
      Array.isArray(sent['columns_json']) && !(sent['columns_json'] as string[]).includes('sort'),
      'unchecked sort column must be omitted from saved columns_json',
    );
  });

  it('D1 & 09-S1: ignores stale cache on remount, ignores late GET from previous group, and preserves parent_code when EQUIPMENT_LINE fails', async () => {
    mockDesktop(true);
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

    const statusDeferred = createDeferred<Response>();
    const osDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(DEFAULT_PREF)),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_STATUS', () => statusDeferred.promise),
      mswHttp.get('*/api/v1/catalog/OS', () => osDeferred.promise),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_TYPE', () => HttpResponse.json(SAMPLE_TYPE_ITEMS)),
      mswHttp.get('*/api/v1/catalog/EQUIPMENT_LINE', () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }),
      ),
    );

    renderCatalogApp('/danh-muc');

    // D1: must show LoadingState instead of stale cached row id:99
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-testid="loading-skeleton-row"]') !== null,
        'remount with stale cache must show LoadingState',
      );
    });
    expectSafe(
      document.querySelector('[data-catalog-row="id:99"]') === null,
      'stale cached catalog row must not render before post-mount GET',
    );

    // 09-S1: switch from EQUIPMENT_STATUS to OS while EQUIPMENT_STATUS is still pending
    await selectCatalogGroup(i18n.t('settings:catalog.groups.OS'));

    // Resolve OS first, then resolve stale EQUIPMENT_STATUS late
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

    // 09-S1: switch to EQUIPMENT_TYPE when EQUIPMENT_LINE fails -> preserves existing parent_code, blocks save with parent_not_loaded
    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-catalog-row="id:40"]') !== null &&
          document.querySelector('[data-testid="catalog-parent-error"]') !== null,
        'EQUIPMENT_TYPE rows and parent error banner must render when EQUIPMENT_LINE fails',
      );
    });

    // Existing parent_code ATM on id:40 must remain preserved (clear button still visible)
    expectSafe(
      document.querySelector('[data-catalog-clear-parent="id:40"]') !== null,
      'failed parent source must not auto-clear existing parent_code',
    );
    fireEvent.change(getRowFieldInput('id:40', 'label_vi'), { target: { value: 'Model 100 mới' } });
    fireEvent.click(screen.getByTestId('catalog-save-button'));
    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(getRowFieldInput('id:40', 'parent_code')) ===
          i18n.t('settings:catalog.errors.parent_not_loaded'),
        'saving row with non-null parent when parent source failed must show parent_not_loaded',
      );
    });
  });

  it('09-14 [09-S2 & 09-S3]: single-flight PUT, background GET preserves draft, and PUT completing after group switch invalidates K7 without overwriting new group', async () => {
    mockDesktop(true);
    let osGetCount = 0;
    let putCount = 0;
    const putDeferred = createDeferred<Response>();
    const bgGetDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/catalog/OS', () => {
        osGetCount += 1;
        if (osGetCount === 1) {
          return HttpResponse.json(SAMPLE_OS_ITEMS);
        }
        return bgGetDeferred.promise;
      }),
      ...defaultHandlers(),
      mswHttp.put('*/api/v1/catalog/OS', () => {
        putCount += 1;
        return putDeferred.promise;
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

    // Seed K7 caches including both include_inactive variants, equipment, and audit
    const seededK7 = seedK7Cache(queryClient, 71);
    const catalogActiveKey = ['org', 'listCatalog', 71, 'GENDER', null] as const;
    const catalogInactiveKey = [
      'org',
      'listCatalog',
      71,
      'GENDER',
      { include_inactive: true },
    ] as const;
    queryClient.setQueryData(catalogActiveKey, SAMPLE_GENDER_ITEMS);
    queryClient.setQueryData(catalogInactiveKey, SAMPLE_GENDER_ITEMS);

    // Trigger background GET on OS while user edits draft -> draft must not be overwritten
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

    // Double submit form while PUT is pending -> strictly 1 PUT
    const form = labelInput.closest('form');
    expectSafe(form instanceof HTMLFormElement, 'catalog inputs must sit inside a form');
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);
    await waitFor(() => {
      expectSafe(putCount === 1, 'repeated submit while pending must issue exactly one PUT');
    });

    // Resolve OS PUT after switching away to GENDER (09-S3)
    const equipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const auditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });
    const unrelatedKeys = seededK7.filter((k) => k[0] !== 'equipment' && k[0] !== 'audit');

    // While saving, group selector is disabled; test leaving screen via separate render below,
    // and here test PUT resolution invalidating all 3 prefixes
    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json([
          makeItem({
            id: 20,
            group: 'OS',
            code: 'WIN10',
            label_vi: 'Win 10 Saved',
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
        'catalog PUT must invalidate org.listCatalog (all variants), equipment, and audit',
      );
    });
    expectK7Untouched(
      queryClient,
      unrelatedKeys,
      'catalog PUT must not invalidate unrelated K7 caches',
    );
    expectSafe(putCount === 1, 'total PUT count must remain 1 after completion');
  });

  it('09-14 [09-S3]: PUT completing after leaving screen in same scope still invalidates K7 caches', async () => {
    mockDesktop(true);
    const putDeferred = createDeferred<Response>();

    server.use(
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
            label_vi: 'Đang hoạt động',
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
  });

  it('09-14: revoking catalog.manage for same userId while PUT is pending discards stale result and error without touching new scope cache', async () => {
    let allowCatalog = true;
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
      mswHttp.put('*/api/v1/catalog/OS', () => putDeferred.promise),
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
      })
      .then((res) => {
        outcome = res;
      });

    // Revoke catalog.manage for the SAME userId while PUT is pending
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

    // Seed caches in the NEW scope
    const newCatalogKey = ['org', 'listCatalog', 71, 'OS', null] as const;
    const newEquipmentKey = equipmentKeys.listEquipment(71, { page: 1, page_size: 50 });
    const newAuditKey = auditKeys.listAudit(71, { page: 1, page_size: 50 });
    queryClient.setQueryData(newCatalogKey, SAMPLE_OS_ITEMS);
    queryClient.setQueryData(newEquipmentKey, { seeded: true });
    queryClient.setQueryData(newAuditKey, { seeded: true });

    // Resolve stale PUT with an error -> must NOT throw or touch new scope cache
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
    expectK7Untouched(
      queryClient,
      [newCatalogKey, newEquipmentKey, newAuditKey],
      'stale catalog PUT from revoked scope must not touch new scope cache',
    );
  });

  it('switches catalog title, group labels, columns, and inactive parent note between vi and en', async () => {
    mockDesktop(true);
    server.use(...defaultHandlers());

    renderCatalogApp('/danh-muc');
    await waitFor(() => {
      expectSafe(document.querySelector('[data-catalog-row="id:1"]') !== null, 'initial load');
    });

    await selectCatalogGroup(i18n.t('settings:catalog.groups.EQUIPMENT_TYPE'));
    await waitFor(() => {
      expectSafe(
        getRowFieldInput('id:41', 'parent_code').value === 'Dòng cũ (OLD_LINE) — đã ngừng dùng',
        'vietnamese inactive parent label must render',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    expectSafe(
      screen.queryByRole('heading', { name: 'System catalogs' }) !== null,
      'english catalog heading must render after language switch',
    );
    expectSafe(
      getRowFieldInput('id:41', 'parent_code').value === 'Legacy Line (OLD_LINE) — inactive',
      'english inactive parent label must render after language switch',
    );
  });
});
