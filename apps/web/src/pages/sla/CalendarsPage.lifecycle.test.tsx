import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { HolidayDto, HolidayInput, Permission, WorkCalendarDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState } from '../../queries/scoped-write';
import { vpmTheme } from '../../theme/theme';
import { scopeKey } from './calendar-form';
import { CalendarsPage } from './CalendarsPage';
import type { ScopedWriteResult } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { createDeferred } from '../../../test/helpers/deferred';

const ME_ID = 5;
const NOW = '2026-12-24T10:00:00+07:00';

function holiday(date: string, name: string): HolidayDto {
  return { id: 1, calendar_id: 1, date, name, created_at: NOW, updated_at: NOW };
}

/** Mặc định là lịch của khách hàng 22, đang hiệu lực. */
function makeCalendar(overrides: Partial<WorkCalendarDto> = {}): WorkCalendarDto {
  return {
    id: 41,
    customer_id: 22,
    station_id: null,
    weekday_start: '08:00',
    weekday_end: '17:00',
    saturday_start: '08:00',
    saturday_end: '12:00',
    sunday_start: null,
    sunday_end: null,
    timezone: '+07:00',
    version: 3,
    effective_from: '2026-12-01T08:00:00+07:00',
    holidays: [],
    can_edit: true,
    created_at: '2026-12-01T08:00:00+07:00',
    updated_at: '2026-12-01T08:00:00+07:00',
    ...overrides,
  };
}

type Body = Record<string, unknown>;

/**
 * Máy chủ giả theo #154: chỉ nhận `id` và `base_version` của bản mới nhất, bản có đổi thật mới
 * tăng `version` và đổi `id`. Mỗi GET danh sách làm đồng hồ giả nhích 1 giây, nên GET sau ghi
 * luôn mới hơn mốc ghi mà không chờ đồng hồ thật.
 */
function startServer(initial: WorkCalendarDto[]) {
  let nextId = 900;
  const server = {
    calendars: initial,
    gets: 0,
    writes: [] as Array<{ method: string; path: string; body: Body }>,
    /** Phản hồi dựng sẵn cho các lệnh ghi kế tiếp, thay cho cách xử lý thường. */
    nextWrites: [] as Array<() => Promise<unknown>>,
    /** Phản hồi dựng sẵn cho các GET danh sách kế tiếp. */
    nextGets: [] as Array<() => Promise<WorkCalendarDto[]>>,
    stations: () => Promise.resolve([{ id: 7, name: 'Trạm Bắc' }]),
    preferences: { screen_code: 'SLA-02', columns_json: null, filters_json: null } as Body,
    /** Lưu một thay đổi như một phiên bất kỳ, không ghi vào `writes`. */
    apply(id: number, baseVersion: unknown, patch: Partial<WorkCalendarDto>): WorkCalendarDto {
      const current = server.calendars.find((item) => item.id === id);
      if (current === undefined || current.version !== baseVersion) {
        throw new ApiRequestError(409, 'STALE_VERSION', 'raw stale', { current_version: 7654321 });
      }
      const next = { ...current, ...patch };
      const content = (item: WorkCalendarDto) =>
        JSON.stringify({ ...item, holidays: item.holidays.map(({ date, name }) => [date, name]) });
      if (content(next) === content(current)) {
        return current;
      }
      const saved = {
        ...next,
        id: nextId++,
        version: current.version + 1,
        effective_from: patch.effective_from ?? new Date().toISOString(),
      };
      server.calendars = server.calendars.map((item) => (item === current ? saved : item));
      return saved;
    },
  };

  const write = (method: string, path: string, body: Body): WorkCalendarDto => {
    const { base_version: baseVersion, calendar_id: calendarId, ...patch } = body;
    if (path === '/sla/holidays') {
      const holidays = (patch['holidays'] as HolidayInput[]).map((h) => holiday(h.date, h.name));
      return server.apply(calendarId as number, baseVersion, { ...patch, holidays });
    }
    if (method === 'PUT') {
      return server.apply(Number(path.split('/').at(-1)), baseVersion, patch);
    }
    const created = makeCalendar({ ...patch, id: nextId++, version: 1 });
    if (server.calendars.some((item) => scopeKey(item) === scopeKey(created))) {
      throw new ApiRequestError(409, 'CONFLICT', 'raw conflict', { field: 'scope' });
    }
    server.calendars = [...server.calendars, created];
    return created;
  };

  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (path === '/sla/calendars' && method === 'GET') {
      server.gets += 1;
      vi.setSystemTime(Date.now() + 1000);
      return server.nextGets.shift()?.() ?? Promise.resolve(server.calendars);
    }
    if (path.startsWith('/sla/')) {
      const body = opts?.body as Body;
      server.writes.push({ method, path, body });
      const prepared = server.nextWrites.shift();
      return prepared?.() ?? Promise.resolve().then(() => write(method, path, body));
    }
    if (path === '/stations') {
      return server.stations();
    }
    if (path === '/customers') {
      return Promise.resolve({ items: [{ id: 22, name: 'Ngân hàng A' }], total: 1 });
    }
    if (path.startsWith('/customers/')) {
      return path === '/customers/22'
        ? Promise.resolve({ id: 22, name: 'Ngân hàng A' })
        : Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw customer'));
    }
    if (method === 'PUT') {
      server.preferences = opts?.body as Body;
    }
    return Promise.resolve(server.preferences);
  });
  return server;
}

