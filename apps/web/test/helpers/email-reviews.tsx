import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { RequestOptions } from '@vpm/api-client';
import {
  REQUIRED_REVIEW_FIELDS,
  REVIEW_FIELDS,
  REVIEW_TARGET,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type EmailSourceDto,
  type Page,
  type Permission,
  type ReviewField,
  type ReviewLine,
  type ReviewStatus,
  type SaveEmailReviewInput,
} from '@vpm/shared';
import { useEffect, type ComponentType } from 'react';
import { I18nextProvider } from 'react-i18next';
import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigate,
} from 'react-router';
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
import { DEFAULT_SOURCE, EQUIPMENT, makeEmail, ME_ID } from './mailbox';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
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

export function allCorrect(...wrong: ReviewField[]): Record<ReviewField, boolean> {
  return Object.fromEntries(
    REVIEW_FIELDS.map((field) => [field, !wrong.includes(field)]),
  ) as Record<ReviewField, boolean>;
}

export function makeReviewItem(
  overrides: {
    id?: number;
    subject?: string;
    reading_hash?: string;
    reading?: Partial<EmailReviewItemDto['reading']>;
    review?: EmailReviewItemDto['review'];
    has_source?: boolean;
  } = {},
): EmailReviewItemDto {
  const id = overrides.id ?? 501;
  const email = makeEmail({
    id,
    subject: overrides.subject ?? `${REVIEW_CANARY_SUBJECT} #${id}`,
    has_source: overrides.has_source ?? true,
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
      has_source: email.has_source,
      source_deleted_at: email.source_deleted_at,
      version: email.version,
    },
    reading: {
      reference_no: `INC000000000${id}`,
      equipment: EQUIPMENT,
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

export function makeSummary(
  items: readonly EmailReviewItemDto[],
  overrides: Partial<EmailReviewSummaryDto> = {},
): EmailReviewSummaryDto {
  const done = items.filter((item) => item.review !== null && !item.review.stale);
  const stale = items.filter((item) => item.review !== null && item.review.stale);
  const todo = items.filter((item) => item.review === null);
  const required = new Set<ReviewField>(REQUIRED_REVIEW_FIELDS);
  const fields = REVIEW_FIELDS.map((field) => {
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
        : fields.every((field) => !field.required || (field.rate ?? 0) >= REVIEW_TARGET),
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
    listGets: () => requests.filter((r) => r.method === 'GET' && r.path === '/emails/reviews'),
    summaryGets: () =>
      requests.filter((r) => r.method === 'GET' && r.path === '/emails/reviews/summary'),
    reviewGets: () =>
      requests.filter((r) => r.method === 'GET' && r.path.startsWith('/emails/reviews')),
    puts: () => requests.filter((r) => r.method === 'PUT' && /^\/emails\/\d+\/review$/.test(r.path)),
  };
}

export function reviewSession(
  permissions: Permission[] = ['email.handle'],
): FakeSessionController {
  return createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['COORD'], permissions }),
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
}: {
  initialPath?: string;
  session?: FakeSessionController;
  queryClient?: QueryClient;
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

  const route = managementRoutes.find((r) => r.path === '/kiem-tra-doc-thu')!;
  const PageComponent: ComponentType = route.component;

  const router = createMemoryRouter(
    [
      {
        element: <Shell />,
        children: [
          { path: '/kiem-tra-doc-thu', element: <PageComponent /> },
          { path: '/hang-doi-thu', element: <BlankPage /> },
          { path: '/tai-khoan', element: <BlankPage /> },
          { path: '/dang-nhap', element: <BlankPage /> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );

  const view = render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <RouterProvider router={router} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );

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
