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
const HOURS_BODY = {
  weekday_start: '08:00',
  weekday_end: '17:00',
  saturday_start: '08:00',
  saturday_end: '12:00',
  sunday_start: null,
  sunday_end: null,
  timezone: '+07:00',
};

async function openCreate() {
  await waitForSafe(() => !input('sla-calendar-create-btn').disabled, 'Nút tạo phải mở khóa');
  fireEvent.click(screen.getByTestId('sla-calendar-create-btn'));
  await screen.findByTestId('sla-calendar-scope');
}

function fillHours() {
  change('sla-calendar-weekday_start', '08:00');
  change('sla-calendar-weekday_end', '17:00');
  change('sla-calendar-saturday_start', '08:00');
  change('sla-calendar-saturday_end', '12:00');
  fireEvent.click(input('sla-calendar-sunday-off'));
}

async function pick(label: string, option: string) {
  const combobox = await screen.findByRole<HTMLInputElement>('combobox', { name: label });
  await waitForSafe(() => !combobox.disabled, 'Ô chọn phải dùng được');
  fireEvent.click(combobox);
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

describe('SLA-02 CalendarFormModal: tạo lịch và sửa giờ làm', () => {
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

  it('11-6: [Hồi quy] lịch mặc định hiện đúng giờ, chỉ sửa, không có trong lựa chọn tạo', async () => {
    startServer([
      makeCalendar({
        id: 1,
        customer_id: null,
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: '08:30',
      }),
    ]);
    renderPage();
    const row = await screen.findByTestId('sla-calendar-row--:-');
    for (const text of ['Mặc định', '08:30–18:00', '08:30–12:00', 'Nghỉ']) {
      expectSafe(within(row).queryByText(text) !== null, 'Dòng lịch mặc định phải hiện đủ giờ');
    }
    await openCreate();
    const scopes = within(screen.getByTestId('sla-calendar-scope'))
      .getAllByRole<HTMLInputElement>('radio')
      .map((item) => item.value);
    expect(scopes).toStrictEqual(['CUSTOMER_STATION', 'CUSTOMER', 'STATION']);
  });

  it.each([
    { scope: 'CUSTOMER_STATION', customer_id: 22, station_id: 7 },
    { scope: 'CUSTOMER', customer_id: 22, station_id: null },
    { scope: 'STATION', customer_id: null, station_id: 7 },
  ])('11-6: tạo phạm vi $scope gửi đúng cặp id', async ({ scope, customer_id, station_id }) => {
    const server = startServer([]);
    renderPage();
    await openCreate();
    fireEvent.click(input(`sla-calendar-scope-${scope}`));
    if (customer_id !== null) {
      await pick('Khách hàng', 'Ngân hàng A');
    }
    if (station_id !== null) {
      await pick('Trạm', 'Trạm Bắc');
    }
    fillHours();
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.writes).toStrictEqual([
      {
        method: 'POST',
        path: '/sla/calendars',
        body: { ...HOURS_BODY, customer_id, station_id, holidays: [] },
      },
    ]);
    expectSafe(pageHas('Đã tạo lịch làm việc.'), 'Tạo xong phải có thông báo');
  });

  it('11-6: đã chọn khách hàng rồi đổi từ khách hàng tại trạm sang trạm thì body không còn customer_id', async () => {
    const server = startServer([]);
    renderPage();
    await openCreate();
    await pick('Khách hàng', 'Ngân hàng A');
    await pick('Trạm', 'Trạm Bắc');
    fireEvent.click(input('sla-calendar-scope-STATION'));
    fillHours();
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 1, 'Phải gửi một POST');
    expect(server.writes[0]!.body['customer_id']).toBeNull();
    expect(server.writes[0]!.body['station_id']).toBe(7);
  });

  it('11-6: trùng phạm vi hiện câu riêng gắn ở ô phạm vi vi/en, giữ nháp, đổi phạm vi rồi lưu được', async () => {
    const server = startServer([makeCalendar()]);
    renderPage();
    await openCreate();
    fireEvent.click(input('sla-calendar-scope-CUSTOMER'));
    await pick('Khách hàng', 'Ngân hàng A');
    fillHours();
    fireEvent.click(button('Lưu'));

    const scopeHas = (text: string) =>
      screen.getByTestId('sla-calendar-scope').textContent?.includes(text) === true;
    await waitForSafe(() => pageHas('Phạm vi này đã có lịch.'), 'Phải hiện câu trùng phạm vi');
    expectSafe(scopeHas('Phạm vi này đã có lịch.'), 'Câu trùng phải nằm ở ô phạm vi');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(scopeHas('This scope already has a calendar.'), 'Câu trùng phải có bản tiếng Anh');
    expect(input('sla-calendar-weekday_end').value).toBe('17:00');

    fireEvent.click(input('sla-calendar-scope-CUSTOMER_STATION'));
    expectSafe(!pageHas('This scope already has a calendar.'), 'Đổi phạm vi thì xóa lỗi trùng');
    await pick('Station', 'Trạm Bắc');
    fireEvent.click(button('Save'));
    await dialogClosed();
    expect(server.writes).toHaveLength(2);
  });

  it('11-6: tạo thiếu dữ liệu thì báo đúng từng ô, 0 POST', async () => {
    const server = startServer([]);
    renderPage();
    await openCreate();
    fireEvent.click(button('Lưu'));
    for (const text of ['Vui lòng chọn khách hàng.', 'Vui lòng chọn trạm.']) {
      expectSafe(pageHas(text), 'Phải báo ô phạm vi còn thiếu');
    }
    expect(screen.getAllByText('Vui lòng nhập giờ.')).toHaveLength(6);
    expect(server.writes).toHaveLength(0);
  });

  it('11-8: lịch đang hẹn có sẵn "Giữ thời điểm đã hẹn", chỉ đổi giờ thì gửi đúng chuỗi cũ', async () => {
    const pending = '2027-01-24T08:00:30+07:00';
    const server = startServer([makeCalendar({ effective_from: pending })]);
    renderPage();
    const row = await screen.findByTestId(`sla-calendar-row-${C}`);
    expectSafe(
      within(row).queryByText('Chưa áp dụng') !== null &&
        row.textContent?.includes('Áp dụng từ 24/01/2027 08:00') === true,
      'Dòng lịch đang hẹn phải có nhãn và thời điểm',
    );

    await openRow(C, 'Sửa giờ làm');
    expectSafe(
      screen.queryByTestId('sla-effective-keep') !== null && input('sla-effective-keep').checked,
      '"Giữ thời điểm đã hẹn" phải được chọn sẵn',
    );
    expect(screen.queryByText('Áp dụng ngay khi lưu')).toBeNull();
    expect(button('Lưu').disabled).toBe(true);
    change('sla-calendar-weekday_end', '18:00');
    expect(button('Lưu').disabled).toBe(false);
    fireEvent.click(button('Lưu'));
    await dialogClosed();

    expect(server.writes[0]!.body).toStrictEqual({
      ...HOURS_BODY,
      weekday_end: '18:00',
      effective_from: pending,
      base_version: 3,
    });
    expect(server.calendars[0]!.effective_from).toBe(pending);
    expect(server.calendars[0]!.version).toBe(4);
  });

  it('11-8: chọn thời điểm sớm hơn bản đang hẹn bị chặn ngay ở ô, đúng phút kế tiếp thì gửi theo +07:00', async () => {
    const server = startServer([makeCalendar({ effective_from: '2027-01-24T08:00:30+07:00' })]);
    renderPage();
    await openRow(C, 'Sửa giờ làm');
    fireEvent.click(input('sla-effective-at'));
    expect(input('sla-effective-local').value).toBe('2027-01-24T08:01');
    change('sla-effective-local', '2027-01-24T08:00');
    fireEvent.click(button('Lưu'));
    expect(input('sla-effective-local').getAttribute('aria-invalid')).toBe('true');
    expectSafe(
      pageHas('Không được sớm hơn thời điểm của bản hiện có'),
      'Phải nêu lý do chặn thời điểm sớm hơn',
    );
    expect(server.writes).toHaveLength(0);

    change('sla-effective-local', '2027-01-24T08:01');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.writes[0]!.body['effective_from']).toBe('2027-01-24T08:01:00+07:00');
  });

  it('11-3: lịch đang hiệu lực, không đổi gì thì Lưu khóa; đổi giờ thì không gửi effective_from, holidays', async () => {
    const server = startServer([makeCalendar()]);
    renderPage();
    await openRow(C, 'Sửa giờ làm');
    expect(input('sla-effective-now').checked).toBe(true);
    expect(button('Lưu').disabled).toBe(true);
    fireEvent.click(input('sla-calendar-saturday-off'));
    expect(input('sla-calendar-saturday_start').disabled).toBe(true);
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.writes).toStrictEqual([
      {
        method: 'PUT',
        path: '/sla/calendars/41',
        body: { ...HOURS_BODY, saturday_start: null, saturday_end: null, base_version: 3 },
      },
    ]);
  });

  describe('11-11: xung đột phiên bản của giờ làm', () => {
    /** Mở hộp trên bản v3, phiên khác lưu `other`, rồi tôi đổi ngày thường và bấm Lưu. */
    async function conflict(other: Partial<WorkCalendarDto>, mine = '18:00') {
      const server = startServer([makeCalendar()]);
      const view = renderPage();
      await openRow(C, 'Sửa giờ làm');
      server.apply(41, 3, other);
      change('sla-calendar-weekday_end', mine);
      fireEvent.click(button('Lưu'));
      await screen.findByTestId('stale-load-latest');
      return { server, ...view };
    }

    const loadLatest = async () => {
      fireEvent.click(screen.getByTestId('stale-load-latest'));
      await screen.findByTestId('stale-merge');
    };

    it('11-11.1: giữ nháp, ô chỉ đọc, khóa Lưu, tải bản mới không tự gửi PUT, không lộ số phiên bản', async () => {
      const { server } = await conflict({ saturday_end: '11:00' });
      expectSafe(
        pageHas('Dữ liệu đã được cập nhật ở nơi khác') && !pageHas('7654321'),
        'Phải hiện câu xung đột, không hiện số phiên bản',
      );
      expect(input('sla-calendar-weekday_end').value).toBe('18:00');
      expect(input('sla-calendar-weekday_end').readOnly).toBe(true);
      expect(button('Lưu').disabled).toBe(true);
      await loadLatest();
      expect(button('Lưu').disabled).toBe(true);
      expect(server.writes).toHaveLength(1);
    });

    it('11-11.2: ghép rồi Lưu gửi cả hai thay đổi, id và base_version của bản mới', async () => {
      const { server } = await conflict({ saturday_end: '11:00' });
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      expect(input('sla-calendar-saturday_end').value).toBe('11:00');
      expect(server.writes).toHaveLength(1);
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => server.writes.length === 2, 'Phải gửi PUT thứ hai');
      expect(server.writes[1]).toStrictEqual({
        method: 'PUT',
        path: '/sla/calendars/900',
        body: { ...HOURS_BODY, weekday_end: '18:00', saturday_end: '11:00', base_version: 4 },
      });
      await dialogClosed();
    });

    it('11-11.3: hai mục xung đột khóa Lưu đến khi chọn hết, chọn hai kiểu ra đúng body', async () => {
      const server = startServer([makeCalendar()]);
      renderPage();
      await openRow(C, 'Sửa giờ làm');
      server.apply(41, 3, { weekday_end: '19:00', saturday_start: null, saturday_end: null });
      change('sla-calendar-weekday_end', '18:00');
      change('sla-calendar-saturday_end', '11:00');
      fireEvent.click(button('Lưu'));
      await screen.findByTestId('stale-load-latest');
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));

      const panel = screen.getByTestId('stale-version-panel').textContent ?? '';
      for (const text of ['08:00–18:00', '08:00–19:00', '08:00–11:00', 'Bản mới: Nghỉ']) {
        expectSafe(panel.includes(text), 'Khối xung đột phải hiện đủ hai giá trị');
      }
      fireEvent.click(screen.getByTestId('stale-choose-mine-weekday'));
      expect(button('Lưu').disabled).toBe(true);
      fireEvent.click(screen.getByTestId('stale-choose-mine-saturday'));
      expect(input('sla-calendar-saturday_end').value).toBe('11:00');
      fireEvent.click(screen.getByTestId('stale-choose-theirs-saturday'));
      expect(input('sla-calendar-saturday-off').checked).toBe(true);
      expect(button('Lưu').disabled).toBe(false);
      fireEvent.click(button('Lưu'));
      await dialogClosed();
      expect(server.writes[1]!.body).toStrictEqual({
        ...HOURS_BODY,
        weekday_end: '18:00',
        saturday_start: null,
        saturday_end: null,
        base_version: 4,
      });
    });

    it('R-01: chọn hết rồi sửa một ô giờ thì nút chọn khóa, bấm lại không đổi nháp, Lưu gửi đúng nháp', async () => {
      const { server } = await conflict({ weekday_end: '19:00' });
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      const choose = (side: 'mine' | 'theirs') =>
        screen.getByTestId<HTMLButtonElement>(`stale-choose-${side}-weekday`);
      fireEvent.click(choose('mine'));
      fireEvent.click(choose('theirs'));
      expect(input('sla-calendar-weekday_end').value).toBe('19:00');
      fireEvent.click(choose('mine'));
      expect(input('sla-calendar-weekday_end').value).toBe('18:00');
      fireEvent.click(input('sla-effective-at'));
      expect([choose('mine').disabled, choose('theirs').disabled]).toStrictEqual([false, false]);
      fireEvent.click(input('sla-effective-now'));
      change('sla-calendar-saturday_end', '11:00');
      expect([choose('mine').disabled, choose('theirs').disabled]).toStrictEqual([true, true]);
      fireEvent.click(choose('theirs'));
      expect(input('sla-calendar-weekday_end').value).toBe('18:00');
      fireEvent.click(button('Lưu'));
      await dialogClosed();
      expect(server.writes[1]!.body).toStrictEqual({
        ...HOURS_BODY,
        weekday_end: '18:00',
        saturday_end: '11:00',
        base_version: 4,
      });
    });

    it('11-11.4: bỏ phần tôi sửa thì ô nhập theo bản mới, 0 PUT thêm', async () => {
      const { server } = await conflict({ weekday_end: '19:00' });
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-discard'));
      expect(input('sla-calendar-weekday_end').value).toBe('19:00');
      expect(screen.queryByTestId('stale-version-panel')).toBeNull();
      expect(server.writes).toHaveLength(1);
    });

    it('11-11.5: GET sau 409 lỗi thì còn nháp, Lưu vẫn khóa kể cả khi nguồn ổn lại, thử lại GET được', async () => {
      const { server, queryClient } = await conflict({ saturday_end: '11:00' });
      server.nextGets.push(() =>
        Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
      );
      fireEvent.click(screen.getByTestId('stale-load-latest'));
      await screen.findByTestId('stale-retry-load');
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: ['sla', 'listCalendars'] });
      });
      expect(input('sla-calendar-weekday_end').value).toBe('18:00');
      expect(button('Lưu').disabled).toBe(true);
      fireEvent.click(screen.getByTestId('stale-retry-load'));
      await screen.findByTestId('stale-merge');
      expect(server.writes).toHaveLength(1);
    });

    it.each(['ghép', 'bỏ'] as const)(
      '11-11.6: %s khi bản mới hẹn muộn hơn thì thời điểm đang chọn về mặc định và có báo vi/en',
      async (action) => {
        const later = '2027-03-01T08:00:00+07:00';
        const server = startServer([makeCalendar()]);
        renderPage();
        await openRow(C, 'Sửa giờ làm');
        server.apply(41, 3, { effective_from: later });
        change('sla-calendar-weekday_end', '18:00');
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

    it('11-11: bản mới không còn lịch này thì báo và giữ Lưu khóa', async () => {
      const { server } = await conflict({ saturday_end: '11:00' });
      server.calendars = [];
      fireEvent.click(screen.getByTestId('stale-load-latest'));
      await waitForSafe(
        () => pageHas('Không tìm thấy bản ghi này trong dữ liệu mới nhất.'),
        'Phải báo không còn bản ghi',
      );
      expect(button('Lưu').disabled).toBe(true);
    });
  });

  it('11-13.1: 400 ở weekday_end hiện đúng ô vi/en, giữ nháp, không lộ dữ liệu thô', async () => {
    /** Câu lỗi gắn với ô giờ kết thúc ngày thường qua `aria-describedby`. */
    const fieldErrorHas = (text: string) =>
      (input('sla-calendar-weekday_end').getAttribute('aria-describedby') ?? '')
        .split(' ')
        .some((id) => document.getElementById(id)?.textContent?.includes(text) === true);
    const server = startServer([makeCalendar()]);
    server.nextWrites.push(() =>
      Promise.reject(
        new ApiRequestError(400, 'VALIDATION_FAILED', 'raw hours 400', {
          issues: [{ path: ['weekday_end'], message: 'raw issue' }],
        }),
      ),
    );
    renderPage();
    await openRow(C, 'Sửa giờ làm');
    change('sla-calendar-weekday_end', '18:00');
    fireEvent.click(button('Lưu'));
    await waitForSafe(
      () => input('sla-calendar-weekday_end').getAttribute('aria-invalid') === 'true',
      'Lỗi phải gắn ở ô giờ kết thúc ngày thường',
    );
    expect(input('sla-calendar-saturday_end').getAttribute('aria-invalid')).not.toBe('true');
    expectSafe(fieldErrorHas('Dữ liệu nhập chưa hợp lệ'), 'Câu lỗi vi phải ở ô giờ kết thúc');
    expectSafe(!pageHas('raw'), 'Tiếng Việt không được lộ dữ liệu thô');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(fieldErrorHas('The submitted data is invalid'), 'Câu lỗi en phải ở ô giờ kết thúc');
    expectSafe(
      !pageHas('Dữ liệu nhập chưa hợp lệ') && !pageHas('raw'),
      'Tiếng Anh không lộ dữ liệu thô',
    );
    expect(input('sla-calendar-weekday_end').value).toBe('18:00');
    expect(button('Save').disabled).toBe(false);
  });

  it.each([
    {
      name: 'đường dẫn lạ',
      error: new ApiRequestError(400, 'VALIDATION_FAILED', 'raw path', {
        issues: [{ path: ['unknown', 0, 'x'], message: 'raw issue' }],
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
      const alertHas = (value: string) =>
        screen.getAllByRole('alert').some((item) => item.textContent?.includes(value) === true);
      const server = startServer([makeCalendar()]);
      server.nextWrites.push(() => Promise.reject(error));
      renderPage();
      await openRow(C, 'Sửa giờ làm');
      change('sla-calendar-weekday_end', '18:00');
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => alertHas(text), 'Phải hiện câu dịch chung ở vùng lỗi');
      const leaks = () => ['raw', '7654321', 'LOCK_TIMEOUT'].some(pageHas);
      expectSafe(!leaks(), 'Tiếng Việt không được lộ dữ liệu thô');
      expect(input('sla-calendar-weekday_end').value).toBe('18:00');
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
