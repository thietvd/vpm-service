import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import type {
  EmailDetailDto,
  EmailListItemDto,
  EmailSourceDto,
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
import { buttons } from './equipment';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export {
  apiError,
  NOT_HANDLED,
  pageShows,
  queryIs,
  refetchInBackground,
  settle,
  setupCustomerTests as setupMailboxTests,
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
    equipment: EQUIPMENT,
    equipment_from: 'MAIL',
    has_manual_edit: false,
    header_date: '2026-12-20T09:29:00+07:00',
    auth_result: { spf: 'pass', dkim: 'neutral', dmarc: 'pass' },
    has_attachment: false,
    has_source: true,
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

/** 101 thư (id 301–401), đủ ba trang. */
export const manyEmails = (overrides: Partial<EmailDetailDto> = {}) =>
  Array.from({ length: 101 }, (_, index) =>
    makeEmail({ id: 301 + index, subject: `Thư mẫu ${301 + index}`, ...overrides }),
  );

export const DEFAULT_SOURCE: EmailSourceDto = {
  blocks: [{ kind: 'text', lines: [SOURCE_CANARY] }],
  truncated: false,
};

export interface MailboxMockOptions {
  /** Đọc lại ở mỗi GET, nên ca kiểm thêm bớt thư ngay trên mảng này được. */
  emails?: EmailDetailDto[];
  source?: EmailSourceDto;
  preference?: Partial<UserPreferenceDto>;
  handler?: CustomerHandler;
}

export function mockMailboxApi({
  emails = [makeEmail()],
  source = DEFAULT_SOURCE,
  preference = {},
  handler,
}: MailboxMockOptions = {}) {
  let savedPreference = preference;
  const requests: Captured[] = [];

  const serve = ({ method, path, query, body }: Captured): unknown => {
    if (path === '/me/preferences') {
      if (method === 'PUT') savedPreference = body;
      return { screen_code: 'EM-01', columns_json: null, filters_json: null, ...savedPreference };
    }
    if (method !== 'GET') throw new Error('Yêu cầu ngoài dự kiến');
    if (path === '/emails') {
      const found: EmailListItemDto[] = emails.filter(
        (item) =>
          (['state', 'reason', 'lifecycle'] as const).every(
            (key) => query[key] === undefined || item[key] === query[key],
          ) &&
          (typeof query['q'] !== 'string' || item.subject.includes(query['q'])),
      );
      const page = Number(query['page'] ?? 1);
      return { items: found.slice((page - 1) * 50, page * 50), total: found.length };
    }
    const [, id, isSource] = /^\/emails\/(\d+)(\/source)?$/.exec(path) ?? [];
    const email = emails.find((item) => item.id === Number(id));
    if (email === undefined) throw apiError(404, 'NOT_FOUND');
    return isSource ? source : email;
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
  navigate: (to: string | -1 | 1, options?: { replace: boolean }) => void;
}

const BlankPage = () => null;

/** Dựng hai route thật của hộp thư và một trang trống `/tai-khoan`. Không có lớp chặn quyền của khung. */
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
    const { pathname, search, key } = useLocation();
    const navigate = useNavigate();
    useEffect(() => {
      probe = {
        pathname,
        search,
        key,
        navigate: (to, options) =>
          void (typeof to === 'number' ? navigate(to) : navigate(to, options)),
      };
    }, [pathname, search, key, navigate]);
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
                .filter((route) => route.path.startsWith('/hop-thu'))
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
