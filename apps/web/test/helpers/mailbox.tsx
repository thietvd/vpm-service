import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import type {
  EmailDetailDto,
  EmailListItemDto,
  EmailQueueAlertDto,
  EmailSourceDto,
  EquipmentListItemDto,
  ParsedEmailV1,
  Permission,
  UserPreferenceDto,
} from '@vpm/shared';
import { useEffect, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { vi } from 'vitest';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { managementRoutes } from '../../src/routes/management';
import { useSession } from '../../src/session/useSession';
import { vpmTheme } from '../../src/theme/theme';
import {
  advanceClock,
  apiError,
  NOT_HANDLED,
  type Captured,
  type CustomerHandler,
} from './customers';
import { buttons, makeEquipment } from './equipment';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export {
  advanceClock,
  apiError,
  canonicalJson,
  NOT_HANDLED,
  pageShows,
  queryIs,
  refetchInBackground,
  settle,
  setupCustomerTests as setupMailboxTests,
  type CustomerHandler,
} from './customers';
export {
  buttons,
  control,
  currentPage,
  describedBy,
  openPage,
  optionLabels,
  pick,
  typeText,
} from './equipment';

export const ME_ID = 5;
export const FIRST_PAGE = { page: 1, page_size: 50 };
export const SOURCE_CANARY = 'CANARY_MAIL_SOURCE';

export const EQUIPMENT: NonNullable<EmailDetailDto['equipment']> = {
  id: 101,
  serial_no: 'SN-0101',
  terminal_no: '00900001',
  equipment_type: 'I60XL',
  station: { id: 1, name: 'Trạm Mẫu' },
};

export function makeParsed(overrides: Partial<ParsedEmailV1> = {}): ParsedEmailV1 {
  return {
    v: 1,
    subject_ok: true,
    email_type: 'NGUOI_NHAP',
    has_field_table: true,
    terminal_no: '00900001',
    reference_no: 'INC0000000001',
    atm_name: { machine_type: 'VTM', location_tag: 'VITRIMAU' },
    address: 'Số 1 Đường Mẫu',
    step: 'Assigned',
    step_valid: true,
    tms_step_raw: 'Assigned',
    fault_start_time: '2026-12-20T09:15:00+07:00',
    problem_lines: ['Lỗi mẫu dòng một', 'Lỗi mẫu dòng hai'],
    fault_description: 'Lỗi mẫu dòng một\nLỗi mẫu dòng hai',
    fault_name: 'Lỗi mẫu dòng một',
    intro_text: '',
    intro_fault_name: '',
    fault_category: null,
    events: [],
    tower: { tower: 'LEFT', tower_note: null, tower_inferred: false, tower_key: 'LEFT' },
    contacts: [
      {
        raw: 'Liên Hệ Mẫu 0900000001',
        name: 'Liên Hệ Mẫu',
        phone: '0900000001',
        email: null,
      },
    ],
    is_review_fault: false,
    match: { result: 'TIM_THAY', no_type: 2, reason: null },
    enrich: null,
    warning_flags: [],
    after_close: false,
    repeat: { repeat: false, same_problem: null },
    ...overrides,
  };
}

/** Bản đầy đủ của một thư. Danh sách và chi tiết cùng lấy từ đây, như máy chủ. */
export function makeEmail(overrides: Partial<EmailDetailDto> = {}): EmailDetailDto {
  return {
    id: 301,
    received_at: '2026-12-20T09:30:00+07:00',
    sender: 'tms.mau@example.com',
    subject: 'Thư mẫu 301',
    state: 'DA_PHAN_TICH',
    reason: null,
    lifecycle: 'TAO_MOI',
    customer: { id: 20, name: 'Khách Hai Mươi' },
    reference_no: 'INC0000000001',
    step: 'Assigned',
    terminal_no: '00900001',
    equipment: structuredClone(EQUIPMENT),
    equipment_from: 'MAIL',
    has_manual_edit: false,
    header_date: '2026-12-20T09:29:00+07:00',
    auth_result: { spf: 'pass', dkim: 'neutral', dmarc: 'pass' },
    has_attachment: false,
    has_source: true,
    source_deleted_at: null,
    template: { id: 1, name: 'Mẫu thử', version: 1 },
    parsed: makeParsed(),
    manual: null,
    ignored: null,
    retry_count: 0,
    last_error: null,
    processed_at: '2026-12-20T09:31:00+07:00',
    version: 1,
    allowed_actions: [],
    ...overrides,
  };
}

/** Thư đang ở hàng đợi, chưa khớp máy, đủ ba thao tác. */
export const makeQueued = (overrides: Partial<EmailDetailDto> = {}): EmailDetailDto =>
  makeEmail({
    state: 'HANG_DOI_TAY',
    reason: 'KHONG_TIM_THAY_THIET_BI',
    equipment: null,
    equipment_from: null,
    version: 3,
    allowed_actions: ['EDIT', 'IGNORE', 'REPROCESS'],
    ...overrides,
  });

export function makeManual(
  overrides: Partial<NonNullable<EmailDetailDto['manual']>> = {},
): NonNullable<EmailDetailDto['manual']> {
  return {
    equipment: null,
    equipment_hidden: false,
    reference_no: null,
    fault_start_time: null,
    fault_description: null,
    tower: null,
    contact_name: null,
    contact_phone: null,
    edited_by: { id: 7, full_name: 'Điều Phối Mẫu' },
    edited_at: '2026-12-20T10:00:00+07:00',
    ...overrides,
  };
}

/** 101 thư (id 301–401), đủ ba trang. */
export const manyEmails = (overrides: Partial<EmailDetailDto> = {}) =>
  Array.from({ length: 101 }, (_, index) =>
    makeEmail({ id: 301 + index, subject: `Thư mẫu ${301 + index}`, ...overrides }),
  );

export const DEFAULT_SOURCE: EmailSourceDto = {
  blocks: [{ kind: 'text', lines: [SOURCE_CANARY] }],
  truncated: false,
};

/** Ba máy của khách hàng 20, một máy của khách hàng khác. */
export const DEVICES: EquipmentListItemDto[] = [
  makeEquipment({ id: 101, serial_no: 'SN-0101', terminal_no: '00900001' }),
  makeEquipment({ id: 102, serial_no: 'SN-0102', terminal_no: '00900002' }),
  makeEquipment({ id: 103, serial_no: 'SN-0103', terminal_no: null, branch: null }),
  makeEquipment({ id: 104, serial_no: 'SN-0104', terminal_no: '00900001', customer_id: 21 }),
];

export interface MailboxMockOptions {
  devices?: EquipmentListItemDto[];
  /** Đọc lại ở mỗi GET, nên ca kiểm thêm bớt thư ngay trên mảng này được. */
  emails?: EmailDetailDto[];
  source?: EmailSourceDto;
  preference?: Partial<UserPreferenceDto>;
  queueAlert?: EmailQueueAlertDto | (() => EmailQueueAlertDto);
  handler?: CustomerHandler;
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const matchesFilters = (item: EmailListItemDto, query: Record<string, unknown>): boolean =>
  (['state', 'reason', 'lifecycle'] as const).every(
    (key) => query[key] === undefined || item[key] === query[key],
  ) &&
  (typeof query['q'] !== 'string' || item.subject.includes(query['q']));

/** Phần máy chủ đổi sau mỗi lệnh. Chạy lại không đổi gì, như thư vẫn chưa xử lý được. */
function changeOf(
  action: string | undefined,
  rest: Record<string, unknown>,
  devices: readonly EquipmentListItemDto[],
): Partial<EmailDetailDto> {
  switch (action) {
    case 'manual': {
      const { equipment_id: equipmentId, ...edit } = rest;
      const device = devices.find(({ id }) => id === equipmentId) ?? null;
      const isEmpty = Object.values(rest).every((value) => value === null);
      return {
        manual: isEmpty ? null : makeManual({ ...edit, equipment: device }),
        equipment: device,
        equipment_from: device === null ? null : 'MANUAL',
        version: 4,
      };
    }
    case 'ignore':
      return {
        state: 'BO_QUA',
        reason: 'TU_CHOI_THU_CONG',
        ignored: { note: textOf(rest['note']), by: null, at: '2026-12-20T11:00:00+07:00' },
        version: 4,
        allowed_actions: [],
      };
    case 'reprocess':
      return {};
    default:
      throw new Error('Yêu cầu ngoài dự kiến');
  }
}

export function mockMailboxApi({
  emails = [makeEmail()],
  source = DEFAULT_SOURCE,
  devices = DEVICES,
  preference = {},
  queueAlert,
  handler,
}: MailboxMockOptions = {}) {
  let savedPreference = preference;
  const requests: Captured[] = [];
  const signals = new Map<Captured, AbortSignal | undefined>();

  const serve = ({ method, path, query, body }: Captured): unknown => {
    if (path === '/me/preferences') {
      if (method === 'PUT') savedPreference = body;
      return { screen_code: 'EM-01', columns_json: null, filters_json: null, ...savedPreference };
    }
    if (method === 'GET' && path === '/emails') {
      return pageOf(emails.filter((item) => matchesFilters(item, query)));
    }
    if (method === 'GET' && path === '/emails/queue/alert') {
      if (queueAlert !== undefined) {
        return typeof queueAlert === 'function' ? queueAlert() : queueAlert;
      }
      const waiting = emails.filter(
        (item) => item.state === 'HANG_DOI_TAY' && item.manual === null,
      ).length;
      return {
        waiting,
        over_count: waiting > 10,
        longest_wait_ms: waiting === 0 ? null : 60_000,
        over_wait: false,
        max_waiting: 10,
        wait_minutes: 15,
      } satisfies EmailQueueAlertDto;
    }
    if (method === 'GET' && path === '/emails/queue') {
      return pageOf(
        emails.filter(
          (item) =>
            item.state === 'HANG_DOI_TAY' &&
            (item.manual !== null) === query['handled'] &&
            matchesFilters(item, query),
        ),
      );
    }
    if (method === 'GET' && path === '/equipment') {
      return pageOf(
        devices.filter(
          (item) =>
            item.customer_id === query['customer_id'] &&
            (['serial_no', 'terminal_no'] as const).every(
              (key) => query[key] === undefined || (item[key] ?? '').includes(textOf(query[key])),
            ),
        ),
      );
    }
    const [, id, action] = /^\/emails\/(\d+)(?:\/(\w+))?$/.exec(path) ?? [];
    const index = emails.findIndex((item) => item.id === Number(id));
    const email = emails[index];
    if (email === undefined) throw apiError(404, 'NOT_FOUND');
    if (method === 'GET') return action === 'source' ? source : email;
    const { base_version: baseVersion, ...rest } = body;
    if (action !== 'reprocess' && baseVersion !== email.version) {
      throw apiError(409, 'STALE_VERSION', { current_version: email.version });
    }
    if (email.state !== 'HANG_DOI_TAY') throw apiError(422, 'EMAIL_STATE_NOT_ALLOWED');
    const saved = { ...email, ...changeOf(action, rest, devices) };
    emails[index] = saved;
    return { email: saved };

    function pageOf<T>(found: readonly T[]) {
      const page = Number(query['page'] ?? 1);
      const size = Number(query['page_size'] ?? 50);
      return { items: found.slice((page - 1) * size, page * size), total: found.length };
    }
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
      signals.set(request, opts?.signal);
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
    signalOf: (request: Captured) => signals.get(request),
    gets: (path: string) => requests.filter((item) => item.method === 'GET' && item.path === path),
    /** Lệnh ghi trên thư. Không tính lưu tùy chọn cột. */
    writes: () =>
      requests.filter((item) => item.method !== 'GET' && item.path.startsWith('/emails')),
    mailGets: () => requests.filter((item) => item.path.startsWith('/emails')),
    preferenceWrites: () =>
      requests.filter((item) => item.method === 'PUT' && item.path === '/me/preferences'),
  };
}

export function mailboxSession(
  permissions: Permission[] = ['email.handle'],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

interface RouterProbe {
  pathname: string;
  search: string;
  key: string;
  state: unknown;
  navigate: (to: string | -1 | 1, options?: { replace: boolean }) => void;
}

const BlankPage = () => null;

/** Dựng các route thật của hộp thư, hàng đợi và một trang trống `/tai-khoan`. Không có lớp chặn quyền của khung. */
export function renderMailbox(
  path = '/hop-thu',
  {
    session = mailboxSession(),
    queryClient = createTestQueryClient(),
  }: { session?: FakeSessionController; queryClient?: QueryClient } = {},
) {
  const Wrapper = session.createWrapper(queryClient);
  let probe: RouterProbe | null = null;
  function Probe() {
    const { pathname, search, key, state } = useLocation() as Omit<RouterProbe, 'navigate'>;
    const navigate = useNavigate();
    useEffect(() => {
      probe = {
        pathname,
        search,
        key,
        state,
        navigate: (to, options) =>
          void (typeof to === 'number' ? navigate(to) : navigate(to, options)),
      };
    }, [pathname, search, key, state, navigate]);
    return null;
  }
  function Screen({ component: Page }: { component: ComponentType }) {
    // Như ProtectedShell: đổi phạm vi thì dựng lại cả cây màn, đang đăng xuất thì gỡ cả cây.
    const { scopeSeq, isLoggingOut } = useSession();
    return isLoggingOut ? null : <Page key={scopeSeq} />;
  }
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Probe />
            <Routes>
              {managementRoutes
                .filter(({ path: route }) => /^\/(hop-thu|hang-doi-thu)/.test(route))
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

export const rowIds = () =>
  screen
    .queryAllByTestId(/^email-row-/)
    .map((row) => Number(row.getAttribute('data-testid')!.replace('email-row-', '')));
export const waitForRows = (ids: number[]) =>
  waitForSafe(() => rowIds().join() === ids.join(), 'Danh sách phải hiện đúng thư');

/** Chữ của một khối ở màn chi tiết, `null` là khối không có. */
export const panelText = (testId: string) => screen.queryByTestId(testId)?.textContent ?? null;
export const waitForDetail = () =>
  waitForSafe(() => panelText('email-header') !== null, 'Chi tiết thư phải hiện');

export async function clickButton(name: string): Promise<void> {
  await waitForSafe(() => buttons(name)[0]?.disabled === false, 'Nút phải bấm được');
  fireEvent.click(buttons(name)[0]!);
}
