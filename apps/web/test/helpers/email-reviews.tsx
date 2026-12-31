import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import type {
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  EmailSourceDto,
  Page,
  Permission,
  ReviewField,
  ReviewLine,
  ReviewStatus,
  SaveEmailReviewInput,
} from '@vpm/shared';
import { StrictMode, useEffect, type ComponentType, type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, Outlet, RouterProvider, useLocation, useNavigate } from 'react-router';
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
  NOT_HANDLED,
  type Captured,
  type CustomerHandler,
} from './customers';
import { DEFAULT_SOURCE, EQUIPMENT, makeEmail, ME_ID } from './mailbox';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { expectSafeEqual } from './safe-expect';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export {
  advanceClock,
  apiError,
  NOT_HANDLED,
  refetchInBackground,
  settle,
  setupCustomerTests as setupEmailReviewTests,
  type Captured,
  type CustomerHandler,
} from './customers';
export { buttons, pick, typeText } from './equipment';
export { DEFAULT_SOURCE, ME_ID, SOURCE_CANARY } from './mailbox';

/** Sensitive canary values kept here so test names and assertions never print them. */
export const REVIEW_CANARY_NAME = 'Người Liên Hệ Kín';
export const REVIEW_CANARY_PHONE = '0900000099';
export const REVIEW_CANARY_SUBJECT = 'Tiêu Đề Kín Mẫu 901';
export const REVIEW_HASH_1 = '1'.repeat(64);
export const REVIEW_HASH_2 = '2'.repeat(64);
export const REVIEW_HASH_3 = '3'.repeat(64);

/** Independent test-side constants (never imported from product constants). */
export const TEST_FIELDS: readonly ReviewField[] = [
  'reference_no',
  'equipment',
  'fault_start_time',
  'fault_description',
  'tower',
  'contact',
  'lifecycle',
];

export const TEST_REQUIRED_FIELDS: readonly ReviewField[] = [
  'reference_no',
  'equipment',
  'fault_start_time',
  'fault_description',
  'tower',
];

export const TEST_STATUSES: readonly ReviewStatus[] = ['TODO', 'DONE', 'STALE'];
export const TEST_TARGET_RATE = 0.97;

export function allCorrect(...wrong: ReviewField[]): Record<ReviewField, boolean> {
  const wrongSet = new Set<ReviewField>(wrong);
  return {
    reference_no: !wrongSet.has('reference_no'),
    equipment: !wrongSet.has('equipment'),
    fault_start_time: !wrongSet.has('fault_start_time'),
    fault_description: !wrongSet.has('fault_description'),
    tower: !wrongSet.has('tower'),
    contact: !wrongSet.has('contact'),
    lifecycle: !wrongSet.has('lifecycle'),
  };
}

export function allNullAnswers(): Record<ReviewField, boolean | null> {
  return {
    reference_no: null,
    equipment: null,
    fault_start_time: null,
    fault_description: null,
    tower: null,
    contact: null,
    lifecycle: null,
  };
}

export function makeReviewItem(
  overrides: {
    id?: number;
    subject?: string;
    reading_hash?: string;
    reading?: Partial<EmailReviewItemDto['reading']>;
    review?: EmailReviewItemDto['review'];
  } = {},
): EmailReviewItemDto {
  const id = overrides.id ?? 501;
  const email = makeEmail({
    id,
    subject: overrides.subject ?? `${REVIEW_CANARY_SUBJECT} #${id}`,
  });
  return {
    email: {
      id: email.id,
      received_at: email.received_at,
      sender: email.sender,
      subject: email.subject,
      state: email.state,
      reason: email.reason,
      lifecycle: email.lifecycle,
      customer: email.customer,
      reference_no: email.reference_no,
      step: email.step,
      terminal_no: email.terminal_no,
      equipment: email.equipment,
      equipment_from: email.equipment_from,
      has_manual_edit: email.has_manual_edit,
    },
    reading: {
      reference_no: `INC000000000${id}`,
      equipment: structuredClone(EQUIPMENT),
      fault_start_time: '2026-12-20T09:15:00+07:00',
      fault_description: 'Lỗi đầu đọc thẻ mẫu',
      tower: 'LEFT',
      tower_inferred: false,
      contact: {
        name: REVIEW_CANARY_NAME,
        phone: REVIEW_CANARY_PHONE,
        source: 'EMAIL',
      },
      lifecycle: 'TAO_MOI',
      ...overrides.reading,
    },
    reading_hash: overrides.reading_hash ?? REVIEW_HASH_1,
    review: overrides.review === undefined ? null : overrides.review,
  };
}

