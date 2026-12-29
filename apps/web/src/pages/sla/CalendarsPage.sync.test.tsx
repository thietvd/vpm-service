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
import type { CalendarFormModalProps, CalendarFormSubmitPayload } from './CalendarFormModal';
import type { HolidaysModalProps, HolidaysSubmitPayload } from './HolidaysModal';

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
  reactStrictMode = false,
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
    { reactStrictMode },
  );
  return { ...view, session, queryClient };
}

const input = (testId: string) => screen.getByTestId<HTMLInputElement>(testId);
const change = (testId: string, value: string) =>
  fireEvent.change(input(testId), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pageHas = (text: string) => document.body.textContent?.includes(text) === true;

/** Bấm một thao tác trên dòng của phạm vi `key` khi bảng đã mở khóa. */
async function openRow(key: string, action: 'Sửa giờ làm' | 'Sửa ngày lễ') {
  const row = await screen.findByTestId(`sla-calendar-row-${key}`);
  const target = within(row).getByRole<HTMLButtonElement>('button', { name: new RegExp(action) });
  await waitForSafe(() => !target.disabled, 'Thao tác trên dòng phải mở khóa');
  fireEvent.click(target);
  await screen.findByRole('dialog');
}

type AnyPayload = CalendarFormSubmitPayload | HolidaysSubmitPayload;
type AnyModalProps = Pick<
  CalendarFormModalProps,
  'openSeq' | 'onClose' | 'onLoadLatest' | 'onRetryBase'
>;
/** Props lần dựng gần nhất của hộp đang mở, để giữ callback của lượt trước. */
const modalSpy: { props: AnyModalProps | null; submit: ((payload: AnyPayload) => void) | null } = {
  props: null,
  submit: null,
};

vi.mock('./CalendarFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CalendarFormModal')>();
  return {
    ...actual,
    CalendarFormModal: function WrappedCalendarFormModal(props: CalendarFormModalProps) {
      modalSpy.props = props;
      modalSpy.submit = props.onSubmit as (payload: AnyPayload) => void;
      return <actual.CalendarFormModal {...props} />;
    },
  };
});

vi.mock('./HolidaysModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./HolidaysModal')>();
  return {
    ...actual,
    HolidaysModal: function WrappedHolidaysModal(props: HolidaysModalProps) {
      modalSpy.props = props;
      modalSpy.submit = props.onSubmit as (payload: AnyPayload) => void;
      return <actual.HolidaysModal {...props} />;
    },
  };
});

const C = '22:-';
const LIST_KEY = ['sla', 'listCalendars', 5];
const KINDS = ['create', 'hours', 'holidays'] as const;
type Kind = (typeof KINDS)[number];

const HOURS_INPUT = {
  weekday_start: '08:00',
  weekday_end: '18:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
};

/** Dữ liệu gửi hợp lệ của từng hộp, để ca chỉ kiểm lớp chặn của màn. */
function payloadFor(kind: Kind, openSeq: number): AnyPayload {
  switch (kind) {
    case 'create':
      return { kind, openSeq, input: { ...HOURS_INPUT, customer_id: null, station_id: 7 } };
    case 'hours':
      return { kind, openSeq, id: 41, input: { ...HOURS_INPUT, base_version: 3 } };
    case 'holidays':
      return { kind, openSeq, input: { calendar_id: 41, holidays: [], base_version: 3 } };
  }
}

const staleError = () =>
  new ApiRequestError(409, 'STALE_VERSION', 'raw stale', { current_version: 7654321 });

const createButton = () => screen.getByTestId<HTMLButtonElement>('sla-calendar-create-btn');

async function openKind(kind: Kind) {
  if (kind === 'create') {
    await waitForSafe(() => !createButton().disabled, 'Nút tạo phải mở khóa');
    fireEvent.click(createButton());
    await screen.findByTestId('sla-calendar-scope');
  } else {
    await openRow(C, kind === 'hours' ? 'Sửa giờ làm' : 'Sửa ngày lễ');
  }
}

/** Đổi một ô của hộp đang mở để nút Lưu mở. */
function makeDirty(kind: Exclude<Kind, 'create'>) {
  if (kind === 'hours') {
    change('sla-calendar-weekday_end', '18:00');
  } else {
    fireEvent.click(screen.getByTestId('sla-holiday-add'));
    change('sla-holiday-date-1', '2027-01-01');
    change('sla-holiday-name-1', 'Tết Dương lịch');
  }
}

/** Thay ba lệnh ghi bằng một hàm đếm, để không bị khóa ghi của lõi che mất lớp chặn ở màn. */
function mockWrites(overrides: { getScopeGeneration?: () => number } = {}) {
  const pending = createDeferred<ScopedWriteResult<WorkCalendarDto>>();
  const write = vi.fn(() => pending.promise);
  const original = slaQueries.useCalendarMutations;
  vi.spyOn(slaQueries, 'useCalendarMutations').mockImplementation(() => {
    const real = original();
    return {
      ...real,
      deps: { ...real.deps, ...overrides },
      create: write,
      update: write,
      updateHolidays: write,
    };
  });
  return { write, pending };
}

