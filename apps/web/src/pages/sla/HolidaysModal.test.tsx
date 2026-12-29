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
const TET = holiday('2027-01-01', 'Tết Dương lịch');
const LIBERATION = holiday('2027-04-30', 'Ngày Thống nhất');
const OLD_YEAR = holiday('2026-09-02', 'Quốc khánh');

const date = (index: number) => input(`sla-holiday-date-${index}`);
const nameOf = (index: number) => input(`sla-holiday-name-${index}`);
const count = () => screen.getByTestId('sla-holiday-count').textContent;
const isInvalid = (element: HTMLElement) => element.getAttribute('aria-invalid') === 'true';
/** Có câu `text` trong một vùng báo lỗi (`role="alert"`) của hộp. */
const alertHas = (text: string) =>
  screen.getAllByRole('alert').some((item) => item.textContent?.includes(text) === true);
const rowHas = (index: number, text: string) =>
  screen.getByTestId(`sla-holiday-row-${index}`).textContent?.includes(text) === true;
/** Chỉ số các dòng đang hiện, theo thứ tự trên màn. */
const visibleRows = () =>
  screen
    .queryAllByTestId(/^sla-holiday-row-/)
    .map((row) => Number(row.dataset['testid']?.split('-').at(-1)));

function addRow(index: number, day: string, name: string) {
  fireEvent.click(screen.getByTestId('sla-holiday-add'));
  change(`sla-holiday-date-${index}`, day);
  change(`sla-holiday-name-${index}`, name);
}

async function filterYear(label: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Lọc theo năm' }));
  fireEvent.click(await screen.findByRole('option', { name: label }));
}

async function openHolidays(calendar: Partial<WorkCalendarDto> = {}) {
  const server = startServer([makeCalendar({ holidays: [TET, LIBERATION], ...calendar })]);
  const view = renderPage();
  await openRow(C, 'Sửa ngày lễ');
  await screen.findByTestId('sla-holiday-add');
  return { server, ...view };
}

const sentHolidays = (server: ReturnType<typeof startServer>, index: number) =>
  server.writes[index]!.body['holidays'];

