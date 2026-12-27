import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import {
  EMAIL_TEMPLATE_COLUMN_KEYS,
  type EmailTemplateDto,
  type Permission,
  type UpdateEmailTemplateInput,
} from '@vpm/shared';
import { useEffect, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import {
  advanceClock,
  apiError,
  canonicalJson,
  NOT_HANDLED,
  refetchInBackground,
  settle,
  type Captured,
  type CustomerHandler,
} from './customers';
import { createDeferred } from './deferred';
import { buttons, control } from './equipment';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export { apiError, pageShows, settle, setupCustomerTests as setupTemplateTests } from './customers';
export { buttons, control, describedBy, typeText } from './equipment';

export const ME_ID = 5;
export const TEMPLATE_ID = 7;
export const TEMPLATE_PATH = `/emails/templates/${TEMPLATE_ID}`;
export const TEMPLATE_KEY = ['emailTemplates', 'detail', ME_ID, TEMPLATE_ID] as const;
export const SENDER_ONE = 'canh.bao.1@example.com';
export const SENDER_TWO = 'canh.bao.2@example.com';

type Definition = EmailTemplateDto['definition'];

const FIELDS: Definition['fields'] = {
  terminal_no: { source: 'html_table', column: 'Cột Mã Máy', regex: '^(\\d{8})$', group: 1 },
  reference_no: { source: 'html_table', column: 'Cột Sự Cố', regex: '(INC\\d+)', group: 1 },
  atm_name: { source: 'html_table', column: 'Cột Tên Máy' },
  fault_start_time: {
    source: 'html_table',
    column: 'Cột Giờ Lỗi',
    format: 'dd-MMM-yyyy HH:mm:ss',
    timezone: '+07:00',
  },
  fault_description: { source: 'html_table', column: 'Cột Mô Tả', keep_raw: true },
  tower: {
    source: 'html_table',
    column: 'Cột Tháp',
    parse: 'first_word_left_right',
    rest_to: 'tower_note',
    fallback: { source: 'derived', rule: 'tower_v1', flag: 'tower_inferred' },
  },
  contacts: {
    source: 'html_table',
    column: 'Cột Liên Hệ',
    split_lines: true,
    line_format: 'Tên - SĐT - email',
  },
  address: { source: 'html_table', column: 'Cột Địa Chỉ' },
  step: {
    source: 'html_table',
    column: 'Cột Bước',
    parse: 'last_nonempty_line',
    raw_to: 'tms_step_raw',
    allowed: ['Assigned'],
  },
};

export function makeTemplate({
  sender = [SENDER_ONE, SENDER_TWO],
  ...overrides
}: Partial<EmailTemplateDto> & { sender?: string[] } = {}): EmailTemplateDto {
  return {
    id: TEMPLATE_ID,
    customer: { id: 20, name: 'Khách Hai Mươi' },
    code: 'mau-thu',
    name: 'Mẫu thử',
    mode: 'CHAY_THU',
    version: 3,
    definition: {
      condition: { sender, subject_hint_regex: '\\bMAUTHU\\b' },
      fields: FIELDS,
      options: { require_dmarc_pass: true, repeat_window_hours: 24 },
      defaults: {
        ticket_type: 'Corrective Maintenance',
        fault_level: 'Normal',
        status: 'NEW',
        source: 'EMAIL',
      },
    },
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

/** Thân PUT khi không sửa gì, viết thẳng để không dựa vào mã của màn. */
export const UNCHANGED_INPUT: UpdateEmailTemplateInput = {
  base_version: 3,
  name: 'Mẫu thử',
  senders: [SENDER_ONE, SENDER_TWO],
  columns: {
    terminal_no: 'Cột Mã Máy',
    atm_name: 'Cột Tên Máy',
    reference_no: 'Cột Sự Cố',
    contacts: 'Cột Liên Hệ',
    step: 'Cột Bước',
    fault_start_time: 'Cột Giờ Lỗi',
    fault_description: 'Cột Mô Tả',
    tower: 'Cột Tháp',
    address: 'Cột Địa Chỉ',
  },
  require_dmarc_pass: true,
  repeat_window_hours: 24,
};

function applyUpdate(
  current: EmailTemplateDto,
  { name, senders, columns, ...options }: Omit<UpdateEmailTemplateInput, 'base_version'>,
): EmailTemplateDto {
  const { definition } = current;
  const fields = Object.fromEntries(
    EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => [
      key,
      { ...definition.fields[key], column: columns[key] },
    ]),
  ) as unknown as Definition['fields'];
  return {
    ...current,
    name,
    definition: {
      ...definition,
      condition: { ...definition.condition, sender: senders },
      fields,
      options,
    },
  };
}

export interface TemplateMockOptions {
  templates?: EmailTemplateDto[];
  queued?: number;
  handler?: CustomerHandler;
}

/** Làm như máy chủ: lệch phiên bản thì 409, có đổi thật mới tăng phiên bản. */
export function mockTemplateApi({
  templates: initial = [makeTemplate()],
  queued = 4,
  handler,
}: TemplateMockOptions = {}) {
  const store = new Map(initial.map((item) => [item.id, item]));
  const requests: Captured[] = [];

  const save = (current: EmailTemplateDto, next: EmailTemplateDto): EmailTemplateDto => {
    if (canonicalJson(next) === canonicalJson(current)) return current;
    const saved = { ...next, version: current.version + 1 };
    store.set(current.id, saved);
    return saved;
  };

  const serve = ({ method, path, body }: Captured): unknown => {
    if (method === 'GET' && path === '/emails/templates') return [...store.values()];
    const [, id, action] = /^\/emails\/templates\/(\d+)(?:\/(\w+))?$/.exec(path) ?? [];
    const current = store.get(Number(id));
    if (current === undefined) throw apiError(404, 'NOT_FOUND');
    if (method === 'GET') return current;
    if (action === 'reprocess') return { queued };
    const { base_version: baseVersion, ...rest } = body;
    if (baseVersion !== current.version) {
      throw apiError(409, 'STALE_VERSION', { current_version: current.version });
    }
    return save(
      current,
      action === 'mode'
        ? { ...current, mode: rest['mode'] as EmailTemplateDto['mode'] }
        : applyUpdate(current, rest as unknown as Omit<UpdateEmailTemplateInput, 'base_version'>),
    );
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
    gets: (path = TEMPLATE_PATH) =>
      requests.filter((item) => item.method === 'GET' && item.path === path),
    writes: () => requests.filter((item) => item.method !== 'GET'),
    /** Người khác vừa lưu ở nơi khác. Không đụng cache của màn. */
    editElsewhere: (patch: Partial<EmailTemplateDto>) => {
      const current = store.get(TEMPLATE_ID)!;
      save(current, { ...current, ...patch });
    },
  };
}

type Mode = 'serve' | 'hold' | Error;

/** Máy chủ giả điều khiển được: trả lời, giữ lại hay báo lỗi. */
function createGate() {
  const state = {
    get: 'serve' as Mode,
    /** Áp cho GET kể từ lúc nhận lệnh ghi. */
    getAfterWrite: null as Mode | null,
    write: 'serve' as Mode,
    heldGet: createDeferred<void>(),
    heldWrite: createDeferred<void>(),
  };
  const handler: CustomerHandler = ({ method }, serve) => {
    if (method === 'GET') {
      if (state.get instanceof Error) throw state.get;
      return state.get === 'hold' ? state.heldGet.promise.then(serve) : NOT_HANDLED;
    }
    if (state.getAfterWrite !== null) state.get = state.getAfterWrite;
    if (state.write instanceof Error) throw state.write;
    return state.write === 'hold' ? state.heldWrite.promise.then(serve) : NOT_HANDLED;
  };
  return { state, handler };
}

export function templateSession(
  permissions: Permission[] = ['email_template.manage'],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

interface RouterProbe {
  pathname: string;
  navigate: (to: string) => void;
}

const BlankPage = () => null;

/** Dựng hai route thật của màn mẫu và một trang trống `/tai-khoan`. Không có lớp chặn quyền của khung. */
export function renderTemplates(
  path: string,
  {
    session = templateSession(),
    queryClient = createTestQueryClient(),
  }: { session?: FakeSessionController; queryClient?: QueryClient } = {},
) {
  const Wrapper = session.createWrapper(queryClient);
  let probe: RouterProbe | null = null;
  function Probe() {
    const { pathname } = useLocation();
    const navigate = useNavigate();
    useEffect(() => {
      probe = { pathname, navigate: (to) => void navigate(to) };
    }, [pathname, navigate]);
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
                .filter((route) => route.path.startsWith('/mau-email'))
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

// --- Màn chi tiết ---

export const NAME = 'Tên mẫu';
export const HOURS = 'Khoảng tính cảnh báo lặp (giờ)';
export const SAVE = 'Lưu mẫu';
export const CHANGE_MODE = 'Đổi chế độ';
export const RERUN = 'Chạy lại thư';
export const DRAFT_NAME = 'Mẫu đang sửa';
export const CONFLICT_TEXT = 'Dữ liệu này vừa được thay đổi ở nơi khác';

/** Nút của trang, không tính nút trong hộp đang mở. */
export const pageButton = (name: string): HTMLButtonElement | undefined =>
  buttons(name).find((button) => button.closest('[role="dialog"]') === null);
export const isFormShown = () => screen.queryByTestId('template-columns') !== null;
export const senderInput = (index: number) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="Địa chỉ người gửi ${index}"]`)!;
export const senderCount = () =>
  document.querySelectorAll('input[aria-label^="Địa chỉ người gửi "]').length;
export const typeSender = (index: number, value: string) =>
  fireEvent.change(senderInput(index), { target: { value } });
/** Chữ lỗi gắn với đúng ô qua aria-describedby. */
export const errorOf = (input: HTMLElement) =>
  (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

const COLUMN_LABELS = [
  'Mã máy',
  'Tên máy',
  'Mã sự cố',
  'Liên hệ',
  'Bước',
  'Giờ lỗi',
  'Mô tả lỗi',
  'Tháp',
  'Địa chỉ máy',
];

/**
 * `true` khi mọi điều khiển của biểu mẫu đều mở, `false` khi tất cả đều khóa, `'lẫn lộn'` khi chỉ
 * khóa một phần. Nút thêm lúc đủ 20 dòng và nút xóa của dòng duy nhất vốn luôn khóa.
 */
function formState(): boolean | 'lẫn lộn' {
  const rows = Array.from({ length: senderCount() }, (_, index) => index + 1);
  const add = buttons('Thêm người gửi');
  const removes = rows.flatMap((row) => buttons(`Xóa địa chỉ người gửi ${row}`));
  expectSafe(
    rows.length > 0 && add.length === 1 && removes.length === rows.length,
    'Phải có đủ nút thêm, xóa người gửi',
  );
  const usual = [
    ...[NAME, ...COLUMN_LABELS, 'Chặn thư không đạt kiểm tra DMARC', HOURS].map(control),
    ...rows.map(senderInput),
    ...(rows.length < 20 ? add : []),
    ...(rows.length > 1 ? removes : []),
  ];
  if (usual.every((item) => !item.disabled)) return true;
  return [...usual, ...add, ...removes].every((item) => item.disabled) ? false : 'lẫn lộn';
}

/** Biểu mẫu và ba nút Lưu, Đổi chế độ, Chạy lại: cái nào đang dùng được. */
export const enabled = () => ({
  form: formState(),
  save: (pageButton(SAVE) ?? pageButton('Đang lưu...'))?.disabled === false,
  mode: pageButton(CHANGE_MODE)?.disabled === false,
  rerun: pageButton(RERUN)?.disabled === false,
});
export const CLEAN = { form: true, save: false, mode: true, rerun: true };
export const DIRTY = { form: true, save: true, mode: true, rerun: true };
export const LOCKED = { form: false, save: false, mode: false, rerun: false };

export const isDialogOpen = () => screen.queryByRole('dialog') !== null;
export const dialogTitle = () =>
  screen.queryByRole('dialog')?.querySelector('h2')?.textContent ?? null;
export const dialogShows = (text: string) =>
  screen.queryByRole('dialog')?.textContent?.includes(text) === true;
export const dialogButton = (name: string): HTMLButtonElement | undefined =>
  buttons(name).find((button) => button.closest('[role="dialog"]') !== null);

export async function press(find: (name: string) => HTMLButtonElement | undefined, name: string) {
  // Nút xác nhận chạy lại mở sau hơn nửa giây.
  await waitForSafe(() => find(name)?.disabled === false, 'Nút phải bấm được', { timeout: 3000 });
  fireEvent.click(find(name)!);
}
export async function openDialog(button: string, title: string): Promise<void> {
  await press(pageButton, button);
  await waitForSafe(() => dialogTitle() === title, 'Hộp phải mở');
}
export const MODE_TITLE = 'Đổi chế độ xử lý thư';
export const RERUN_TITLE = 'Chạy lại thư đã nhận';
export const DISCARD_TITLE = 'Bỏ thay đổi chưa lưu?';

export const modeOption = (mode: string) =>
  document.querySelector<HTMLInputElement>(`[role="dialog"] input[type="radio"][value="${mode}"]`)!;
export const checkedMode = () =>
  document.querySelector<HTMLInputElement>('[role="dialog"] input[type="radio"]:checked')?.value ??
  null;

export function expectBody(request: Captured | undefined, expected: unknown, message: string) {
  expectSafe(
    request !== undefined && canonicalJson(request.body) === canonicalJson(expected),
    message,
  );
}

/** Toàn bộ cache dạng chuỗi, để so trước và sau. Chỉ so trong `expectSafe`, vì có địa chỉ thư. */
export const readCache = (queryClient: QueryClient): string =>
  canonicalJson(
    queryClient
      .getQueryCache()
      .getAll()
      .map(({ queryKey, state }) => [
        queryKey,
        state.data,
        state.dataUpdateCount,
        state.isInvalidated,
      ]),
  );

export type DetailOptions = Omit<TemplateMockOptions, 'handler'>;

export async function setupDetail(options: DetailOptions = {}) {
  const { state, handler } = createGate();
  const api = mockTemplateApi({ ...options, handler });
  const view = renderTemplates(`/mau-email/${TEMPLATE_ID}`);
  await waitForSafe(isFormShown, 'Chi tiết mẫu phải tải xong');
  return {
    ...api,
    ...view,
    state,
    refetch: async () => {
      act(() => refetchInBackground(view.queryClient, TEMPLATE_KEY));
      await settle();
    },
    release: async (which: 'heldGet' | 'heldWrite') => {
      await act(async () => {
        advanceClock();
        state[which].resolve();
        await Promise.resolve();
      });
      await settle();
    },
    reject: async (which: 'heldGet' | 'heldWrite', error: Error) => {
      await act(async () => {
        state[which].reject(error);
        await Promise.resolve();
      });
      await settle();
    },
  };
}
