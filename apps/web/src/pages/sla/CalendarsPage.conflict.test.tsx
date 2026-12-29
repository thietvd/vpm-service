import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { HolidayDto, HolidayInput, Permission, WorkCalendarDto } from '@vpm/shared';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { Fragment } from 'react';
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
import { useStaleFlow, type StaleVersionPanelProps } from './StaleVersionPanel';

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
  Frame: 'main' | typeof Fragment = Fragment,
) {
  const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions }), scopeGeneration: 1 });
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <MemoryRouter initialEntries={['/lich-lam-viec']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <Frame>
              <CalendarsPage />
            </Frame>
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

/** Bấm một thao tác trên dòng của phạm vi `key` khi bảng đã mở khóa. Trả nút đã bấm. */
async function openRow(
  key: string,
  action: 'Sửa giờ làm' | 'Sửa ngày lễ',
  { focusOpener = false } = {},
) {
  const row = await screen.findByTestId(`sla-calendar-row-${key}`);
  const target = within(row).getByRole<HTMLButtonElement>('button', { name: new RegExp(action) });
  await waitForSafe(() => !target.disabled, 'Thao tác trên dòng phải mở khóa');
  if (focusOpener) {
    act(() => target.focus());
  }
  fireEvent.click(target);
  await screen.findByRole('dialog');
  return target;
}

const focusEntersDialog = () =>
  waitForSafe(
    () => screen.queryByRole('dialog')?.contains(document.activeElement) === true,
    'Mở hộp thì tiêu điểm phải vào hộp',
  );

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
  label: { vi: 'Ngày thường (thứ Hai đến thứ Sáu)', en: 'Weekdays (Monday to Friday)' },
  extra: 'sla-calendar-saturday_end',
  extraValue: '11:00',
  addMore: () => change('sla-calendar-saturday_end', '11:00'),
  hasMore: () => input('sla-calendar-saturday_end').value === '11:00',
  sentMore: (body: Body) => body['saturday_end'] === '11:00',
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
  label: { vi: '01/01/2027', en: '01/01/2027' },
  extra: 'sla-holiday-name-2',
  extraValue: 'Tên sửa thêm',
  addMore: () => {
    fireEvent.click(screen.getByTestId('sla-holiday-add'));
    change('sla-holiday-date-3', '2027-05-01');
    change('sla-holiday-name-3', 'Lao động');
  },
  hasMore: () =>
    screen.queryByTestId('sla-holiday-name-3') !== null &&
    input('sla-holiday-date-3').value === '2027-05-01' &&
    input('sla-holiday-name-3').value === 'Lao động',
  sentMore: (body: Body) =>
    (body['holidays'] as HolidayInput[]).some(
      (item) => item.date === '2027-05-01' && item.name === 'Lao động',
    ),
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
  async function conflict(beforeSave: () => Promise<void> = () => Promise.resolve()) {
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
    await beforeSave();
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

  it('KH-9: gặp 409 thì tiêu điểm ở cảnh báo, đóng hộp thì vẫn theo useReturnFocus của màn', async () => {
    await conflict(focusEntersDialog);
    const region = screen.queryByTestId('form-modal-notice');
    expectSafe(
      region !== null && region.contains(screen.getByTestId('stale-load-latest')),
      'Khối xung đột phải nằm trong vùng cảnh báo',
    );
    expectSafe(document.activeElement === region, 'Gặp 409 thì tiêu điểm phải ở vùng cảnh báo');
    await loadLatest();
    fireEvent.click(button('Hủy'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Ca này mở hộp mà nút trên dòng không nhận tiêu điểm, nên hook của màn chọn tiêu đề.
    expectSafe(
      document.activeElement === screen.getByRole('heading', { level: 1 }),
      'Đóng hộp thì tiêu điểm phải về tiêu đề màn',
    );
  });

  it('KH-9: màn nằm trong `main`, lưu xong nút mở bị khóa thì tiêu điểm về tiêu đề màn, không về `main`', async () => {
    const server = startServer([
      makeCalendar({ holidays: box.patch('Tết Dương lịch').holidays ?? [] }),
    ]);
    renderPage(undefined, undefined, 'main');
    const opener = await openRow(C, box.action, { focusOpener: true });
    await screen.findByTestId(box.field);
    await focusEntersDialog();
    change(box.field, box.mine);
    // Giữ lần tải lại sau khi lưu, để nút trên dòng còn khóa lúc hộp đóng.
    const reload = createDeferred<WorkCalendarDto[]>();
    server.nextGets.push(() => reload.promise);
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(opener.isConnected && opener.disabled).toBe(true);
    expectSafe(
      document.activeElement === screen.getByRole('heading', { level: 1 }),
      'Lưu xong thì tiêu điểm phải về tiêu đề màn',
    );
    expect(screen.getByRole('main').hasAttribute('tabindex')).toBe(false);
    await act(async () => {
      reload.resolve(server.calendars);
      await reload.promise;
    });
  });

  it('11-16.8: GET tải bản mới trả 403 thì đóng hộp, bỏ nháp', async () => {
    const { server } = await conflict();
    server.nextGets.push(() => Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'raw denied')));
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await waitForSafe(() => screen.queryByRole('dialog') === null, '403 thì phải đóng hộp');
  });

  /** Ghép xong và chọn "Giữ của tôi" cho mục xung đột, chưa sửa thêm gì. */
  async function resolveMine() {
    const view = await conflict();
    await loadLatest();
    fireEvent.click(screen.getByTestId('stale-merge'));
    fireEvent.click(await screen.findByTestId(`stale-choose-mine-${box.path}`));
    return view;
  }

  const choiceButtons = () =>
    [`stale-choose-mine-${box.path}`, `stale-choose-theirs-${box.path}`].map(
      (id) => screen.getByTestId<HTMLButtonElement>(id).disabled,
    );

  it('R-01: chọn hết rồi sửa tiếp thì nút chọn khóa, callback chọn giữ từ trước không đổi nháp', async () => {
    const { server } = await resolveMine();
    // Chưa sửa gì: vẫn đổi lựa chọn được.
    expect(choiceButtons()).toStrictEqual([false, false]);
    const oldChoose = panelSpy.props!.onResolveConflict;
    change(box.extra, box.extraValue);
    expect(choiceButtons()).toStrictEqual([true, true]);
    expectSafe(
      screen.queryByTestId('stale-version-panel') !== null,
      'Khối xung đột còn để đối chiếu',
    );
    act(() => oldChoose(box.path, 'theirs'));
    expect(input(box.field).value).toBe(box.mine);
    expect(input(box.extra).value).toBe(box.extraValue);
    expect(button('Lưu').disabled).toBe(false);
    expect(server.writes).toHaveLength(1);
  });

  it('R-01: callback chọn của lần dựng sau khi đã sửa tiếp cũng không đổi nháp', async () => {
    const { server } = await resolveMine();
    change(box.extra, box.extraValue);
    const freshChoose = panelSpy.props!.onResolveConflict;
    act(() => freshChoose(box.path, 'theirs'));
    expect(input(box.field).value).toBe(box.mine);
    expect(input(box.extra).value).toBe(box.extraValue);
    expect(server.writes).toHaveLength(1);
  });

  it('U-01: nút chọn xung đột có tên trợ năng nêu mục và lựa chọn, nhóm theo mục, vi/en', async () => {
    await conflict();
    await loadLatest();
    fireEvent.click(screen.getByTestId('stale-merge'));
    const named = (lang: 'vi' | 'en', mine: string, theirs: string) => {
      const group = screen.getByRole('group', { name: box.label[lang] });
      return [
        within(group).queryByRole('button', { name: `${mine}: ${box.label[lang]}` }),
        within(group).queryByRole('button', { name: `${theirs}: ${box.label[lang]}` }),
      ].every((item) => item !== null);
    };
    await waitForSafe(() => named('vi', 'Giữ của tôi', 'Lấy bản mới'), 'Nút chọn phải nêu mục vi');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(named('en', 'Keep mine', 'Use latest'), 'Nút chọn phải nêu mục en');
  });

  it('R-03: GET nền phát trước 409 về muộn với bản cũ thì đóng, mở lại vẫn không dựng nháp từ bản cũ', async () => {
    const server = startServer([
      makeCalendar({ holidays: box.patch('Tết Dương lịch').holidays ?? [] }),
    ]);
    const { queryClient } = renderPage();
    await openRow(C, box.action);
    await screen.findByTestId(box.field);
    const before409 = server.calendars;
    server.apply(41, 3, box.patch(box.theirs));
    change(box.field, box.mine);
    const put = createDeferred<WorkCalendarDto>();
    server.nextWrites.push(() => put.promise);
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 1, 'Phải gửi PUT');
    // GET nền (vd. quay lại tab) phát khi PUT còn chờ, về sau 409 với bản trước khi phiên kia lưu.
    const late = createDeferred<WorkCalendarDto[]>();
    server.nextGets.push(() => late.promise);
    const gets = server.gets;
    act(() => {
      void queryClient.refetchQueries({ queryKey: LIST_KEY });
    });
    await waitForSafe(() => server.gets === gets + 1, 'Phải phát GET nền');
    await act(async () => {
      put.reject(new ApiRequestError(409, 'STALE_VERSION', 'raw stale', { current_version: 1 }));
      await put.promise.catch(() => undefined);
    });
    await screen.findByTestId('stale-load-latest');
    await act(async () => {
      late.resolve(before409);
      await late.promise;
    });
    fireEvent.click(button('Hủy'));
    await openRow(C, box.action);
    expect(screen.queryByTestId(box.field)).toBeNull();
    expect(button('Lưu').disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sla-calendar-retry-base'));
    await screen.findByTestId(box.field);
    expect(input(box.field).value).toBe(box.theirs);
    expect(server.writes).toHaveLength(1);
  });

  describe('R-02: thời điểm "giữ" khi ghép, bỏ và khi mốc hẹn tới trong lúc mở hộp', () => {
    const PENDING = '2027-01-24T08:00:30+07:00';

    /** Lịch đang hẹn PENDING, phiên khác chỉ đổi thời điểm thành `theirs`, tôi sửa ô rồi Lưu. */
    async function keepConflict(theirs: string) {
      const server = startServer([
        makeCalendar({
          effective_from: PENDING,
          holidays: box.patch('Tết Dương lịch').holidays ?? [],
        }),
      ]);
      renderPage();
      await openRow(C, box.action);
      await screen.findByTestId(box.field);
      expect(input('sla-effective-keep').checked).toBe(true);
      server.apply(41, 3, { effective_from: theirs });
      change(box.field, box.mine);
      fireEvent.click(button('Lưu'));
      await loadLatest();
      return server;
    }

    const resetShown = () => screen.queryByTestId('sla-effective-reset') !== null;

    it.each(
      (['ghép', 'bỏ'] as const).flatMap((action) => [
        {
          action,
          name: 'cùng mốc, khác cách viết',
          theirs: '2027-01-24T01:00:30.000Z',
          keep: true,
          notice: false,
        },
        {
          action,
          name: 'mốc muộn hơn',
          theirs: '2027-03-01T08:00:30+07:00',
          keep: true,
          notice: true,
        },
        {
          action,
          name: 'mốc sớm hơn',
          theirs: '2027-01-10T08:00:30+07:00',
          keep: true,
          notice: true,
        },
        {
          action,
          name: 'bản mới đã hiệu lực',
          theirs: '2026-12-20T08:00:00+07:00',
          keep: false,
          notice: true,
        },
      ]),
    )('$action khi giữ và bản mới $name', async ({ action, theirs, keep, notice }) => {
      const server = await keepConflict(theirs);
      fireEvent.click(screen.getByTestId(action === 'ghép' ? 'stale-merge' : 'stale-discard'));
      const mode = keep ? 'sla-effective-keep' : 'sla-effective-now';
      expectSafe(
        screen.queryByTestId(mode) !== null && input(mode).checked,
        'Lựa chọn thời điểm phải theo bản mới',
      );
      expectSafe(resetShown() === notice, 'Chỉ báo khi mốc đang giữ bị thay đổi');
      if (notice) {
        expectSafe(pageHas('đã đưa về mặc định'), 'Câu báo vi');
        await act(async () => {
          await i18n.changeLanguage('en');
        });
        expectSafe(pageHas('it was reset to the default'), 'Câu báo en');
      }
      if (action === 'ghép') {
        fireEvent.click(screen.getByRole('button', { name: notice ? 'Save' : 'Lưu' }));
        await dialogClosed();
        expect(server.writes[1]!.body['effective_from']).toBe(keep ? theirs : undefined);
      }
    });

    it('mốc hẹn tới trong lúc hộp mở: lần dựng kế tiếp về "áp dụng ngay", mất lựa chọn giữ, có báo', async () => {
      const server = startServer([
        makeCalendar({
          effective_from: '2026-12-24T10:05:30+07:00',
          holidays: box.patch('Tết Dương lịch').holidays ?? [],
        }),
      ]);
      renderPage();
      await openRow(C, box.action);
      await screen.findByTestId(box.field);
      expect(input('sla-effective-keep').checked).toBe(true);
      vi.setSystemTime(Date.parse('2026-12-24T10:05:30+07:00'));
      change(box.field, box.mine);
      expectSafe(
        screen.queryByTestId('sla-effective-keep') === null && input('sla-effective-now').checked,
        'Hết mốc hẹn thì về "Áp dụng ngay"',
      );
      expectSafe(resetShown() && pageHas('đã đưa về mặc định'), 'Phải báo vi');
      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expectSafe(pageHas('it was reset to the default'), 'Phải báo en');
      fireEvent.click(button('Save'));
      await dialogClosed();
      expectSafe(!('effective_from' in server.writes[0]!.body), 'Không gửi mốc đã qua');
    });

    it('mốc hẹn tới mà chưa dựng lại đã bấm Lưu: 0 PUT, về "áp dụng ngay", có báo, Lưu lần nữa không gửi mốc', async () => {
      const server = startServer([
        makeCalendar({
          effective_from: '2026-12-24T10:05:30+07:00',
          holidays: box.patch('Tết Dương lịch').holidays ?? [],
        }),
      ]);
      renderPage();
      await openRow(C, box.action);
      await screen.findByTestId(box.field);
      change(box.field, box.mine);
      expect(input('sla-effective-keep').checked).toBe(true);
      vi.setSystemTime(Date.parse('2026-12-24T10:05:30+07:00'));
      fireEvent.click(button('Lưu'));
      expect(server.writes).toHaveLength(0);
      expectSafe(
        input('sla-effective-now').checked && resetShown() && pageHas('đã đưa về mặc định'),
        'Phải về "Áp dụng ngay" và báo',
      );
      fireEvent.click(button('Lưu'));
      await dialogClosed();
      expect(server.writes).toHaveLength(1);
      expectSafe(!('effective_from' in server.writes[0]!.body), 'Không gửi mốc đã qua');
    });

    it('R-12: callback Lưu giữ từ trước, gọi sau khi sửa thêm và qua mốc hẹn: 0 PUT, không mất phần sửa thêm', async () => {
      const server = startServer([
        makeCalendar({
          effective_from: '2026-12-24T10:05:30+07:00',
          holidays: box.patch('Tết Dương lịch').holidays ?? [],
        }),
      ]);
      renderPage();
      await openRow(C, box.action);
      await screen.findByTestId(box.field);
      change(box.field, box.mine);
      const oldSave = holdFormSubmit();
      box.addMore();
      expect(input('sla-effective-keep').checked).toBe(true);
      vi.setSystemTime(Date.parse('2026-12-24T10:05:30+07:00'));
      act(() => oldSave());
      expectSafe(box.hasMore(), 'Phần sửa thêm sau khi giữ callback phải còn nguyên');
      expect(input(box.field).value).toBe(box.mine);
      expectSafe(
        input('sla-effective-now').checked && resetShown(),
        'Phải về "Áp dụng ngay" và báo',
      );
      expect(server.writes).toHaveLength(0);
      fireEvent.click(button('Lưu'));
      await dialogClosed();
      expect(server.writes).toHaveLength(1);
      expectSafe(
        box.sentMore(server.writes[0]!.body) && !('effective_from' in server.writes[0]!.body),
        'Lưu hiện hành phải gửi cả phần sửa thêm, không gửi mốc đã qua',
      );
    });
  });
});