/** Máy mới của `moveReviewItem`: khác bản gốc ở mọi trường, trừ `id` vì `id` nằm trong vân tay. */
export const MOVED_EQUIPMENT: NonNullable<EmailReviewItemDto['reading']['equipment']> = {
  id: 101,
  serial_no: 'SN-0202',
  terminal_no: '00900002',
  equipment_type: 'CM200',
  station: { id: 2, name: 'Trạm Mới' },
};

/** Cùng thư, cùng vân tay, nhưng máy đã đổi mã và sang trạm khác, tiêu đề và giờ nhận cũng khác. */
export const moveReviewItem = (item: EmailReviewItemDto): EmailReviewItemDto => ({
  ...item,
  email: {
    ...item.email,
    subject: `Tiêu đề đã đổi #${item.email.id}`,
    received_at: '2026-12-21T11:45:00+07:00',
    terminal_no: '00900002',
    equipment: structuredClone(MOVED_EQUIPMENT),
  },
  reading: { ...item.reading, equipment: structuredClone(MOVED_EQUIPMENT) },
});

export function makeSummary(
  items: readonly EmailReviewItemDto[],
  overrides: Partial<EmailReviewSummaryDto> = {},
): EmailReviewSummaryDto {
  const done = items.filter((item) => item.review !== null && !item.review.stale);
  const stale = items.filter((item) => item.review !== null && item.review.stale);
  const todo = items.filter((item) => item.review === null);
  const required = new Set<ReviewField>(TEST_REQUIRED_FIELDS);
  const fields = TEST_FIELDS.map((field) => {
    const correct = done.filter((item) => item.review!.correct[field]).length;
    const wrong = done.length - correct;
    return {
      field,
      required: required.has(field),
      correct,
      wrong,
      rate: done.length === 0 ? null : correct / done.length,
    };
  });
  return {
    line: 'CRS',
    from: '2026-12-23',
    to: '2026-12-29',
    total: items.length,
    reviewed: done.length,
    stale: stale.length,
    unreviewed: todo.length,
    unmatched: 0,
    unknown_line: 0,
    fields,
    meets_target:
      done.length === 0
        ? null
        : fields.every((field) => !field.required || (field.rate ?? 0) >= TEST_TARGET_RATE),
    ...overrides,
  };
}

export interface EmailReviewsMockOptions {
  /** Mutable array read on every GET/PUT so tests can mutate server state between reloads. */
  items?: EmailReviewItemDto[];
  summaryOverrides?: Partial<EmailReviewSummaryDto>;
  source?: EmailSourceDto;
  handler?: CustomerHandler;
}

const statusOfItem = (item: EmailReviewItemDto): ReviewStatus => {
  if (item.review === null) return 'TODO';
  return item.review.stale ? 'STALE' : 'DONE';
};

export function mockEmailReviewsApi({
  items = [makeReviewItem()],
  summaryOverrides,
  source = DEFAULT_SOURCE,
  handler,
}: EmailReviewsMockOptions = {}) {
  const requests: Captured[] = [];

  const serve = ({ method, path, query, body }: Captured): unknown => {
    if (method === 'GET' && path === '/emails/reviews') {
      const status = (query['status'] as ReviewStatus | undefined) ?? 'TODO';
      const page = Number(query['page'] ?? 1);
      const size = Number(query['page_size'] ?? 10);
      const filtered = items.filter((item) => statusOfItem(item) === status);
      const pageResult: Page<EmailReviewItemDto> = {
        total: filtered.length,
        items: filtered.slice((page - 1) * size, page * size),
      };
      return pageResult;
    }
    if (method === 'GET' && path === '/emails/reviews/summary') {
      const line = (query['line'] as ReviewLine | undefined) ?? 'CRS';
      const from = typeof query['from'] === 'string' ? query['from'] : '2026-12-23';
      const to = typeof query['to'] === 'string' ? query['to'] : '2026-12-29';
      return makeSummary(items, { line, from, to, ...summaryOverrides });
    }
    const sourceMatch = /^\/emails\/(\d+)\/source$/.exec(path);
    if (method === 'GET' && sourceMatch) {
      return source;
    }
    const putMatch = /^\/emails\/(\d+)\/review$/.exec(path);
    if (method === 'PUT' && putMatch) {
      const id = Number(putMatch[1]);
      const index = items.findIndex((item) => item.email.id === id);
      const current = items[index];
      if (!current) {
        throw apiError(404, 'NOT_FOUND');
      }
      const input = body as unknown as SaveEmailReviewInput;
      const currentVersion = current.review?.version ?? 0;
      if (input.base_version !== currentVersion) {
        throw apiError(409, 'STALE_VERSION', { current_version: currentVersion });
      }
      if (input.reading_hash !== current.reading_hash) {
        throw apiError(409, 'EMAIL_READING_CHANGED');
      }
      const saved: EmailReviewItemDto = {
        ...current,
        review: {
          version: currentVersion + 1,
          stale: false,
          correct: { ...input.correct },
          note: input.note,
          reviewed_by: { id: ME_ID, full_name: 'Điều Phối Mẫu' },
          reviewed_at: '2026-12-29T10:00:00+07:00',
        },
      };
      items[index] = saved;
      return saved;
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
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
    mark: () => requests.length,
    since: (mark: number) => requests.slice(mark),
    listGets: () => requests.filter((r) => r.method === 'GET' && r.path === '/emails/reviews'),
    summaryGets: () =>
      requests.filter((r) => r.method === 'GET' && r.path === '/emails/reviews/summary'),
    reviewGets: () =>
      requests.filter((r) => r.method === 'GET' && r.path.startsWith('/emails/reviews')),
    puts: () =>
      requests.filter((r) => r.method === 'PUT' && /^\/emails\/\d+\/review$/.test(r.path)),
  };
}

export interface ExpectedRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown>;
}