function renderPage(
  permissions: Permission[] = ['sla.manage', 'customer.view'],
  queryClient = createTestQueryClient(),
) {
  const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions }), scopeGeneration: 1 });
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <MemoryRouter initialEntries={['/lich-lam-viec']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <CalendarsPage />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return { ...view, session, queryClient };
}

const input = (testId: string) => screen.getByTestId<HTMLInputElement>(testId);
const change = (testId: string, value: string) =>
  fireEvent.change(input(testId), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pageHas = (text: string) => document.body.textContent?.includes(text) === true;
const dialogClosed = () =>
  waitForSafe(() => screen.queryByRole('dialog') === null, 'Lưu xong thì hộp phải đóng');

/** Bấm một thao tác trên dòng của phạm vi `key` khi bảng đã mở khóa. */
async function openRow(key: string, action: 'Sửa giờ làm' | 'Sửa ngày lễ') {
  const row = await screen.findByTestId(`sla-calendar-row-${key}`);
  const target = within(row).getByRole<HTMLButtonElement>('button', { name: new RegExp(action) });
  await waitForSafe(() => !target.disabled, 'Thao tác trên dòng phải mở khóa');
  fireEvent.click(target);
  await screen.findByRole('dialog');
}

const C = '22:-';
const LIST_KEY = ['sla', 'listCalendars', 5];
const ACTIONS = { hours: 'Sửa giờ làm', holidays: 'Sửa ngày lễ' } as const;
const KINDS = ['create', 'hours', 'holidays'] as const;

const createButton = () => screen.getByTestId<HTMLButtonElement>('sla-calendar-create-btn');

async function openKind(kind: (typeof KINDS)[number]) {
  if (kind === 'create') {
    await waitForSafe(() => !createButton().disabled, 'Nút tạo phải mở khóa');
    fireEvent.click(createButton());
    await screen.findByTestId('sla-calendar-scope');
  } else {
    await openRow(C, ACTIONS[kind]);
  }
}

async function saveHours() {
  await openKind('hours');
  change('sla-calendar-weekday_end', '18:00');
  fireEvent.click(button('Lưu'));
}

const denied = (status: number) =>
  new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'raw denied');

