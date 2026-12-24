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
import { createDeferred } from '../../../test/helpers/deferred';
import type { StaleVersionPanelProps } from './StaleVersionPanel';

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

/** Bấm một thao tác trên dòng của phạm vi `key` khi bảng đã mở khóa. */
async function openRow(key: string, action: 'Sửa giờ làm' | 'Sửa ngày lễ') {
  const row = await screen.findByTestId(`sla-calendar-row-${key}`);
  const target = within(row).getByRole<HTMLButtonElement>('button', { name: new RegExp(action) });
  await waitForSafe(() => !target.disabled, 'Thao tác trên dòng phải mở khóa');
  fireEvent.click(target);
  await screen.findByRole('dialog');
}

const panelSpy: { props: StaleVersionPanelProps | null } = { props: null };

vi.mock('./StaleVersionPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./StaleVersionPanel')>();
  return {
    ...actual,
    StaleVersionPanel: function WrappedStaleVersionPanel(props: StaleVersionPanelProps) {
      panelSpy.props = props;
      return <actual.StaleVersionPanel {...props} />;
    },
  };
});

const C = '22:-';
const LIST_KEY = ['sla', 'listCalendars', 5];
const TET = '2027-01-01';

/** Hàm gửi mà React đang gắn vào biểu mẫu, để gọi lại sau khi hộp đã sang lượt nháp khác. */
function holdFormSubmit(): () => void {
  const form = screen.getByRole('dialog').querySelector('form')!;
  const propsKey = Object.keys(form).find((key) => key.startsWith('__reactProps$'));
  const props = (form as unknown as Record<string, unknown>)[propsKey!] as {
    onSubmit: (event: { preventDefault: () => void }) => void;
  };
  return () => props.onSubmit({ preventDefault: () => {} });
}

/** Hai hộp cùng vòng đời xung đột, khác nhau ở ô bị đụng, ô sửa thêm và đường dẫn xung đột. */
const HOURS = {
  name: 'giờ làm',
  action: 'Sửa giờ làm',
  field: 'sla-calendar-weekday_end',
  mine: '18:00',
  theirs: '19:00',
  latest: '20:00',
  path: 'weekday',
  extra: 'sla-calendar-saturday_end',
  extraValue: '11:00',
  patch: (value: string): Partial<WorkCalendarDto> => ({ weekday_end: value }),
} as const;
const HOLIDAYS = {
  name: 'ngày lễ',
  action: 'Sửa ngày lễ',
  field: 'sla-holiday-name-1',
  mine: 'Tên của tôi',
  theirs: 'Tên của họ',
  latest: 'Tên lần ba',
  path: TET,
  extra: 'sla-holiday-name-2',
  extraValue: 'Tên sửa thêm',
  patch: (value: string): Partial<WorkCalendarDto> => ({
    holidays: [holiday(TET, value), holiday('2027-04-30', 'Ngày Thống nhất')],
  }),
} as const;