describe('SLA-02 CalendarsPage: kiểm ngay trước khi ghi và vòng đời hộp', () => {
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

  it.each(['hours', 'holidays'] as const)(
    '11-16.1a: %s mở khi GET mới chưa về thì chưa dựng nháp từ bản cũ',
    async (kind) => {
      const server = startServer([makeCalendar({ holidays: [holiday('2027-01-01', 'Bản cũ')] })]);
      // Cache còn bản cũ từ lần vào màn trước và đã quá hạn, nên vào lại màn thì phát GET mới.
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(LIST_KEY, server.calendars, { updatedAt: Date.now() - 60_000 });
      server.apply(41, 3, { weekday_end: '19:00', holidays: [holiday('2027-01-01', 'Bản mới')] });
      const fresh = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => fresh.promise);
      renderPage(undefined, queryClient);
      await waitForSafe(() => server.gets === 1, 'Vào lại màn phải phát GET mới');
      await openKind(kind);
      const field = kind === 'hours' ? 'sla-calendar-weekday_end' : 'sla-holiday-name-1';
      expect(screen.queryByTestId(field)).toBeNull();
      expect(button('Lưu').disabled).toBe(true);

      await act(async () => {
        fresh.resolve(server.calendars);
        await fresh.promise;
      });
      await screen.findByTestId(field);
      expect(input(field).value).toBe(kind === 'hours' ? '19:00' : 'Bản mới');
    },
  );

  it.each(KINDS)('11-16.1b: %s: hàm gửi của lượt mở trước không ghi ở lượt mới', async (kind) => {
    startServer([makeCalendar()]);
    const { write } = mockWrites();
    renderPage();
    await openKind(kind);
    const oldSubmit = modalSpy.submit!;
    const oldSeq = modalSpy.props!.openSeq;
    fireEvent.click(button('Hủy'));
    await openKind(kind);
    act(() => oldSubmit(payloadFor(kind, oldSeq)));
    expectSafe(write.mock.calls.length === 0, 'Callback gửi của lượt trước không được ghi');
    expectSafe(screen.queryByRole('dialog') !== null, 'Hộp của lượt mới phải còn mở');
  });

  it.each(KINDS)('11-16.1b: %s: hàm đóng của lượt mở trước không đóng hộp mới', async (kind) => {
    startServer([makeCalendar()]);
    renderPage();
    await openKind(kind);
    const oldClose = modalSpy.props!.onClose;
    fireEvent.click(button('Hủy'));
    await openKind(kind);
    act(() => oldClose());
    expectSafe(screen.queryByRole('dialog') !== null, 'Callback đóng cũ không được đóng hộp mới');
  });

  it.each(KINDS)(
    '11-16.1b: %s: nút Tải lại của lượt mở trước không phát GET ở lượt mới',
    async (kind) => {
      const server = startServer([makeCalendar()]);
      renderPage();
      await openKind(kind);
      const oldRetry = modalSpy.props!.onRetryBase;
      fireEvent.click(button('Hủy'));
      await openKind(kind);
      const before = server.gets;
      act(() => oldRetry());
      expectSafe(server.gets === before, 'Tải lại của lượt trước không được phát GET');
      act(() => modalSpy.props!.onRetryBase());
      expectSafe(server.gets === before + 1, 'Tải lại của lượt đang mở phải phát GET');
    },
  );

  it('11-16.1e: đổi thế hệ mà màn chưa dựng lại thì nút Tải lại trong hộp không phát GET', async () => {
    const server = startServer([makeCalendar()]);
    let liveScope = 1;
    mockWrites({ getScopeGeneration: () => liveScope });
    renderPage();
    await openKind('hours');
    const { props } = modalSpy;
    liveScope = 2;
    const before = server.gets;
    act(() => props!.onRetryBase());
    expectSafe(server.gets === before, 'Thế hệ đã đổi thì Tải lại không được phát GET');
  });

  it('11-16.1e: đổi thế hệ trong lúc tải bản mới sau 409 thì đóng hộp, không sang pha ghép', async () => {
    const server = startServer([makeCalendar()]);
    let liveScope = 1;
    const { pending } = mockWrites({ getScopeGeneration: () => liveScope });
    renderPage();
    await openKind('hours');
    makeDirty('hours');
    fireEvent.click(button('Lưu'));
    await act(async () => {
      pending.resolve({ status: 'error', error: staleError() });
      await pending.promise;
    });
    const latest = createDeferred<WorkCalendarDto[]>();
    server.nextGets.push(() => latest.promise);
    fireEvent.click(await screen.findByTestId('stale-load-latest'));
    await waitForSafe(() => pageHas('Đang tải bản mới nhất'), 'Phải sang pha đang tải');
    liveScope = 2;
    await act(async () => {
      latest.resolve(server.calendars);
      await latest.promise;
    });
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Đổi thế hệ phải đóng hộp');
    expectSafe(screen.queryByTestId('stale-merge') === null, 'Không được sang pha ghép');
  });

  it('11-16.1e: đổi thế hệ trong lúc hủy GET sau 409 thì đóng hộp, không báo xung đột', async () => {
    startServer([makeCalendar()]);
    let liveScope = 1;
    const { pending } = mockWrites({ getScopeGeneration: () => liveScope });
    const { queryClient } = renderPage();
    await openKind('hours');
    makeDirty('hours');
    const cancel = createDeferred<void>();
    const original = queryClient.cancelQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters, options) =>
      filters?.exact === true
        ? cancel.promise.then(() => original(filters, options))
        : original(filters, options),
    );
    fireEvent.click(button('Lưu'));
    await act(async () => {
      pending.resolve({ status: 'error', error: staleError() });
      await pending.promise;
    });
    liveScope = 2;
    await act(async () => {
      cancel.resolve();
      await cancel.promise;
    });
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Đổi thế hệ phải đóng hộp');
    expectSafe(screen.queryByTestId('stale-load-latest') === null, 'Không được báo xung đột');
  });

  it.each([
    { change: 'đổi thế hệ, khóa dựng lại với dữ liệu mới', marked: false, conflict: false },
    { change: 'màn đã gỡ', marked: true, conflict: false },
    { change: 'nguồn bị từ chối rồi tải lại nên hộp đã đóng', marked: true, conflict: false },
    { change: 'không có gì đổi', marked: true, conflict: true },
  ])(
    '#179-1: trong lúc hủy GET sau 409 mà $change: vẫn khóa gửi, đánh dấu cũ: $marked, báo xung đột: $conflict',
    async ({ change, marked, conflict }) => {
      const server = startServer([makeCalendar()]);
      let liveScope = 1;
      const { write, pending } = mockWrites({ getScopeGeneration: () => liveScope });
      const { queryClient, unmount } = renderPage();
      await openKind('hours');
      makeDirty('hours');
      const cancel = createDeferred<void>();
      const original = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters, options) =>
        filters?.exact === true
          ? cancel.promise.then(() => original(filters, options))
          : original(filters, options),
      );
      const { submit, props } = modalSpy;
      act(() => submit!(payloadFor('hours', props!.openSeq)));
      await act(async () => {
        pending.resolve({ status: 'error', error: staleError() });
        await pending.promise;
      });
      act(() => submit!(payloadFor('hours', props!.openSeq)));
      expectSafe(write.mock.calls.length === 1, 'Đang hủy GET thì vẫn phải khóa gửi');

      const state = () => queryClient.getQueryState(LIST_KEY);
      if (change.startsWith('đổi thế hệ')) {
        liveScope = 2;
        act(() => {
          queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
          queryClient.setQueryData(LIST_KEY, [makeCalendar({ weekday_end: '20:00' })]);
        });
      } else if (change === 'màn đã gỡ') {
        unmount();
      } else if (change.startsWith('nguồn bị từ chối')) {
        server.nextGets.push(() =>
          Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'raw denied')),
        );
        await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
        fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
        await screen.findByTestId(`sla-calendar-row-${C}`);
      }
      await waitForSafe(
        () => state()?.status === 'success' && state()?.fetchStatus === 'idle',
        'Nguồn phải ổn định trước khi hủy xong',
      );
      expect(state()?.isInvalidated).toBe(false);

      await act(async () => {
        cancel.resolve();
        await cancel.promise;
      });
      if (change !== 'màn đã gỡ') {
        await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả PUT');
      }
      expect(state()?.isInvalidated).toBe(marked);
      expect(screen.queryByTestId('stale-load-latest') !== null).toBe(conflict);
      expect(screen.queryByRole('dialog') !== null).toBe(conflict);
    },
  );

  describe('#179-5: 409 về khi màn đã gỡ, đã sang lượt khác hoặc đã đổi thế hệ', () => {
    /** Mở hộp giờ, gửi PUT và giữ phản hồi. `reject409` trả 409 cho PUT đó. */
    async function submitAndHold() {
      const server = startServer([makeCalendar()]);
      const scope = { live: 1 };
      const { pending } = mockWrites({ getScopeGeneration: () => scope.live });
      const view = renderPage();
      await openKind('hours');
      makeDirty('hours');
      fireEvent.click(button('Lưu'));
      const { queryClient } = view;
      return {
        ...view,
        server,
        scope,
        state: () => queryClient.getQueryState<WorkCalendarDto[]>(LIST_KEY),
        /** GET nền của khóa này, còn chờ đến khi ca cho về. */
        startGet: () => {
          const get = createDeferred<WorkCalendarDto[]>();
          void queryClient
            .fetchQuery({ queryKey: LIST_KEY, queryFn: () => get.promise })
            .catch(() => undefined);
          return get;
        },
        /** Danh sách bị 403 nên cache bị xóa và hộp đóng. */
        denyList: async () => {
          server.nextGets.push(() =>
            Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'raw denied')),
          );
          await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
          return screen.findByRole('button', { name: 'Thử lại' });
        },
        reject409: () =>
          act(async () => {
            pending.resolve({ status: 'error', error: staleError() });
            await pending.promise;
          }),
      };
    }

    it('màn đã gỡ: hủy GET còn chờ và đánh dấu cũ, GET đó về muộn không gỡ dấu', async () => {
      const { unmount, startGet, reject409, state } = await submitAndHold();
      unmount();
      const get = startGet();
      expect(state()?.fetchStatus).toBe('fetching');
      await reject409();
      await waitForSafe(() => state()?.isInvalidated === true, 'Phải đánh dấu cache cũ');
      expect(state()?.fetchStatus).toBe('idle');
      await act(async () => {
        get.resolve([makeCalendar()]);
        await get.promise;
      });
      expect(state()?.isInvalidated).toBe(true);
    });

    it('nguồn bị từ chối rồi tải lại nên hộp đã đóng: đánh dấu cũ, không đụng giao diện', async () => {
      const { denyList, reject409, state } = await submitAndHold();
      fireEvent.click(await denyList());
      await screen.findByTestId(`sla-calendar-row-${C}`);
      expect(state()?.isInvalidated).toBe(false);
      await reject409();
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả PUT');
      expect(state()?.isInvalidated).toBe(true);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByTestId('stale-load-latest')).toBeNull();
    });

    it('đã đổi thế hệ: không hủy GET và không đánh dấu cache của thế hệ mới', async () => {
      const { queryClient, scope, server, reject409, state } = await submitAndHold();
      // Khóa dựng lại thì màn tự phát GET mới, còn chờ khi 409 của thế hệ cũ về.
      const get = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => get.promise);
      scope.live = 2;
      act(() => {
        queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
        queryClient.setQueryData(LIST_KEY, [makeCalendar()]);
      });
      await waitForSafe(() => state()?.fetchStatus === 'fetching', 'Thế hệ mới phải tải lại');
      await reject409();
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả PUT');
      expect(state()?.fetchStatus).toBe('fetching');
      expect(state()?.isInvalidated).toBe(false);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => {
        get.resolve([makeCalendar()]);
        await get.promise;
      });
    });

    it('cache đã bị xóa vì mất quyền: không dựng lại, 0 GET', async () => {
      const { denyList, reject409, server, state } = await submitAndHold();
      const retry = await denyList();
      const before = server.gets;
      await reject409();
      expectSafe(state()?.data === undefined, 'Cache đã xóa thì không được có lại dữ liệu');
      expect(server.gets).toBe(before);
      fireEvent.click(retry);
      await waitForSafe(() => !createButton().disabled, 'Thử lại được thì màn phải mở khóa');
    });

    it('mất quyền rồi đang thử lại, chưa có dữ liệu: thay GET còn chờ bằng GET mới, không kẹt đang tải', async () => {
      const { denyList, reject409, server } = await submitAndHold();
      const retry = await denyList();
      const held = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => held.promise);
      const before = server.gets;
      fireEvent.click(retry);
      await waitForSafe(() => server.gets === before + 1, 'Thử lại phải phát GET');
      await reject409();
      await waitForSafe(() => server.gets === before + 2, 'GET phát trước 409 phải được thay');
      await waitForSafe(() => !createButton().disabled, 'GET mới về thì màn phải mở khóa');
    });
  });

  it('11-16.1b: hàm tải bản mới của lượt mở trước không phát GET ở lượt mới', async () => {
    const server = startServer([makeCalendar()]);
    renderPage();
    await openKind('hours');
    const oldLoad = modalSpy.props!.onLoadLatest;
    fireEvent.click(button('Hủy'));
    await openKind('hours');
    const before = server.gets;
    await act(async () => {
      await oldLoad();
    });
    expect(server.gets).toBe(before);
  });

  it('11-16.1e: đổi thế hệ mà màn chưa dựng lại thì Tải bản mới không phát GET, đóng hộp', async () => {
    const server = startServer([makeCalendar()]);
    let liveScope = 1;
    const { pending } = mockWrites({ getScopeGeneration: () => liveScope });
    renderPage();
    await openKind('hours');
    makeDirty('hours');
    fireEvent.click(button('Lưu'));
    await act(async () => {
      pending.resolve({ status: 'error', error: staleError() });
      await pending.promise;
    });
    const loadButton = await screen.findByTestId('stale-load-latest');
    liveScope = 2;
    const before = server.gets;
    fireEvent.click(loadButton);
    expect(server.gets).toBe(before);
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Đổi thế hệ phải đóng hộp');
  });

  it.each([
    {
      name: 'thành công',
      settle: (get: PromiseWithResolvers<WorkCalendarDto[]>) => get.resolve([]),
    },
    {
      name: 'lỗi',
      settle: (get: PromiseWithResolvers<WorkCalendarDto[]>) => get.reject(new Error('GET lỗi')),
    },
  ])(
    '11-16.1b: đóng hộp khi đang tải bản mới, GET về $name thì báo hết hiệu lực, không phải lỗi hay không còn',
    async ({ settle }) => {
      const server = startServer([makeCalendar()]);
      renderPage();
      await openKind('hours');
      const get = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => get.promise);
      const before = server.gets;
      let outcome = 'đang chờ';
      const load = modalSpy.props!.onLoadLatest;
      act(() => {
        void load().then(
          (latest) => {
            outcome = latest === undefined ? 'hết hiệu lực' : 'có kết quả';
          },
          () => {
            outcome = 'lỗi';
          },
        );
      });
      await waitForSafe(() => server.gets === before + 1, 'Phải phát GET');
      fireEvent.click(button('Hủy'));
      settle(get);
      await waitForSafe(() => outcome !== 'đang chờ', 'Lần tải phải kết thúc');
      expect(outcome).toBe('hết hiệu lực');
    },
  );

  it.each(
    KINDS.flatMap((kind) =>
      ['đánh dấu cũ', 'đang tải lại', 'vừa lỗi'].map((source) => ({ kind, source })),
    ),
  )(
    '11-16.1c: $kind: nguồn $source ngay trước khi gửi thì 0 lệnh ghi, còn nháp, có nút Tải lại',
    async ({ kind, source }) => {
      const server = startServer([makeCalendar()]);
      const { write } = mockWrites();
      const { queryClient } = renderPage();
      await openKind(kind);
      if (kind !== 'create') {
        makeDirty(kind);
      }
      const { submit, props } = modalSpy;
      const pendingGet = createDeferred<WorkCalendarDto[]>();
      await act(async () => {
        if (source === 'đánh dấu cũ') {
          await queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' });
        } else if (source === 'đang tải lại') {
          server.nextGets.push(() => pendingGet.promise);
          void queryClient.refetchQueries({ queryKey: LIST_KEY });
          await Promise.resolve();
        } else {
          server.nextGets.push(() =>
            Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
          );
          await queryClient.refetchQueries({ queryKey: LIST_KEY });
        }
      });
      act(() => submit!(payloadFor(kind, props!.openSeq)));
      expectSafe(write.mock.calls.length === 0, 'Nguồn không còn mới thì không được ghi');
      expect(button('Lưu').disabled).toBe(true);
      if (kind === 'hours') {
        expect(input('sla-calendar-weekday_end').value).toBe('18:00');
      }
      if (kind === 'holidays') {
        expect(input('sla-holiday-name-1').value).toBe('Tết Dương lịch');
      }

      if (source === 'đang tải lại') {
        await waitForSafe(
          () => screen.queryByTestId('sla-calendar-retry-base') !== null,
          'Nguồn đang tải thì phải có nút Tải lại',
        );
        await act(async () => {
          pendingGet.resolve(server.calendars);
          await pendingGet.promise;
        });
      } else {
        fireEvent.click(await screen.findByTestId('sla-calendar-retry-base'));
      }
      await waitForSafe(() => !button('Lưu').disabled, 'Tải lại xong thì nút Lưu phải mở');
    },
  );

  it.each(KINDS)(
    'U-03: %s: có nháp mà nguồn đang tải thì báo đang tải, nút khóa; GET lỗi thì yêu cầu tải lại, vi/en',
    async (kind) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      await openKind(kind);
      const unavailable =
        kind === 'create'
          ? { vi: 'Chưa có danh sách lịch mới nhất', en: 'The latest calendar list is not' }
          : { vi: 'Chưa có bản mới nhất của lịch này', en: 'The latest version of this calendar' };
      /** Câu trong khối Tải lại, cùng trạng thái khóa của nút. */
      const block = () => {
        const retry = screen.queryByTestId<HTMLButtonElement>('sla-calendar-retry-base');
        const text = retry?.closest('[role="alert"]')?.textContent ?? '';
        return { has: (part: string) => text.includes(part), locked: retry?.disabled };
      };
      const isLoading = (loading: string, reload: string) =>
        block().has(loading) && !block().has(reload) && block().locked === true;
      const isUnavailable = (loading: string, reload: string) =>
        block().has(reload) && !block().has(loading) && block().locked === false;
      const switchTo = (lang: 'vi' | 'en') =>
        act(async () => {
          await i18n.changeLanguage(lang);
        });

      const get = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => get.promise);
      act(() => {
        void queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      await waitForSafe(() => block().locked !== undefined, 'Phải hiện khối Tải lại');
      expectSafe(isLoading('Đang tải...', unavailable.vi), 'Đang tải: câu vi và nút khóa');
      await switchTo('en');
      expectSafe(isLoading('Loading...', unavailable.en), 'Đang tải: câu en và nút khóa');

      await act(async () => {
        get.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
        await get.promise.catch(() => undefined);
      });
      await waitForSafe(() => block().locked === false, 'GET lỗi thì nút Tải lại phải mở');
      expectSafe(isUnavailable('Loading...', unavailable.en), 'GET lỗi: câu en, nút bấm được');
      await switchTo('vi');
      expectSafe(isUnavailable('Đang tải...', unavailable.vi), 'GET lỗi: câu vi, nút bấm được');
    },
  );

  it.each(
    (['hours', 'holidays'] as const).flatMap((kind) =>
      ['đã có nháp', 'chưa dựng nháp'].map((draft) => ({ kind, draft })),
    ),
  )(
    'U-03: $kind, $draft: tiêu điểm khi bấm Thử lại, lúc tải, lúc tải lỗi và lúc tải xong',
    async ({ kind, draft }) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      const field = kind === 'hours' ? 'sla-calendar-weekday_end' : 'sla-holiday-add';
      const markStale = () =>
        act(() => queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' }));
      if (draft === 'đã có nháp') {
        await openKind(kind);
        await screen.findByTestId(field);
        await markStale();
      } else {
        await screen.findByTestId(`sla-calendar-row-${C}`);
        await markStale();
        await openKind(kind);
      }

      const retry = () => screen.queryByTestId<HTMLButtonElement>('sla-calendar-retry-base');
      const canRetry = () => retry()?.disabled === false;
      const inDialog = () => screen.getByRole('dialog').contains(document.activeElement);
      /** Bấm nút đang giữ tiêu điểm, trả hàm kết thúc lần tải. */
      const pressRetry = async () => {
        const get = createDeferred<WorkCalendarDto[]>();
        server.nextGets.push(() => get.promise);
        const before = server.gets;
        fireEvent.click(document.activeElement!);
        await waitForSafe(() => server.gets === before + 1 && !canRetry(), 'Phải tải và khóa nút');
        // Trình duyệt thật bỏ tiêu điểm khỏi phần tử bị khóa, jsdom thì không: phải ở chỗ dùng được.
        expectSafe(
          inDialog() && !document.activeElement!.matches(':disabled'),
          'Đang tải thì tiêu điểm phải ở phần tử còn dùng được trong hộp',
        );
        return (outcome: 'lỗi' | 'xong') =>
          act(async () => {
            if (outcome === 'lỗi') {
              get.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
            } else {
              get.resolve(server.calendars);
            }
            await get.promise.catch(() => undefined);
          });
      };

      await waitForSafe(canRetry, 'Phải hiện nút Thử lại');
      act(() => retry()!.focus());
      let finish = await pressRetry();
      await finish('lỗi');
      await waitForSafe(canRetry, 'Tải lỗi thì nút phải mở lại');
      expectSafe(document.activeElement === retry(), 'Tải lỗi thì tiêu điểm phải ở nút Thử lại');

      finish = await pressRetry();
      const elsewhere = button('Hủy');
      act(() => elsewhere.focus());
      await finish('lỗi');
      await waitForSafe(canRetry, 'Tải lỗi lần hai thì nút phải mở lại');
      expectSafe(
        document.activeElement === elsewhere,
        'Người dùng đã sang chỗ khác thì không được giành lại tiêu điểm',
      );
      // Danh sách tự tải lại khi tiêu điểm không ở nút.
      const background = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => background.promise);
      act(() => {
        void queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      await waitForSafe(() => !canRetry(), 'Tự tải lại thì nút phải khóa');
      await act(async () => {
        background.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
        await background.promise.catch(() => undefined);
      });
      await waitForSafe(canRetry, 'Tự tải lại lỗi thì nút phải mở lại');
      expectSafe(
        document.activeElement === elsewhere,
        'Danh sách tự tải lại thì không được lấy tiêu điểm của người dùng',
      );

      act(() => retry()!.focus());
      finish = await pressRetry();
      await finish('xong');
      await screen.findByTestId(field);
      await waitForSafe(() => retry() === null, 'Tải xong thì khối Thử lại phải biến mất');
      expectSafe(inDialog(), 'Tải xong thì tiêu điểm phải vẫn trong hộp');
    },
  );

  it.each(
    (['hours', 'holidays'] as const).flatMap((kind) =>
      (['nút Thử lại', 'khung hộp'] as const).flatMap((holder) =>
        (['sau khi đóng', 'sau khi mở hộp khác'] as const).map((when) => ({ kind, holder, when })),
      ),
    ),
  )(
    'U-03: [Hồi quy] $kind: Escape khi $holder giữ tiêu điểm, GET về $when thì không lấy tiêu điểm của người dùng',
    async ({ kind, holder, when }) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage();
      await openKind(kind);
      await screen.findByTestId(kind === 'hours' ? 'sla-calendar-weekday_end' : 'sla-holiday-add');
      await act(() => queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' }));
      const retry = await screen.findByTestId<HTMLButtonElement>('sla-calendar-retry-base');
      act(() => retry.focus());

      const get = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => get.promise);
      const before = server.gets;
      const dialog = screen.getByRole('dialog');
      if (holder === 'khung hộp') {
        fireEvent.click(retry);
        await waitForSafe(() => server.gets === before + 1, 'Bấm Thử lại phải phát GET');
        expectSafe(document.activeElement === dialog, 'Đang tải thì khung hộp phải giữ tiêu điểm');
      } else {
        expectSafe(document.activeElement === retry, 'Nút Thử lại phải đang giữ tiêu điểm');
      }
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'Escape phải đóng hộp');
      if (holder === 'nút Thử lại') {
        act(() => {
          void queryClient.refetchQueries({ queryKey: LIST_KEY });
        });
        await waitForSafe(() => server.gets === before + 1, 'Danh sách phải tự tải lại');
      }

      let target: HTMLElement = button('Cột hiển thị');
      if (when === 'sau khi mở hộp khác') {
        await openKind('create');
        target = button('Hủy');
      }
      act(() => target.focus());
      await act(async () => {
        get.resolve(server.calendars);
        await get.promise;
      });
      await waitForSafe(
        () => queryClient.getQueryState(LIST_KEY)?.fetchStatus === 'idle',
        'GET phải xong',
      );
      expectSafe(document.activeElement === target, 'Tiêu điểm phải ở chỗ người dùng đã chọn');
    },
  );

  describe('#179-6: đóng hộp thì trả tiêu điểm', () => {
    const heading = () => screen.getByRole('heading', { level: 1 });
    const isFocused = (element: Element) => document.activeElement === element;

    /** Mở hộp từ đúng nút đang giữ tiêu điểm, chờ Mantine đưa tiêu điểm vào hộp. Trả nút đó. */
    async function openFromButton(kind: Kind): Promise<HTMLButtonElement> {
      let opener: HTMLButtonElement;
      if (kind === 'create') {
        await waitForSafe(() => !createButton().disabled, 'Nút tạo phải mở khóa');
        opener = createButton();
      } else {
        const row = await screen.findByTestId(`sla-calendar-row-${C}`);
        const name = kind === 'hours' ? /Sửa giờ làm/ : /Sửa ngày lễ/;
        opener = within(row).getByRole<HTMLButtonElement>('button', { name });
        await waitForSafe(() => !opener.disabled, 'Thao tác trên dòng phải mở khóa');
      }
      act(() => opener.focus());
      fireEvent.click(opener);
      await waitForSafe(
        () => screen.queryByRole('dialog')?.contains(document.activeElement) === true,
        'Mở hộp thì tiêu điểm phải vào hộp',
      );
      return opener;
    }

    const CLOSERS = {
      Escape: () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' }),
      'nút X': () => fireEvent.click(button('Đóng')),
      Hủy: () => fireEvent.click(button('Hủy')),
    };

    it.each(
      KINDS.flatMap((kind) =>
        (['Escape', 'nút X', 'Hủy'] as const).flatMap((how) =>
          [false, true].map((strict) => ({ kind, how, strict })),
        ),
      ),
    )(
      '$kind: đóng bằng $how thì về nút đã mở hộp, StrictMode: $strict',
      async ({ kind, how, strict }) => {
        startServer([makeCalendar()]);
        renderPage(undefined, undefined, strict);
        await screen.findByTestId(`sla-calendar-row-${C}`);
        expectSafe(isFocused(document.body), 'Vào màn thì không được tự lấy tiêu điểm');
        const opener = await openFromButton(kind);
        CLOSERS[how]();
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp phải đóng');
        expectSafe(isFocused(opener), 'Tiêu điểm phải về nút đã mở hộp');
      },
    );

    it.each(['hours', 'holidays'] as const)(
      '%s: lưu xong mà nút đã mở hộp còn khóa chờ tải lại thì về tiêu đề màn, tải xong vẫn ở đó',
      async (kind) => {
        const server = startServer([makeCalendar()]);
        renderPage();
        const opener = await openFromButton(kind);
        makeDirty(kind);
        const reload = createDeferred<WorkCalendarDto[]>();
        server.nextGets.push(() => reload.promise);
        fireEvent.click(button('Lưu'));
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Lưu xong hộp phải đóng');
        expect(opener.disabled).toBe(true);
        expectSafe(isFocused(heading()), 'Tiêu điểm phải về tiêu đề màn');
        await act(async () => {
          reload.resolve(server.calendars);
          await reload.promise;
        });
        await waitForSafe(() => !createButton().disabled, 'Tải xong thì màn phải mở khóa');
        expectSafe(isFocused(heading()), 'Tải xong không được dời tiêu điểm');
      },
    );

    it.each(['hours', 'holidays'] as const)(
      '%s: dòng của nút đã mở hộp không còn thì về tiêu đề màn',
      async (kind) => {
        startServer([makeCalendar()]);
        const { queryClient } = renderPage();
        const opener = await openFromButton(kind);
        act(() => {
          queryClient.setQueryData(LIST_KEY, [makeCalendar({ customer_id: 23 })]);
        });
        await waitForSafe(() => !opener.isConnected, 'Dòng cũ phải bị gỡ');
        CLOSERS['Hủy']();
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp phải đóng');
        expectSafe(isFocused(heading()), 'Tiêu điểm phải về tiêu đề màn');
      },
    );

    it('người dùng đã sang chỗ khác lúc hộp đóng thì giữ nguyên chỗ đó', async () => {
      startServer([makeCalendar()]);
      renderPage();
      await openFromButton('hours');
      const elsewhere = createButton();
      act(() => elsewhere.focus());
      act(() => modalSpy.props!.onClose());
      expect(screen.queryByRole('dialog')).toBeNull();
      expectSafe(isFocused(elsewhere), 'Không được giành tiêu điểm của người dùng');
    });

    it('hộp khác đang mở thì không đưa tiêu điểm ra ngoài hộp đó', async () => {
      startServer([makeCalendar()]);
      renderPage();
      await openFromButton('hours');
      const { props } = modalSpy;
      fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị', hidden: true }));
      const other = () => screen.queryByRole('dialog', { name: 'Cột hiển thị' });
      await waitForSafe(
        () => other()?.contains(document.activeElement) === true,
        'Phải mở hộp cột',
      );
      act(() => (document.activeElement as HTMLElement).blur());
      act(() => props!.onClose());
      expect(screen.queryAllByRole('dialog')).toHaveLength(1);
      expectSafe(isFocused(document.body), 'Không được đưa tiêu điểm ra sau hộp đang mở');
    });

    it('rời hẳn màn khi hộp đang mở thì không đặt tiêu điểm', async () => {
      startServer([makeCalendar()]);
      const { unmount } = renderPage();
      await openFromButton('hours');
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      unmount();
      await act(() => Promise.resolve());
      expect(focus.mock.calls.length).toBe(0);
    });
  });

  it.each(['hours', 'holidays'] as const)(
    '11-16.1d: %s: lịch không còn trong danh sách ngay trước khi gửi thì 0 lệnh ghi',
    async (kind) => {
      startServer([makeCalendar()]);
      const { write } = mockWrites();
      const { queryClient } = renderPage();
      await openKind(kind);
      const { submit, props } = modalSpy;
      act(() => {
        queryClient.setQueryData(LIST_KEY, []);
      });
      act(() => submit!(payloadFor(kind, props!.openSeq)));
      expectSafe(write.mock.calls.length === 0, 'Lịch không còn thì không được ghi');
      expect(button('Lưu').disabled).toBe(true);
    },
  );

  it('11-16.1e: đổi thế hệ mà màn chưa dựng lại thì hàm gửi không ghi', async () => {
    startServer([makeCalendar()]);
    let liveScope = 1;
    const { write } = mockWrites({ getScopeGeneration: () => liveScope });
    renderPage();
    await openKind('hours');
    const { submit, props } = modalSpy;
    liveScope = 2;
    act(() => submit!(payloadFor('hours', props!.openSeq)));
    expectSafe(write.mock.calls.length === 0, 'Thế hệ đã đổi thì không được ghi');
  });

  it('11-16.2a: S2 tải nền mang về bản 4 khi đang sửa giờ: nháp giữ nguyên, body vẫn id và phiên bản lúc mở', async () => {
    const server = startServer([makeCalendar()]);
    const { queryClient } = renderPage();
    await openKind('hours');
    makeDirty('hours');
    act(() => {
      queryClient.setQueryData(LIST_KEY, [
        makeCalendar({ id: 77, version: 4, weekday_end: '20:00' }),
      ]);
    });
    expect(input('sla-calendar-weekday_end').value).toBe('18:00');
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 1, 'Phải gửi một PUT');
    expect(server.writes[0]!.path).toBe('/sla/calendars/41');
    expect(server.writes[0]!.body['base_version']).toBe(3);
  });

  it('11-16.2b: S2 tải nền mang về bản 4 khi đang sửa ngày lễ: nháp giữ nguyên, body vẫn id và phiên bản lúc mở', async () => {
    const server = startServer([makeCalendar()]);
    const { queryClient } = renderPage();
    await openKind('holidays');
    makeDirty('holidays');
    act(() => {
      queryClient.setQueryData(LIST_KEY, [makeCalendar({ id: 77, version: 4 })]);
    });
    expect(input('sla-holiday-name-1').value).toBe('Tết Dương lịch');
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 1, 'Phải gửi một PUT');
    expect(server.writes[0]!.body).toStrictEqual({
      calendar_id: 41,
      base_version: 3,
      holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
    });
  });

  it.each(KINDS)(
    '11-16.4a: S4 %s: gửi lặp khi lệnh chưa xong thì chỉ một lệnh ghi',
    async (kind) => {
      startServer([makeCalendar()]);
      const { write } = mockWrites();
      renderPage();
      await openKind(kind);
      const { submit, props } = modalSpy;
      act(() => {
        submit!(payloadFor(kind, props!.openSeq));
        submit!(payloadFor(kind, props!.openSeq));
      });
      expectSafe(write.mock.calls.length === 1, 'Gửi lặp chỉ được một lệnh ghi');
      act(() => props!.onClose());
      expectSafe(screen.queryByRole('dialog') !== null, 'Đang ghi thì không đóng được hộp');
    },
  );

  it('11-16.4b: S4 màn đã gỡ thì hàm gửi còn giữ không ghi', async () => {
    startServer([makeCalendar()]);
    const { write } = mockWrites();
    const view = renderPage();
    await openKind('hours');
    const { submit, props } = modalSpy;
    view.unmount();
    act(() => submit!(payloadFor('hours', props!.openSeq)));
    expectSafe(write.mock.calls.length === 0, 'Màn đã gỡ thì không được ghi');
  });

  it('11-16.7a: S7 đổi phạm vi khi lệnh đang chờ thì đóng hộp ngay lúc dựng lại', async () => {
    startServer([makeCalendar()]);
    mockWrites();
    const { session } = renderPage();
    await openKind('hours');
    makeDirty('hours');
    fireEvent.click(button('Lưu'));
    act(() => {
      session.bumpScopeGeneration();
      session.update({ scopeSeq: 1 });
    });
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Đổi phạm vi phải đóng hộp');
  });

  it.each([
    {
      name: 'lỗi',
      result: { status: 'error', error: new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500') },
    },
    {
      name: 'thành công',
      result: { status: 'succeeded', data: makeCalendar(), writeCompletedAt: 1 },
    },
  ] satisfies Array<{ name: string; result: ScopedWriteResult<WorkCalendarDto> }>)(
    '11-16.7b: S7 kết quả $name về sau khi thế hệ đổi mà màn chưa dựng lại: đóng hộp, không báo gì',
    async ({ result }) => {
      startServer([makeCalendar()]);
      let liveScope = 1;
      const { pending } = mockWrites({ getScopeGeneration: () => liveScope });
      renderPage();
      await openKind('hours');
      makeDirty('hours');
      fireEvent.click(button('Lưu'));
      expect(createButton().disabled).toBe(true);
      liveScope = 2;
      await act(async () => {
        pending.resolve(result);
        await pending.promise;
      });
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả');
      expectSafe(
        !pageHas('Máy chủ gặp sự cố') &&
          screen.queryByTestId('sla-calendars-saved-notice') === null,
        'Kết quả của phạm vi cũ không được hiện',
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );
});