describe('SLA-02 CalendarsPage: sau khi ghi và khi nguồn bị từ chối', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
    clearScopedWriteState();
    media = mockMediaWidth(80);
    Element.prototype.scrollIntoView = vi.fn();
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    vi.useRealTimers();
    clearScopedWriteState();
    await i18n.changeLanguage('vi');
  });

  it('11-16.4c: S4 rời màn khi PUT đang chờ vẫn đánh dấu cũ lịch và nhật ký', async () => {
    const server = startServer([makeCalendar()]);
    const put = createDeferred<WorkCalendarDto>();
    server.nextWrites.push(() => put.promise);
    const queryClient = createTestQueryClient();
    const auditKey = ['audit', 'listAudit', 5, { page: 1, page_size: 50 }];
    queryClient.setQueryData(auditKey, { items: [] });
    const view = renderPage(undefined, queryClient);
    await saveHours();
    await waitForSafe(() => server.writes.length === 1, 'PUT phải đang chờ');
    view.unmount();
    await act(async () => {
      put.resolve(makeCalendar({ id: 42, version: 4, weekday_end: '18:00' }));
      await put.promise;
    });
    await waitForSafe(
      () =>
        [LIST_KEY, auditKey].every((key) => queryClient.getQueryState(key)?.isInvalidated === true),
      'Rời màn rồi ghi xong vẫn phải làm mới lịch và nhật ký',
    );
  });

  it.each([
    ['bằng', 0],
    ['nhỏ hơn', -1],
  ])(
    '11-16.5a: S5 GET sau ghi có mốc %s mốc ghi thì vẫn khóa, bấm Tải lại chỉ gọi thêm GET',
    async (_name, delta) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      await openKind('hours');
      const reload = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => reload.promise);
      const writtenAt = Date.now();
      change('sla-calendar-weekday_end', '18:00');
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => server.gets === 2, 'Ghi xong phải tự tải lại');
      vi.setSystemTime(writtenAt + delta);
      await act(async () => {
        reload.resolve(server.calendars);
        await reload.promise;
      });
      const state = queryClient.getQueryState(LIST_KEY);
      expectSafe(
        state?.fetchStatus === 'idle' &&
          !state.isInvalidated &&
          state.dataUpdatedAt === writtenAt + delta,
        'GET sau ghi phải xong đúng mốc đã đặt',
      );
      expect(createButton().disabled).toBe(true);

      fireEvent.click(await screen.findByTestId('sla-calendars-retry-reload'));
      await waitForSafe(() => !createButton().disabled, 'GET mới hơn mốc ghi thì mở khóa');
      expect(server.gets).toBe(3);
      expect(server.writes).toHaveLength(1);
    },
  );

  it('11-16.5b: S5 GET sau ghi lỗi thì báo đã lưu nhưng chưa tải lại, thử lại chỉ gọi thêm một GET', async () => {
    const server = startServer([makeCalendar()]);
    renderPage();
    await openKind('hours');
    server.nextGets.push(() =>
      Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
    );
    change('sla-calendar-weekday_end', '18:00');
    fireEvent.click(button('Lưu'));
    await screen.findByTestId('sla-calendars-awaiting-reload');
    expectSafe(
      pageHas('Đã lưu, chưa tải lại được danh sách lịch làm việc.') &&
        !pageHas('Máy chủ gặp sự cố'),
      'Phải tách "đã lưu" khỏi lỗi tải lại',
    );
    expect(server.gets).toBe(2);
    fireEvent.click(screen.getByTestId('sla-calendars-retry-reload'));
    await waitForSafe(() => server.gets === 3, 'Thử lại phải gọi thêm một GET');
    await waitForSafe(() => !createButton().disabled, 'Tải lại xong thì mở khóa');
    expect(screen.queryByTestId('sla-calendars-awaiting-reload')).toBeNull();
    expect(server.writes).toHaveLength(1);
  });

  it('11-16.5c: S5 rời màn lúc chờ tải lại rồi quay lại, GET xong thì mở khóa', async () => {
    const server = startServer([makeCalendar()]);
    const queryClient = createTestQueryClient();
    const first = renderPage(undefined, queryClient);
    await openKind('hours');
    const reload = createDeferred<WorkCalendarDto[]>();
    server.nextGets.push(
      () => reload.promise,
      () => reload.promise,
    );
    change('sla-calendar-weekday_end', '18:00');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    first.unmount();
    renderPage(undefined, queryClient);
    expect(createButton().disabled).toBe(true);
    await act(async () => {
      reload.resolve(server.calendars);
      await reload.promise;
    });
    await waitForSafe(() => !createButton().disabled, 'Quay lại màn, GET xong thì phải mở khóa');
    // Đã xác nhận thật: đánh dấu cũ về sau không đưa màn về pha chờ tải lại.
    await act(() => queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' }));
    expect(createButton().disabled).toBe(false);
  });

  it.each(KINDS.flatMap((kind) => [403, 404].map((status) => ({ kind, status }))))(
    '11-16.8a: S8 GET lịch trả $status khi đang mở hộp $kind: xóa cache, đóng hộp, thử lại không hiện lại nháp',
    async ({ kind, status }) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      await openKind(kind);
      server.nextGets.push(() => Promise.reject(denied(status)));
      await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
      await waitForSafe(
        () => queryClient.getQueryData(LIST_KEY) === undefined,
        '403/404 phải xóa cache danh sách lịch',
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByTestId(`sla-calendar-row-${C}`)).toBeNull();
      expect(createButton().disabled).toBe(true);

      fireEvent.click(button('Thử lại'));
      await screen.findByTestId(`sla-calendar-row-${C}`);
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each([403, 404])(
    '11-16.8b: S8 thông báo đã lưu mất khi GET trả %i, bấm Thử lại và GET mới lỗi 500 vẫn không hiện lại',
    async (status) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      await saveHours();
      await screen.findByTestId('sla-calendars-saved-notice');
      await waitForSafe(() => !createButton().disabled, 'Phải tải lại xong sau khi ghi');

      server.nextGets.push(() => Promise.reject(denied(status)));
      await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
      const noticeGone = () => screen.queryByTestId('sla-calendars-saved-notice') === null;
      await waitForSafe(noticeGone, 'Nguồn bị từ chối thì thông báo phải mất');

      const retry = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => retry.promise);
      const before = server.gets;
      fireEvent.click(button('Thử lại'));
      await waitForSafe(() => server.gets === before + 1, 'Thử lại phải phát GET');
      expectSafe(noticeGone(), 'GET thử lại đang chờ thì thông báo không được hiện lại');
      await act(async () => {
        retry.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
        await retry.promise.catch(() => {});
      });
      await waitForSafe(() => pageHas('Máy chủ gặp sự cố'), 'GET 500 phải hiện lỗi chung');
      expectSafe(noticeGone(), 'GET thử lại lỗi 500 thì thông báo không được hiện lại');
    },
  );

  it.each([403, 404])(
    '11-16.8c: S8 GET trả %i trước khi lệnh ghi báo thành công thì không hiện thông báo đã lưu',
    async (status) => {
      const server = startServer([makeCalendar()]);
      const pending = createDeferred<ScopedWriteResult<WorkCalendarDto>>();
      const original = slaQueries.useCalendarMutations;
      vi.spyOn(slaQueries, 'useCalendarMutations').mockImplementation(() => ({
        ...original(),
        update: () => pending.promise,
      }));
      const { queryClient } = renderPage();
      await saveHours();
      server.nextGets.push(() => Promise.reject(denied(status)));
      await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
      fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId(`sla-calendar-row-${C}`);
      await act(async () => {
        pending.resolve({ status: 'succeeded', data: makeCalendar(), writeCompletedAt: 1 });
        await pending.promise;
      });
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả');
      expect(screen.queryByTestId('sla-calendars-saved-notice')).toBeNull();
    },
  );

  it('11-16.7c: S7 thông báo đã lưu của phạm vi cũ mất khi đổi phạm vi', async () => {
    startServer([makeCalendar()]);
    const { session } = renderPage();
    await saveHours();
    await screen.findByTestId('sla-calendars-saved-notice');
    act(() => {
      session.bumpScopeGeneration();
      session.update({ scopeSeq: 1 });
    });
    expect(screen.queryByTestId('sla-calendars-saved-notice')).toBeNull();
  });
});