export function expectExactRequestsSince(
  requests: readonly Captured[],
  mark: number,
  expected: readonly ExpectedRequest[],
  message: string,
): void {
  const actual = requests.slice(mark);
  expectSafeEqual(actual, [...expected], message);
}

export function reviewSession(
  permissions: Permission[] = ['email.handle'],
  options: { hangRefresh?: boolean; id?: number } = {},
): FakeSessionController {
  return createFakeSession({
    me: makeMe({ id: options.id ?? ME_ID, roles: ['COORD'], permissions }),
    refreshSession: options.hangRefresh ? () => new Promise(() => {}) : undefined,
  });
}

export interface ReviewRouterProbe {
  pathname: string;
  search: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const BlankPage = () => null;

/**
 * Mounts EM-03 inside `createMemoryRouter` + `RouterProvider` so `useBlocker` works.
 * Includes `/hang-doi-thu`, `/tai-khoan`, and `/dang-nhap` to test navigation & session expiry.
 */
export function renderEmailReviews({
  initialPath = '/kiem-tra-doc-thu',
  session = reviewSession(),
  queryClient = createTestQueryClient(),
  strictMode = false,
  realMailboxRoutes = false,
}: {
  initialPath?: string;
  session?: FakeSessionController;
  queryClient?: QueryClient;
  strictMode?: boolean;
  realMailboxRoutes?: boolean;
} = {}) {
  const Wrapper = session.createWrapper(queryClient);
  let probe: ReviewRouterProbe | null = null;

  function Shell() {
    const { pathname, search } = useLocation();
    const navigate = useNavigate();
    const { status, me, scopeSeq, isLoggingOut } = useSession();

    useEffect(() => {
      probe = {
        pathname,
        search,
        navigate: (to, options) => void navigate(to, options),
      };
    }, [pathname, search, navigate]);

    // Mirror ProtectedShell redirecting to /dang-nhap when session expires.
    useEffect(() => {
      if (status === 'anonymous' || (!isLoggingOut && me === null)) {
        if (pathname !== '/dang-nhap') {
          void navigate('/dang-nhap', { replace: true });
        }
      }
    }, [status, me, isLoggingOut, pathname, navigate]);

    return (
      <div key={scopeSeq}>
        <Outlet />
      </div>
    );
  }

  const routeOf = (path: string): ComponentType =>
    managementRoutes.find((r) => r.path === path)!.component;
  const PageComponent = routeOf('/kiem-tra-doc-thu');
  const MailboxComponent = realMailboxRoutes ? routeOf('/hop-thu') : BlankPage;
  const MailDetailComponent = realMailboxRoutes ? routeOf('/hop-thu/:id') : BlankPage;
  const QueueComponent = realMailboxRoutes ? routeOf('/hang-doi-thu') : BlankPage;
  const EquipmentComponent = realMailboxRoutes ? routeOf('/thiet-bi') : BlankPage;

  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/kiem-tra-doc-thu', element: <PageComponent /> },
          { path: '/hop-thu', element: <MailboxComponent /> },
          { path: '/hop-thu/:id', element: <MailDetailComponent /> },
          { path: '/hang-doi-thu', element: <QueueComponent /> },
          { path: '/thiet-bi', element: <EquipmentComponent /> },
          { path: '/tai-khoan', element: <BlankPage /> },
          { path: '/dang-nhap', element: <BlankPage /> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );

  const tree: ReactElement = (
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <RouterProvider router={router} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>
  );

  const view = render(strictMode ? <StrictMode>{tree}</StrictMode> : tree);

  return { ...view, session, queryClient, router: () => probe!, memoryRouter: router };
}

export const cardIds = () =>
  screen
    .queryAllByTestId(/^review-card-/)
    .map((el) => Number(el.getAttribute('data-testid')!.replace('review-card-', '')));

export const waitForCards = (ids: number[]) =>
  waitForSafe(() => cardIds().join() === ids.join(), 'Danh sách thẻ phải hiện đúng thư');

export function cardScope(emailId: number) {
  return within(screen.getByTestId(`review-card-${emailId}`));
}

export function pickFieldAnswer(emailId: number, field: ReviewField, value: boolean) {
  const row = within(screen.getByTestId(`review-field-${emailId}-${field}`));
  const label = value ? 'Đúng' : 'Sai';
  fireEvent.click(row.getByRole('radio', { name: label }));
}

export function typeCardNote(emailId: number, note: string) {
  const input = cardScope(emailId).getByLabelText<HTMLTextAreaElement>('Ghi chú');
  fireEvent.change(input, { target: { value: note } });
}

export interface ExpectedCardState {
  answers: Record<ReviewField, boolean | null>;
  note: string;
  locked: boolean;
  saveDisabled?: boolean;
  hasConflict?: boolean;
  errorIncludes?: string | null;
}

/** Verifies every visible control of one card (all 7 fields, note, lock state, alerts) via safe assertions. */
export function expectCardState(emailId: number, expected: ExpectedCardState): void {
  const scope = cardScope(emailId);

  for (const field of TEST_FIELDS) {
    const row = within(screen.getByTestId(`review-field-${emailId}-${field}`));
    const yes = row.getByRole<HTMLButtonElement>('radio', { name: 'Đúng' });
    const no = row.getByRole<HTMLButtonElement>('radio', { name: 'Sai' });
    const want = expected.answers[field];
    expectSafe(
      yes.getAttribute('aria-checked') === String(want === true) &&
        no.getAttribute('aria-checked') === String(want === false),
      `Thẻ ${emailId} trường ${field} phải có đúng lựa chọn`,
    );
    expectSafe(
      yes.disabled === expected.locked && no.disabled === expected.locked,
      `Thẻ ${emailId} trường ${field} phải có đúng trạng thái khóa`,
    );
  }

  const noteInput = scope.getByLabelText<HTMLTextAreaElement>('Ghi chú');
  expectSafe(noteInput.value === expected.note, `Thẻ ${emailId} phải giữ đúng ghi chú`);
  expectSafe(
    noteInput.disabled === expected.locked,
    `Thẻ ${emailId} ô ghi chú phải có đúng trạng thái khóa`,
  );

  const markAllBtn = scope.getByRole<HTMLButtonElement>('button', { name: 'Đánh dấu đúng hết' });
  expectSafe(
    markAllBtn.disabled === expected.locked,
    `Thẻ ${emailId} nút Đánh dấu đúng hết phải có đúng trạng thái khóa`,
  );

  if (expected.saveDisabled !== undefined) {
    const saveBtn =
      scope.queryByRole<HTMLButtonElement>('button', { name: 'Lưu' }) ??
      scope.getByRole<HTMLButtonElement>('button', { name: 'Đang lưu...' });
    expectSafe(
      saveBtn.disabled === expected.saveDisabled,
      `Thẻ ${emailId} nút Lưu phải có đúng trạng thái khóa`,
    );
  }

  const loadLatestBtn = scope.queryByRole('button', { name: 'Tải bản mới' });
  const alerts = scope.queryAllByRole('alert');
  const alertText = alerts.map((el) => el.textContent ?? '').join('\n');

  if (expected.hasConflict === true) {
    expectSafe(loadLatestBtn !== null, `Thẻ ${emailId} phải hiện nút Tải bản mới`);
    expectSafe(
      alertText.includes('Người khác vừa kiểm thư này nên chưa lưu được'),
      `Thẻ ${emailId} phải hiện câu báo xung đột`,
    );
  } else if (expected.hasConflict === false) {
    expectSafe(loadLatestBtn === null, `Thẻ ${emailId} không được hiện nút Tải bản mới`);
  }

  if (typeof expected.errorIncludes === 'string') {
    expectSafe(alertText.includes(expected.errorIncludes), `Thẻ ${emailId} phải hiện đúng câu lỗi`);
  } else if (expected.errorIncludes === null) {
    expectSafe(alerts.length === 0, `Thẻ ${emailId} không được hiện câu lỗi`);
  }
}