describe('SLA-02 HolidaysModal: sửa danh sách ngày lễ', () => {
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

  it('11-7: thêm hai, đổi tên một, xóa một rồi lưu: body là toàn bộ danh sách mới, chỉ có ngày và tên', async () => {
    const { server } = await openHolidays();
    expect(button('Lưu').disabled).toBe(true);
    expect(count()).toBe('2/500 ngày lễ');
    addRow(3, '2027-05-01', 'Quốc tế Lao động');
    addRow(4, '2027-09-02', 'Quốc khánh');
    change('sla-holiday-name-1', 'Năm mới');
    fireEvent.click(screen.getByTestId('sla-holiday-remove-2'));
    expect(count()).toBe('3/500 ngày lễ');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.writes).toStrictEqual([
      {
        method: 'PUT',
        path: '/sla/holidays',
        body: {
          calendar_id: 41,
          base_version: 3,
          holidays: [
            { date: '2027-01-01', name: 'Năm mới' },
            { date: '2027-05-01', name: 'Quốc tế Lao động' },
            { date: '2027-09-02', name: 'Quốc khánh' },
          ],
        },
      },
    ]);
  });

  it('11-7: xóa nốt dòng cuối cùng thì gửi mảng rỗng', async () => {
    const { server } = await openHolidays({ holidays: [TET] });
    fireEvent.click(screen.getByTestId('sla-holiday-remove-1'));
    expectSafe(pageHas('Chưa có ngày lễ. Bấm Thêm'), 'Hết dòng phải có câu báo trống');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(sentHolidays(server, 0)).toStrictEqual([]);
  });

  it('11-9: ngày lễ hiện thêm dạng dd/MM/yyyy, đúng ngày đã lưu', async () => {
    await openHolidays();
    expect(date(1).value).toBe('2027-01-01');
    expectSafe(
      screen.getByTestId('sla-holiday-row-1').textContent?.includes('01/01/2027') === true,
      'Dòng ngày lễ phải hiện 01/01/2027',
    );
  });

  it('11-10: đang lọc năm 2027, sửa một dòng rồi lưu thì body vẫn còn ngày lễ 2026', async () => {
    const { server } = await openHolidays({ holidays: [OLD_YEAR, TET] });
    await filterYear('2027');
    expect(visibleRows()).toStrictEqual([2]);
    change('sla-holiday-name-2', 'Năm mới');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(sentHolidays(server, 0)).toStrictEqual([
      { date: '2026-09-02', name: 'Quốc khánh' },
      { date: '2027-01-01', name: 'Năm mới' },
    ]);
  });

  it('11-10: đang lọc mà thêm dòng hoặc đổi sang năm khác thì dòng đó không biến mất', async () => {
    await openHolidays({ holidays: [OLD_YEAR, TET] });
    await filterYear('2027');
    change('sla-holiday-date-2', '2026-01-01');
    fireEvent.click(screen.getByTestId('sla-holiday-add'));
    expect(visibleRows()).toStrictEqual([2, 3]);
    await filterYear('Tất cả các năm');
    expect(visibleRows()).toStrictEqual([1, 2, 3]);
  });

  it('11-F9: trùng ngày báo ở dòng sau, trống tên báo cùng lúc, bỏ lọc để thấy dòng lỗi bị ẩn, 0 PUT', async () => {
    const { server } = await openHolidays({ holidays: [OLD_YEAR, TET] });
    change('sla-holiday-name-1', ' ');
    await filterYear('2027');
    addRow(3, '2027-01-01', 'Trùng ngày');
    expect(visibleRows()).toStrictEqual([2, 3]);
    fireEvent.click(button('Lưu'));
    expect(visibleRows()).toStrictEqual([1, 2, 3]);
    expect([isInvalid(nameOf(1)), isInvalid(date(2)), isInvalid(date(3))]).toStrictEqual([
      true,
      false,
      true,
    ]);
    expectSafe(
      pageHas('Vui lòng nhập tên ngày lễ') && pageHas('Ngày lễ bị trùng với dòng phía trên'),
      'Phải hiện đủ hai câu lỗi',
    );
    expect(server.writes).toHaveLength(0);
    // R-09: xóa dòng gốc của cặp trùng thì dòng còn lại hết lỗi trùng, lỗi tên vẫn giữ.
    fireEvent.click(screen.getByTestId('sla-holiday-remove-2'));
    expect([isInvalid(nameOf(1)), isInvalid(date(2))]).toStrictEqual([true, false]);
    expectSafe(!pageHas('Ngày lễ bị trùng với dòng phía trên'), 'Hết trùng thì hết câu lỗi trùng');
  });

  it('R-09: đổi ngày của dòng phía trên thì dòng dưới hết lỗi trùng, dòng còn trùng vẫn báo', async () => {
    await openHolidays({ holidays: [TET] });
    addRow(2, '2027-01-01', 'Trùng lần một');
    addRow(3, '2027-01-01', 'Trùng lần hai');
    change('sla-holiday-name-1', ' ');
    fireEvent.click(button('Lưu'));
    expect([isInvalid(nameOf(1)), isInvalid(date(2)), isInvalid(date(3))]).toStrictEqual([
      true,
      true,
      true,
    ]);
    change('sla-holiday-date-1', '2027-02-02');
    expect([isInvalid(nameOf(1)), isInvalid(date(2)), isInvalid(date(3))]).toStrictEqual([
      true,
      false,
      true,
    ]);
  });

  it('R-09: sau khi Lưu báo lỗi, đổi dòng trùng sang ngày khác vẫn trùng thì vẫn báo, hết trùng thì hết báo', async () => {
    await openHolidays({ holidays: [TET] });
    addRow(2, '2027-01-02', 'Dòng hai');
    addRow(3, '2027-01-01', 'Dòng ba');
    const invalidDates = () => [1, 2, 3].map((index) => isInvalid(date(index)));
    expect(invalidDates()).toStrictEqual([false, false, false]);
    fireEvent.click(button('Lưu'));
    expect(invalidDates()).toStrictEqual([false, false, true]);
    change('sla-holiday-date-3', '2027-01-02');
    expect(invalidDates()).toStrictEqual([false, false, true]);
    expectSafe(pageHas('Ngày lễ bị trùng với dòng phía trên'), 'Dòng còn trùng phải còn câu lỗi');
    change('sla-holiday-date-3', '2027-01-03');
    expect(invalidDates()).toStrictEqual([false, false, false]);
    // Đã hết lỗi rồi lại trùng: vẫn báo ngay, vì lần Lưu gần nhất đã báo lỗi.
    change('sla-holiday-date-2', '2027-01-01');
    expect(invalidDates()).toStrictEqual([false, true, false]);
  });

  it('11-F9: đủ 500 dòng thì khóa nút thêm, xóa một dòng thì mở lại', async () => {
    const holidays = Array.from({ length: 500 }, (_, index) => {
      const day = new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10);
      return holiday(day, `Ngày ${index}`);
    });
    await openHolidays({ holidays });
    const add = screen.getByTestId<HTMLButtonElement>('sla-holiday-add');
    expect(count()).toBe('500/500 ngày lễ');
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sla-holiday-remove-500'));
    expect(add.disabled).toBe(false);
  }, 30_000);

  describe('11-11: xung đột phiên bản của ngày lễ', () => {
    /** Phiên khác lưu `theirs`, rồi tôi thêm 01/05 và bấm Lưu. */
    async function conflict(
      theirs: HolidayDto[],
      edit = () => addRow(3, '2027-05-01', 'Lao động'),
    ) {
      const view = await openHolidays();
      view.server.apply(41, 3, { holidays: theirs });
      edit();
      fireEvent.click(button('Lưu'));
      await screen.findByTestId('stale-load-latest');
      return view;
    }

    const loadLatest = async () => {
      fireEvent.click(screen.getByTestId('stale-load-latest'));
      await screen.findByTestId('stale-merge');
    };

    it('11-11.1: giữ nháp chỉ đọc, khóa Lưu, tải bản mới không tự gửi PUT, không lộ số phiên bản', async () => {
      const { server } = await conflict([TET]);
      expectSafe(
        pageHas('Dữ liệu đã được cập nhật ở nơi khác') && !pageHas('7654321'),
        'Phải hiện câu xung đột, không hiện số phiên bản',
      );
      expect(nameOf(3).value).toBe('Lao động');
      expect(nameOf(3).readOnly).toBe(true);
      expect(button('Lưu').disabled).toBe(true);
      await loadLatest();
      expect(button('Lưu').disabled).toBe(true);
      expect(server.writes).toHaveLength(1);
    });

    it('11-11.2: ghép rồi Lưu gửi đủ thay đổi hai bên, id và base_version của bản mới', async () => {
      const { server } = await conflict([TET, LIBERATION, holiday('2027-09-02', 'Quốc khánh')]);
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      expect(server.writes).toHaveLength(1);
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => server.writes.length === 2, 'Phải gửi PUT thứ hai');
      expect(server.writes[1]!.body).toStrictEqual({
        calendar_id: 900,
        base_version: 4,
        holidays: [
          { date: '2027-01-01', name: 'Tết Dương lịch' },
          { date: '2027-04-30', name: 'Ngày Thống nhất' },
          { date: '2027-05-01', name: 'Lao động' },
          { date: '2027-09-02', name: 'Quốc khánh' },
        ],
      });
      await dialogClosed();
    });

    it('11-11.3: ngày một bên đã xóa vẫn hiện để chọn khi hai năm, chọn hết mới mở Lưu, body đúng lựa chọn', async () => {
      const { server } = await conflict(
        [holiday('2027-01-01', 'Tên của họ'), holiday('2026-01-01', 'Năm cũ')],
        () => {
          change('sla-holiday-name-1', 'Tên của tôi');
          change('sla-holiday-name-2', 'Đổi tên 30/4');
        },
      );
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      await filterYear('2026');
      const panel = screen.getByTestId('stale-version-panel').textContent ?? '';
      for (const text of ['01/01/2027', '30/04/2027', 'Tên của tôi', 'Tên của họ', '(Đã xóa)']) {
        expectSafe(panel.includes(text), 'Khối xung đột phải hiện đủ hai ngày, kể cả khi đang lọc');
      }
      expect(button('Lưu').disabled).toBe(true);
      fireEvent.click(screen.getByTestId('stale-choose-mine-2027-01-01'));
      expect(button('Lưu').disabled).toBe(true);
      fireEvent.click(screen.getByTestId('stale-choose-mine-2027-04-30'));
      fireEvent.click(screen.getByTestId('stale-choose-theirs-2027-04-30'));
      expect(button('Lưu').disabled).toBe(false);
      fireEvent.click(button('Lưu'));
      await dialogClosed();
      expect(sentHolidays(server, 1)).toStrictEqual([
        { date: '2026-01-01', name: 'Năm cũ' },
        { date: '2027-01-01', name: 'Tên của tôi' },
      ]);
    });

    it.each([
      { name: 'một năm', holidays: [TET, LIBERATION], other: 2, filter: null },
      { name: 'hai năm, đang lọc năm của Y', holidays: [OLD_YEAR, TET], other: 1, filter: '2026' },
    ])(
      'R-01: chọn hết rồi đổi ngày Y thành X ($name): nút chọn khóa, không mất dòng, trùng báo ở dòng sau, 0 PUT',
      async ({ holidays, other, filter }) => {
        const tet = holidays.indexOf(TET) + 1;
        const { server } = await openHolidays({ holidays });
        server.apply(41, 3, {
          holidays: holidays.map((item) => (item === TET ? holiday(TET.date, 'Tên của họ') : item)),
        });
        change(`sla-holiday-name-${tet}`, 'Tên của tôi');
        fireEvent.click(button('Lưu'));
        await screen.findByTestId('stale-load-latest');
        await loadLatest();
        fireEvent.click(screen.getByTestId('stale-merge'));
        const choose = (side: 'mine' | 'theirs') =>
          screen.getByTestId<HTMLButtonElement>(`stale-choose-${side}-${TET.date}`);
        // Chọn hết, chưa sửa gì: vẫn đổi lựa chọn được.
        fireEvent.click(choose('theirs'));
        expect(nameOf(tet).value).toBe('Tên của họ');
        fireEvent.click(choose('mine'));
        expect(nameOf(tet).value).toBe('Tên của tôi');
        if (filter !== null) {
          await filterYear(filter);
        }
        change(`sla-holiday-date-${other}`, TET.date);
        expect([choose('mine').disabled, choose('theirs').disabled]).toStrictEqual([true, true]);
        fireEvent.click(choose('theirs'));
        expect(count()).toBe('2/500 ngày lễ');
        fireEvent.click(button('Lưu'));
        expect(visibleRows()).toStrictEqual([1, 2]);
        expect([date(1).value, date(2).value]).toStrictEqual([TET.date, TET.date]);
        expect(nameOf(tet).value).toBe('Tên của tôi');
        expect(nameOf(other).value).toBe(holidays[other - 1]!.name);
        expect([isInvalid(date(1)), isInvalid(date(2))]).toStrictEqual([false, true]);
        expectSafe(
          pageHas('Ngày lễ bị trùng với dòng phía trên'),
          'Trùng ngày phải báo ở dòng sau',
        );
        expect(server.writes).toHaveLength(1);
      },
    );

    it('R-09: đã báo lỗi kiểm tra rồi ghép bản mới thì trùng ngày chỉ báo lại sau lần Lưu kế tiếp', async () => {
      const { server } = await openHolidays();
      addRow(3, '2027-01-01', 'Trùng ngày');
      fireEvent.click(button('Lưu'));
      expect(isInvalid(date(3))).toBe(true);
      change('sla-holiday-date-3', '2027-05-01');
      server.apply(41, 3, { holidays: [TET] });
      fireEvent.click(button('Lưu'));
      await screen.findByTestId('stale-load-latest');
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      change('sla-holiday-date-2', '2027-01-01');
      expect(isInvalid(date(2))).toBe(false);
      fireEvent.click(button('Lưu'));
      expect(isInvalid(date(2))).toBe(true);
      expect(server.writes).toHaveLength(1);
    });

    it('11-11.4: bỏ phần tôi sửa thì các dòng theo bản mới, 0 PUT thêm', async () => {
      const { server } = await conflict([holiday('2027-01-01', 'Tên của họ')]);
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-discard'));
      expect(visibleRows()).toStrictEqual([1]);
      expect(nameOf(1).value).toBe('Tên của họ');
      expect(screen.queryByTestId('stale-version-panel')).toBeNull();
      expect(server.writes).toHaveLength(1);
    });

    it('11-11.5: GET sau 409 lỗi thì còn nháp, Lưu vẫn khóa kể cả khi nguồn ổn lại, thử lại GET được', async () => {
      const { server, queryClient } = await conflict([TET]);
      server.nextGets.push(() =>
        Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
      );
      fireEvent.click(screen.getByTestId('stale-load-latest'));
      await screen.findByTestId('stale-retry-load');
      await act(() => queryClient.refetchQueries({ queryKey: ['sla', 'listCalendars'] }));
      expect(nameOf(3).value).toBe('Lao động');
      expect(button('Lưu').disabled).toBe(true);
      fireEvent.click(screen.getByTestId('stale-retry-load'));
      await screen.findByTestId('stale-merge');
      expect(server.writes).toHaveLength(1);
    });

    it.each(['ghép', 'bỏ'] as const)(
      '11-11.6: %s khi bản mới hẹn muộn hơn thì thời điểm đang chọn về mặc định và có báo vi/en',
      async (action) => {
        const later = '2027-03-01T08:00:00+07:00';
        const { server } = await openHolidays();
        server.apply(41, 3, { effective_from: later });
        addRow(3, '2027-05-01', 'Lao động');
        fireEvent.click(input('sla-effective-at'));
        change('sla-effective-local', '2027-01-15T08:00');
        fireEvent.click(button('Lưu'));
        await screen.findByTestId('stale-load-latest');
        await loadLatest();
        fireEvent.click(screen.getByTestId(action === 'ghép' ? 'stale-merge' : 'stale-discard'));
        expectSafe(
          screen.queryByTestId('sla-effective-keep') !== null &&
            input('sla-effective-keep').checked,
          'Lựa chọn thời điểm phải về "Giữ thời điểm đã hẹn"',
        );
        expectSafe(pageHas('đã đưa về mặc định'), 'Phải báo đã đưa thời điểm về mặc định');
        await act(async () => {
          await i18n.changeLanguage('en');
        });
        expectSafe(pageHas('it was reset to the default'), 'Câu báo phải có bản tiếng Anh');
        if (action === 'ghép') {
          fireEvent.click(button('Save'));
          await dialogClosed();
          expect(server.writes[1]!.body['effective_from']).toBe(later);
        }
      },
    );
  });

  it('11-13.2: đang lọc 2027, 400 ở hai chỉ số thuộc hai năm: đủ hai lỗi đúng dòng, bỏ lọc, giữ nháp vi/en', async () => {
    const { server } = await openHolidays({ holidays: [OLD_YEAR, TET, LIBERATION] });
    server.nextWrites.push(() =>
      Promise.reject(
        new ApiRequestError(400, 'VALIDATION_FAILED', 'raw holidays 400', {
          issues: [
            { path: ['holidays', 0, 'name'], message: 'raw issue' },
            { path: ['holidays', 2, 'date'], message: 'raw issue' },
          ],
        }),
      ),
    );
    await filterYear('2027');
    change('sla-holiday-name-2', 'Năm mới');
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => pageHas('Dữ liệu nhập chưa hợp lệ'), 'Phải hiện lỗi máy chủ');
    const invalid = () =>
      visibleRows().flatMap((index) => [
        ...(isInvalid(date(index)) ? [`date-${index}`] : []),
        ...(isInvalid(nameOf(index)) ? [`name-${index}`] : []),
      ]);
    expect(invalid()).toStrictEqual(['name-1', 'date-3']);
    expect(visibleRows()).toStrictEqual([1, 2, 3]);
    expect(nameOf(2).value).toBe('Năm mới');
    expectSafe(
      rowHas(1, 'Dữ liệu nhập chưa hợp lệ') && rowHas(3, 'Dữ liệu nhập chưa hợp lệ'),
      'Câu lỗi vi phải nằm ở hai dòng lỗi',
    );
    expectSafe(!pageHas('raw'), 'Tiếng Việt không được lộ dữ liệu thô');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      rowHas(1, 'The submitted data is invalid') && rowHas(3, 'The submitted data is invalid'),
      'Câu lỗi en phải nằm ở hai dòng lỗi',
    );
    expect(invalid()).toStrictEqual(['name-1', 'date-3']);
    expectSafe(
      !pageHas('Dữ liệu nhập chưa hợp lệ') && !pageHas('raw'),
      'Tiếng Anh không lộ dữ liệu thô',
    );
    // Sửa bất kỳ ô nào thì lỗi của lần gửi cũ hết hiệu lực.
    change('sla-holiday-name-1', 'Quốc khánh 2/9');
    expect(invalid()).toStrictEqual([]);
  });

  it.each([
    {
      name: 'đường dẫn lạ',
      error: new ApiRequestError(400, 'VALIDATION_FAILED', 'raw path', {
        issues: [{ path: ['holidays', 99, 'name'], message: 'raw issue' }],
      }),
      vi: 'Dữ liệu nhập chưa hợp lệ',
      en: 'The submitted data is invalid',
    },
    {
      name: '404',
      error: new ApiRequestError(404, 'NOT_FOUND', 'raw 404'),
      vi: 'Không tìm thấy dữ liệu yêu cầu',
      en: 'The requested record was not found',
    },
    {
      name: '429 chờ khóa',
      error: new ApiRequestError(429, 'RATE_LIMITED', 'raw 429', {
        reason: 'LOCK_TIMEOUT',
        current_version: 7654321,
      }),
      vi: 'Hệ thống đang bận xử lý dữ liệu liên quan',
      en: 'The system is busy processing related data',
    },
  ])(
    '11-13.3: $name hiện thông báo chung vi/en, giữ nháp, lưu lại được',
    async ({ error, vi: text, en }) => {
      const { server } = await openHolidays();
      server.nextWrites.push(() => Promise.reject(error));
      change('sla-holiday-name-1', 'Năm mới');
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => alertHas(text), 'Phải hiện câu dịch chung ở vùng lỗi');
      const leaks = () => ['raw', '7654321', 'LOCK_TIMEOUT'].some(pageHas);
      expectSafe(!leaks(), 'Tiếng Việt không được lộ dữ liệu thô');
      expect(nameOf(1).value).toBe('Năm mới');
      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expectSafe(
        alertHas(en) && !pageHas(text) && !leaks(),
        'Câu dịch chung en phải ở vùng lỗi, không lộ dữ liệu thô',
      );
      fireEvent.click(button('Save'));
      await dialogClosed();
      expect(server.writes).toHaveLength(2);
    },
  );
});
