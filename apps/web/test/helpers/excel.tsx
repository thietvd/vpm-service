import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, type RenderResult } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import type { ImportErrorItem, ImportResult, Permission } from '@vpm/shared';
import { useSyncExternalStore, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { vi } from 'vitest';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import { ME_ID, NOT_HANDLED, setupCustomerTests } from './customers';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export { apiError, ME_ID, NOT_HANDLED, RAW_CANARY, settle } from './customers';

/** Kết quả chạy thử: 2 dòng đúng, ba số ghi là 0. */
export function makeImportResult(overrides: Partial<ImportResult> = {}): ImportResult {
  return {
    total_rows: 2,
    valid_rows: 2,
    imported_rows: 0,
    created: 0,
    updated: 0,
    branches_created: [],
    errors: [],
    warnings: [],
    ...overrides,
  };
}

/** Kết quả nhập thật tương ứng. */
export const makeCommitResult = (overrides: Partial<ImportResult> = {}) =>
  makeImportResult({ imported_rows: 2, created: 2, ...overrides });

export const makeErrors = (count: number): ImportErrorItem[] =>
  Array.from({ length: count }, (_, index) => ({
    row: index + 2,
    column: 'serial_no',
    code: 'CELL_MUST_BE_TEXT',
    message: '',
  }));

/** Byte tự dựng, không phải tệp xlsx thật. */
export function makeXlsxFile(name = 'tep-mau.xlsx', bytes = new Uint8Array([1, 2, 3])): File {
  return new File([bytes.slice()], name);
}

export interface CapturedImport {
  path: string;
  mode: string;
  dryRun: string;
  createMissingBranches: string | null;
  keys: string[];
  fileName: string;
  bytes: () => Promise<Uint8Array>;
  signal: AbortSignal | undefined;
}

export type ImportHandler = (request: CapturedImport) => unknown;

export interface ImportMockOptions {
  /** Trả `NOT_HANDLED` thì dùng Blob mẫu mặc định. */
  onTemplate?: (kind: string) => unknown;
}

export const TEMPLATE_BLOB = new Blob(['mau']);

function captureImport(path: string, opts: RequestOptions | undefined): CapturedImport {
  const form = opts?.body;
  if (!(form instanceof FormData)) throw new Error('Thân phải là FormData');
  const text = (key: string) => {
    const value = form.get(key);
    return typeof value === 'string' ? value : null;
  };
  const file = form.get('file');
  if (!(file instanceof File)) throw new Error('Biểu mẫu phải có tệp');
  return {
    path,
    mode: text('mode') ?? '',
    dryRun: text('dry_run') ?? '',
    createMissingBranches: text('create_missing_branches'),
    keys: [...form.keys()].sort(),
    fileName: file.name,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
    signal: opts?.signal,
  };
}

/** Không truyền `handler` thì cả hai lượt đều thành công. */
export function mockImportApi(
  handler: ImportHandler = ({ dryRun }) =>
    dryRun === 'true' ? makeImportResult() : makeCommitResult(),
  { onTemplate = () => NOT_HANDLED }: ImportMockOptions = {},
) {
  const captured: CapturedImport[] = [];
  const kinds: string[] = [];
  vi.spyOn(http, 'request').mockImplementation(
    (method: string, path: string, opts?: RequestOptions) => {
      if (method === 'POST' && path.startsWith('/equipment/import')) {
        const request = captureImport(path, opts);
        captured.push(request);
        return Promise.resolve().then(() => handler(request));
      }
      if (method === 'GET' && path === '/equipment/import/template') {
        const kind = String(opts?.query?.['kind']);
        kinds.push(kind);
        return Promise.resolve().then(() => {
          const handled = onTemplate(kind);
          return handled === NOT_HANDLED ? TEMPLATE_BLOB : handled;
        });
      }
      return Promise.reject(new Error('Yêu cầu ngoài dự kiến'));
    },
  );
  return { posts: () => captured, templates: () => kinds };
}

export function importSession(
  permissions: Permission[] = [
    'equipment.view',
    'equipment.manage',
    'customer.manage',
    'equipment.view_sensitive',
  ],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

const IMPORT_PATH = '/thiet-bi/nhap';

/** Dựng route thật của EQ-03. `leave` gỡ màn như khi sang trang khác, `comeBack` mở lại màn mới. */
export function renderImport({
  session = importSession(),
  queryClient = createTestQueryClient(),
  reactStrictMode = false,
}: {
  session?: FakeSessionController;
  queryClient?: QueryClient;
  reactStrictMode?: boolean;
} = {}): RenderResult & {
  session: FakeSessionController;
  queryClient: QueryClient;
  leave: () => void;
  comeBack: () => void;
  location: () => ReturnType<typeof useLocation>;
} {
  const Wrapper = session.createWrapper(queryClient);
  const probe: { current: ReturnType<typeof useLocation> | null } = { current: null };
  const listeners = new Set<() => void>();
  let isShown = true;
  function Probe() {
    probe.current = useLocation();
    return null;
  }
  function Screen({ component: Page }: { component: ComponentType }) {
    const isVisible = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => isShown,
    );
    // Như ProtectedShell: đổi phạm vi thì dựng lại cả cây màn.
    const { scopeSeq } = useSession();
    return isVisible ? <Page key={scopeSeq} /> : null;
  }
  const show = (next: boolean) =>
    act(() => {
      isShown = next;
      for (const listener of listeners) listener();
    });
  const view = render(
    <MemoryRouter initialEntries={[IMPORT_PATH]}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Probe />
            <Routes>
              {managementRoutes
                .filter((route) => route.path === IMPORT_PATH)
                .map((route) => (
                  <Route
                    key={route.path}
                    path={route.path}
                    element={<Screen component={route.component} />}
                  />
                ))}
              <Route path="*" element={null} />
            </Routes>
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
    { reactStrictMode },
  );
  return {
    ...view,
    session,
    queryClient,
    leave: () => show(false),
    comeBack: () => show(true),
    location: () => probe.current!,
  };
}

export function setupImportTests(): void {
  setupCustomerTests();
}

// --- Thao tác và đọc trên màn EQ-03. Thiếu phần tử thì để khẳng định của ca báo. ---

export const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]');
export function chooseFile(file: File): void {
  const input = fileInput();
  if (input !== null) fireEvent.change(input, { target: { files: [file] } });
}