describe.each([HOURS, HOLIDAYS])('SLA-02 vòng đời xung đột của hộp $name', (box) => {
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

  /** Mở hộp trên bản 3, phiên khác lưu `theirs`, tôi sửa đúng ô đó và bấm Lưu. */
  async function conflict() {
    const server = startServer([
      makeCalendar({ holidays: box.patch('Tết Dương lịch').holidays ?? [] }),
    ]);
    const view = renderPage();
    await openRow(C, box.action);
    await screen.findByTestId(box.field);
    const before409 = server.calendars;
    server.apply(41, 3, box.patch(box.theirs));
    change(box.field, box.mine);
    const oldSave = holdFormSubmit();
    fireEvent.click(button('Lưu'));
    await screen.findByTestId('stale-load-latest');
    return { server, oldSave, before409, ...view };
  }

  const loadLatest = async () => {
    fireEvent.click(await screen.findByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
  };

  it.each(['Bỏ', 'Ghép', 'Lưu', 'Tải bản mới'] as const)(
    '11-11: gọi lại %s giữ từ trước khi ghép: nháp và trạng thái không đổi, không thêm yêu cầu',
    async (held) => {
      const { server, oldSave } = await conflict();
      const oldLoad = panelSpy.props!.onLoadLatest;
      await loadLatest();
      const { onDiscard, onMerge } = panelSpy.props!;
      const callOld = { Bỏ: onDiscard, Ghép: onMerge, Lưu: oldSave, 'Tải bản mới': oldLoad }[held];
      fireEvent.click(screen.getByTestId('stale-merge'));
      fireEvent.click(await screen.findByTestId(`stale-choose-mine-${box.path}`));
      change(box.extra, box.extraValue);
      const gets = server.gets;
      await act(async () => {
        callOld();
        await Promise.resolve();
      });
      expect(input(box.field).value).toBe(box.mine);
      expect(input(box.extra).value).toBe(box.extraValue);
      expect(button('Lưu').disabled).toBe(false);
      expect(server.writes).toHaveLength(1);
      expect(server.gets).toBe(gets);
    },
  );

  it('11-11: gọi lại Chọn của lần ghép trước sau lần ghép thứ hai: nháp không đổi, Lưu vẫn khóa', async () => {
    const { server } = await conflict();
    await loadLatest();
    fireEvent.click(screen.getByTestId('stale-merge'));
    await screen.findByTestId(`stale-choose-mine-${box.path}`);
    const oldChoose = panelSpy.props!.onResolveConflict;
    fireEvent.click(screen.getByTestId(`stale-choose-mine-${box.path}`));
    server.apply(900, 4, box.patch(box.latest));
    fireEvent.click(button('Lưu'));
    await loadLatest();
    fireEvent.click(screen.getByTestId('stale-merge'));
    await screen.findByTestId(`stale-choose-mine-${box.path}`);
    const before = input(box.field).value;
    act(() => oldChoose(box.path, 'theirs'));
    expect(input(box.field).value).toBe(before);
    expect(button('Lưu').disabled).toBe(true);
    expect(server.writes).toHaveLength(2);
  });

  it('11-11.5: GET tải bản mới bị hủy thì không nhận bản cũ khôi phục từ cache, còn nháp, thử lại được', async () => {
    const { server, queryClient, before409 } = await conflict();
    // Một GET phát từ trước khi phiên kia lưu về muộn, làm cache trông như còn mới.
    server.nextGets.push(() => Promise.resolve(before409));
    await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
    const held = createDeferred<WorkCalendarDto[]>();
    server.nextGets.push(() => held.promise);
    const gets = server.gets;
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await waitForSafe(() => server.gets === gets + 1, 'Phải phát GET tải bản mới');
    await act(() => queryClient.cancelQueries({ queryKey: ['sla'] }));
    await waitForSafe(
      () =>
        screen.queryByTestId('stale-merge') !== null ||
        screen.queryByTestId('stale-retry-load') !== null,
      'Lần tải bản mới phải kết thúc',
    );
    expectSafe(
      screen.queryByTestId('stale-merge') === null,
      'GET bị hủy thì không được nhận bản khôi phục từ cache làm bản mới',
    );
    expect(input(box.field).value).toBe(box.mine);
    expect(button('Lưu').disabled).toBe(true);
    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
  });

  it('11-16.1c: nguồn lỗi khi đang chọn xung đột thì khóa Lưu, có Tải lại, bản gốc đã ghép giữ nguyên', async () => {
    const { server, queryClient } = await conflict();
    await loadLatest();
    fireEvent.click(screen.getByTestId('stale-merge'));
    fireEvent.click(await screen.findByTestId(`stale-choose-mine-${box.path}`));
    expect(button('Lưu').disabled).toBe(false);
    server.nextGets.push(() =>
      Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
    );
    await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
    expect(button('Lưu').disabled).toBe(true);
    server.apply(900, 4, box.patch(box.latest));
    fireEvent.click(await screen.findByTestId('sla-calendar-retry-base'));
    await waitForSafe(() => !button('Lưu').disabled, 'Tải lại xong thì Lưu phải mở');
    expect(input(box.field).value).toBe(box.mine);
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 2, 'Phải gửi PUT thứ hai');
    expect(server.writes[1]!.body['base_version']).toBe(4);
  });

  it('11-11: đóng hộp sau 409 rồi mở lại thì không dựng nháp từ bản cũ, phải tải lại', async () => {
    const { server } = await conflict();
    fireEvent.click(button('Hủy'));
    await openRow(C, box.action);
    expect(screen.queryByTestId(box.field)).toBeNull();
    expect(button('Lưu').disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sla-calendar-retry-base'));
    await screen.findByTestId(box.field);
    expect(input(box.field).value).toBe(box.theirs);
    expect(server.writes).toHaveLength(1);
  });

  it('11-16.8: GET tải bản mới trả 403 thì đóng hộp, bỏ nháp', async () => {
    const { server } = await conflict();
    server.nextGets.push(() => Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'raw denied')));
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await waitForSafe(() => screen.queryByRole('dialog') === null, '403 thì phải đóng hộp');
  });
});