describe('SLA-02 useStaleFlow', () => {
  type Load = () => Promise<WorkCalendarDto | null | undefined>;

  /** Dựng hook, đếm số lần dựng, và bấm tải một lần với GET do ca điều khiển. */
  function startLoading(options: { reactStrictMode?: boolean } = {}) {
    const get = createDeferred<WorkCalendarDto | null | undefined>();
    const load = vi.fn<Load>().mockReturnValueOnce(get.promise);
    const count = { renders: 0 };
    const view = renderHook(() => {
      count.renders += 1;
      return useStaleFlow<WorkCalendarDto>(1, load, () => true);
    }, options);
    act(() => {
      void view.result.current.loadLatest();
    });
    expectSafe(
      load.mock.calls.length === 1 && view.result.current.phase?.kind === 'loading',
      'Phải phát tải và sang pha đang tải',
    );
    const settle = (outcome: WorkCalendarDto | null | undefined | Error) =>
      act(async () => {
        if (outcome instanceof Error) {
          get.reject(outcome);
        } else {
          get.resolve(outcome);
        }
        await get.promise.catch(() => undefined);
      });
    return { ...view, load, count, settle };
  }

  it.each([
    { name: 'thành công', outcome: makeCalendar({ version: 4 }) },
    { name: 'lỗi', outcome: new Error('GET lỗi') },
  ])(
    'R-04: gỡ hook khi đang tải, GET về $name: lượt tải hết hiệu lực ngay lúc gỡ, callback cũ không phát tải',
    async ({ outcome }) => {
      const { result, unmount, load, count, settle } = startLoading();
      const { renders } = count;
      expect(result.current.isCurrent()).toBe(true);
      unmount();
      expect(result.current.isCurrent()).toBe(false);
      await settle(outcome);
      expect([result.current.isCurrent(), count.renders]).toStrictEqual([false, renders]);
      expect(result.current.phase).toStrictEqual({ kind: 'loading' });
      await act(() => result.current.loadLatest());
      expectSafe(load.mock.calls.length === 1, 'Hook đã gỡ thì callback cũ không được phát tải');
    },
  );

  it('R-04: lượt tải không còn hiệu lực (undefined) thì không sang pha đã tải, không còn hay lỗi', async () => {
    const { result, count, settle } = startLoading();
    const { renders } = count;
    await settle(undefined);
    expect(result.current.phase).toStrictEqual({ kind: 'loading' });
    expect(count.renders).toBe(renders);
    expect(result.current.isCurrent()).toBe(true);
  });

  it('R-04: GET của lượt hiện hành lỗi thì sang load_error, thử lại được và vào pha đã tải', async () => {
    const { result, load, settle } = startLoading();
    await settle(new Error('GET lỗi'));
    expect(result.current.phase).toStrictEqual({ kind: 'load_error' });
    load.mockResolvedValueOnce(makeCalendar({ version: 5 }));
    await act(() => result.current.loadLatest());
    expect(result.current.phase).toStrictEqual({ kind: 'loaded' });
    expect(result.current.latest?.version).toBe(5);
  });

  it('R-04: bản ghi của lượt hiện hành không còn (null) thì sang missing', async () => {
    const { result, settle } = startLoading();
    await settle(null);
    expect(result.current.phase).toStrictEqual({ kind: 'missing' });
  });

  it.each([
    { from: 'detected', settleFirst: false },
    { from: 'load_error', settleFirst: true },
  ])(
    'R-04: lượt mở hết hiệu lực trước lúc tải ở pha $from: không phát tải, không đổi pha, không tăng lượt',
    async ({ from, settleFirst }) => {
      let live = true;
      const load = vi.fn<Load>();
      const count = { renders: 0 };
      const { result, rerender } = renderHook(
        ({ detectedSeq }) => {
          count.renders += 1;
          return useStaleFlow<WorkCalendarDto>(detectedSeq, load, () => live);
        },
        { initialProps: { detectedSeq: 0 } },
      );
      rerender({ detectedSeq: 1 });
      if (settleFirst) {
        load.mockRejectedValueOnce(new Error('GET lỗi'));
        await act(() => result.current.loadLatest());
      }
      const held = result.current;
      const calls = load.mock.calls.length;
      const { renders } = count;
      live = false;
      await act(() => held.loadLatest());
      expectSafe(load.mock.calls.length === calls, 'Lượt mở hết hiệu lực thì không được phát tải');
      expect(result.current.phase).toStrictEqual({ kind: from });
      expect(held.isCurrent()).toBe(true);
      expect(count.renders).toBe(renders);
      // Lượt không bị tăng nên chính callback đó vẫn tải được khi lượt mở còn hiệu lực.
      live = true;
      load.mockResolvedValueOnce(makeCalendar({ version: 6 }));
      await act(() => held.loadLatest());
      expect(result.current.phase).toStrictEqual({ kind: 'loaded' });
    },
  );

  it('R-04: dưới StrictMode hook vẫn tải được, gỡ rồi thì hết hiệu lực', async () => {
    const { result, unmount, settle } = startLoading({ reactStrictMode: true });
    await settle(makeCalendar({ version: 4 }));
    expect(result.current.phase).toStrictEqual({ kind: 'loaded' });
    expect(result.current.isCurrent()).toBe(true);
    unmount();
    expect(result.current.isCurrent()).toBe(false);
  });

  it('R-04: useStaleFlow tải bản mới lần nữa khi lần trước chưa về thì kết quả lần trước không đổi pha', async () => {
    const first = createDeferred<WorkCalendarDto | null>();
    const second = createDeferred<WorkCalendarDto | null>();
    const load = vi
      .fn<() => Promise<WorkCalendarDto | null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useStaleFlow<WorkCalendarDto>(1, load, () => true));
    act(() => {
      void result.current.loadLatest();
    });
    act(() => {
      void result.current.loadLatest();
    });
    expectSafe(load.mock.calls.length === 2, 'Phải gọi tải hai lần');
    await act(async () => {
      first.resolve(makeCalendar({ version: 4 }));
      await first.promise;
    });
    expectSafe(
      result.current.phase?.kind === 'loading' && result.current.latest === null,
      'Kết quả của lần tải trước không được đổi pha',
    );
    await act(async () => {
      second.resolve(makeCalendar({ version: 5 }));
      await second.promise;
    });
    expectSafe(
      result.current.phase?.kind === 'loaded' && result.current.latest?.version === 5,
      'Lần tải sau phải đưa hộp sang pha đã tải',
    );
  });
});