export const dialogBox = () => document.querySelector<HTMLElement>('[role="dialog"]');
const labelOf = (button: HTMLElement) => button.getAttribute('aria-label') ?? button.textContent;
/** Nút trên trang, không tính nút trong hộp: hai nơi đều có nút "Nhập thật". */
export const pageButton = (name: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (button) => labelOf(button) === name && button.closest('[role="dialog"]') === null,
  );
export const dialogButton = (name: string) =>
  Array.from(dialogBox()?.querySelectorAll('button') ?? []).find(
    (button) => labelOf(button) === name,
  );
export function press(button: HTMLElement | undefined): void {
  if (button !== undefined) fireEvent.click(button);
}
export const isOpenButton = (button: HTMLButtonElement | undefined) => button?.disabled === false;

/** Ô chọn hoặc ô tích theo nhãn. */
export const choice = (label: string) =>
  Array.from(
    document.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]'),
  ).find((input) => input.labels?.[0]?.textContent === label);
/** Bấm bằng `click()` thật: như trình duyệt, ô đang khóa thì không đổi. */
export const pickChoice = (label: string) => act(() => choice(label)?.click());

export const textOf = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;
export const pageHas = (text: string) => (document.body.textContent ?? '').includes(text);
export const stage = () =>
  document.querySelector('[data-testid="import-result"]')?.getAttribute('data-stage') ?? null;

export const waitForStage = (expected: 'check' | 'commit') =>
  waitForSafe(() => stage() === expected, 'Phải có kết quả của lượt chạy');

/** Chọn tệp rồi chạy thử, chờ có kết quả. */
export async function runCheck(file = makeXlsxFile()): Promise<void> {
  chooseFile(file);
  press(pageButton('Chạy thử'));
  await waitForStage('check');
}

/** Mantine đặt tiêu điểm trễ một nhịp, nên chờ tiêu điểm vào hộp rồi mới làm tiếp. */
export async function openConfirm(): Promise<void> {
  const opener = pageButton('Nhập thật');
  opener?.focus();
  press(opener);
  await waitForSafe(
    () => dialogBox()?.contains(document.activeElement) === true,
    'Hộp xác nhận phải mở và giữ tiêu điểm',
  );
}

export function submitConfirm(): void {
  const form = dialogBox()?.querySelector('form');
  if (form) fireEvent.submit(form);
}

export async function changeLanguage(language: 'vi' | 'en'): Promise<void> {
  await act(async () => {
    await i18n.changeLanguage(language);
  });
}
