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
import { buildManagementNavItems } from '../../layout/nav-items';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';
import * as customerQueries from '../../queries/customers';
import type { CustomerFieldProps } from '../users/CustomerField';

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

/** Đếm số lần dựng ô khách hàng thật, để kiểm vai thiếu quyền không dựng ô này. */
const customerFieldSpy = { renders: 0 };

vi.mock('../users/CustomerField', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../users/CustomerField')>();
  return {
    ...actual,
    CustomerField: function WrappedCustomerField(props: CustomerFieldProps) {
      customerFieldSpy.renders += 1;
      return <actual.CustomerField {...props} />;
    },
  };
});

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

describe('SLA-02 CalendarsPage: bảng lịch, quyền, nguồn tham chiếu, tùy chọn cột', () => {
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

  beforeEach(() => {
    customerFieldSpy.renders = 0;
  });

  it('11-1: route và menu lịch làm việc chỉ mở cho vai có sla.manage', () => {
    const allowed = makeMe({ permissions: ['sla.manage'] });
    const refused = makeMe({ permissions: ['customer.view'] });
    const item = buildManagementNavItems(managementRoutes).find(
      (entry) => entry.path === '/lich-lam-viec',
    );
    expect(item?.labelKey).toBe('nav:calendars');
    expect(hasRouteAccess(allowed, item!.access)).toBe(true);
    expect(canEnter('/lich-lam-viec', allowed, managementRoutes)).toBe(true);
    expect(hasRouteAccess(refused, item!.access)).toBe(false);
    expect(canEnter('/lich-lam-viec', refused, managementRoutes)).toBe(false);
  });

  it('11-7: mỗi lần ghi sau dùng id và phiên bản mới, sửa giờ và sửa ngày lễ không làm mất phần của nhau', async () => {
    const holidays = [holiday('2027-01-01', 'Tết Dương lịch'), holiday('2027-04-30', 'Thống nhất')];
    const server = startServer([makeCalendar({ holidays })]);
    renderPage();
    await openRow(C, 'Sửa giờ làm');
    change('sla-calendar-weekday_end', '18:00');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expectSafe(pageHas('Đã lưu giờ làm việc.'), 'Lưu giờ xong phải có thông báo');

    await openRow(C, 'Sửa ngày lễ');
    change('sla-holiday-name-2', 'Ngày Thống nhất');
    fireEvent.click(button('Lưu'));
    await waitForSafe(() => server.writes.length === 2, 'Phải gửi lệnh ghi thứ hai');
    expect(server.writes[1]!.body['calendar_id']).toBe(900);
    await dialogClosed();
    expectSafe(pageHas('Đã lưu ngày lễ.'), 'Lưu ngày lễ xong phải có thông báo');

    await openRow(C, 'Sửa giờ làm');
    expect(input('sla-calendar-weekday_end').value).toBe('18:00');
    fireEvent.click(button('Hủy'));

    expect(server.writes).toStrictEqual([
      {
        method: 'PUT',
        path: '/sla/calendars/41',
        body: { ...HOURS_BODY, weekday_end: '18:00', base_version: 3 },
      },
      {
        method: 'PUT',
        path: '/sla/holidays',
        body: {
          calendar_id: 900,
          base_version: 4,
          holidays: [
            { date: '2027-01-01', name: 'Tết Dương lịch' },
            { date: '2027-04-30', name: 'Ngày Thống nhất' },
          ],
        },
      },
    ]);
  });

  it('11-9: thời điểm áp dụng hiện theo +07:00 dù máy chủ trả múi giờ khác', async () => {
    startServer([makeCalendar({ effective_from: '2026-12-31T18:30:00Z' })]);
    renderPage();
    const row = await screen.findByTestId(`sla-calendar-row-${C}`);
    expectSafe(
      row.textContent?.includes('Áp dụng từ 01/01/2027 01:30') === true,
      'Thời điểm phải hiện theo +07:00',
    );
  });

  it('11-12.2: thiếu customer.view thì khóa hai phạm vi có khách hàng, không đọc tên, vẫn tạo được lịch theo trạm', async () => {
    const getCustomer = vi.spyOn(customerQueries, 'useGetCustomer');
    const server = startServer([makeCalendar()]);
    renderPage(['sla.manage']);
    const row = await screen.findByTestId(`sla-calendar-row-${C}`);
    expectSafe(
      row.textContent?.includes('Cần quyền customer.view để xem tên') === true,
      'Ô khách hàng phải nêu đúng quyền còn thiếu',
    );
    expectSafe(
      getCustomer.mock.calls.length > 0 && getCustomer.mock.calls.every(([, on]) => on === false),
      'useGetCustomer phải được gọi với enabled = false',
    );

    await waitForSafe(() => !input('sla-calendar-create-btn').disabled, 'Nút tạo phải mở');
    fireEvent.click(screen.getByTestId('sla-calendar-create-btn'));
    const scopes = await screen.findByTestId('sla-calendar-scope');
    expect(input('sla-calendar-scope-CUSTOMER_STATION').disabled).toBe(true);
    expect(input('sla-calendar-scope-CUSTOMER').disabled).toBe(true);
    expect(input('sla-calendar-scope-STATION').checked).toBe(true);
    expectSafe(
      scopes.textContent?.includes('Thiếu quyền Xem khách hàng.') === true,
      'Ô phạm vi phải nêu quyền còn thiếu',
    );
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      row.textContent?.includes('The customer.view permission is required to see the name') ===
        true && scopes.textContent?.includes('Missing permission View customers.') === true,
      'Câu thiếu quyền phải có bản tiếng Anh ở ô khách hàng và ô phạm vi',
    );
    expectSafe(!pageHas('Thiếu quyền Xem khách hàng'), 'Tiếng Anh không còn câu tiếng Việt');
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(customerFieldSpy.renders).toBe(0);

    const station = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Trạm' });
    await waitForSafe(() => !station.disabled, 'Ô trạm phải dùng được');
    fireEvent.click(station);
    fireEvent.click(await screen.findByRole('option', { name: 'Trạm Bắc' }));
    change('sla-calendar-weekday_start', '08:00');
    change('sla-calendar-weekday_end', '17:00');
    fireEvent.click(input('sla-calendar-saturday-off'));
    fireEvent.click(input('sla-calendar-sunday-off'));
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.writes[0]!.body['customer_id']).toBeNull();
    expect(server.writes[0]!.body['station_id']).toBe(7);
  });

  it('11-12.3: thiếu customer.view vẫn sửa được lịch của khách hàng, phạm vi còn nguyên', async () => {
    const server = startServer([makeCalendar()]);
    renderPage(['sla.manage']);
    await openRow(C, 'Sửa giờ làm');
    change('sla-calendar-weekday_end', '18:00');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    await openRow(C, 'Sửa ngày lễ');
    fireEvent.click(screen.getByTestId('sla-holiday-add'));
    change('sla-holiday-date-1', '2027-01-01');
    change('sla-holiday-name-1', 'Tết Dương lịch');
    fireEvent.click(button('Lưu'));
    await dialogClosed();
    expect(server.calendars[0]!.version).toBe(5);
    expect(server.calendars[0]!.customer_id).toBe(22);
    expect(server.calendars[0]!.station_id).toBeNull();
  });

  it('11-14: lưu cột gửi đúng tập đã chọn có tiền tố calendars., filters_json rỗng, mở lại hiện đúng cột', async () => {
    const server = startServer([makeCalendar()]);
    const queryClient = createTestQueryClient();
    const first = renderPage(undefined, queryClient);
    await screen.findByTestId(`sla-calendar-row-${C}`);
    fireEvent.click(button('Cột hiển thị'));
    for (const name of ['Trạm', 'Ngày thường', 'Thứ Bảy', 'Phiên bản']) {
      fireEvent.click(await screen.findByRole('checkbox', { name }));
    }
    fireEvent.click(button('Lưu tùy chọn'));
    await waitForSafe(() => server.preferences['columns_json'] !== null, 'Phải lưu tùy chọn');
    expect(server.preferences).toStrictEqual({
      screen_code: 'SLA-02',
      columns_json: [
        'calendars.customer',
        'calendars.sunday',
        'calendars.holidays',
        'calendars.effective_from',
      ],
      filters_json: {},
    });

    first.unmount();
    renderPage();
    await screen.findByTestId(`sla-calendar-row-${C}`);
    const headers = () => screen.getAllByRole('columnheader').map((item) => item.textContent);
    await waitForSafe(() => headers().length === 6, 'Bảng phải còn đúng số cột đã lưu');
    expect(headers()).toStrictEqual([
      'Phạm vi',
      'Khách hàng',
      'Chủ nhật',
      'Số ngày lễ',
      'Thời điểm áp dụng',
      'Thao tác',
    ]);
  });

  it('11-19.1: một tên khách hàng lỗi chỉ ảnh hưởng ô đó vi/en, dòng khác và nút sửa vẫn dùng được', async () => {
    startServer([makeCalendar(), makeCalendar({ id: 42, customer_id: 23 })]);
    renderPage();
    const failed = await screen.findByTestId('sla-calendar-row-23:-');
    const rowHas = (row: HTMLElement, text: string) => row.textContent?.includes(text) === true;
    await waitForSafe(() => rowHas(failed, 'Chưa tải được tên'), 'Ô tên lỗi phải báo riêng');
    expectSafe(
      rowHas(screen.getByTestId(`sla-calendar-row-${C}`), 'Ngân hàng A'),
      'Dòng khác phải còn tên',
    );
    expectSafe(!pageHas('raw customer') && !rowHas(failed, '23'), 'Không lộ lỗi thô hay id');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(rowHas(failed, 'Could not load the name'), 'Câu lỗi tên phải có bản tiếng Anh');
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    await openRow('23:-', 'Sửa giờ làm');
    expectSafe(input('sla-calendar-weekday_end').value === '17:00', 'Vẫn mở sửa được dòng lỗi tên');
  });

  it('11-19.2: trạm ngoài danh sách được xem hiện câu riêng vi/en, không hiện id', async () => {
    startServer([makeCalendar({ customer_id: null, station_id: 98765 })]);
    renderPage();
    const row = await screen.findByTestId('sla-calendar-row--:98765');
    const rowHas = (text: string) => row.textContent?.includes(text) === true;
    await waitForSafe(() => !rowHas('Đang tải'), 'Danh sách trạm phải tải xong');
    expectSafe(!rowHas('98765'), 'Không được hiện id trạm');
    expectSafe(rowHas('Trạm ngoài phạm vi được xem'), 'Phải hiện câu trạm ngoài phạm vi');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(rowHas('Station outside your viewing scope'), 'Câu trạm phải có bản tiếng Anh');
  });

  it('11-19.4: lỗi tải trạm thì khóa ô trạm, báo vi/en và thử lại được ngay trong hộp', async () => {
    const server = startServer([makeCalendar({ customer_id: null, station_id: 7 })]);
    const stationsOk = server.stations;
    server.stations = () =>
      Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw stations'));
    renderPage();
    const row = await screen.findByTestId('sla-calendar-row--:7');
    await waitForSafe(
      () => row.textContent?.includes('Chưa tải được tên') === true,
      'Ô trạm trong bảng phải báo chưa tải được tên',
    );
    await waitForSafe(() => !input('sla-calendar-create-btn').disabled, 'Nút tạo phải mở');
    fireEvent.click(screen.getByTestId('sla-calendar-create-btn'));
    const dialog = await screen.findByRole('dialog');
    const station = () => within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Trạm' });
    expect(station().disabled).toBe(true);
    const error = within(dialog).getByTestId('source-error-stations');
    expectSafe(
      error.textContent?.includes('Chưa tải được danh sách trạm') === true &&
        !pageHas('raw stations'),
      'Hộp phải báo lỗi tải trạm bằng câu dịch',
    );
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      error.textContent?.includes('Could not load the station list') === true,
      'Câu lỗi trạm phải có bản tiếng Anh',
    );
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    server.stations = stationsOk;
    fireEvent.click(within(error).getByRole('button'));
    await waitForSafe(() => !station().disabled, 'Thử lại xong thì ô trạm phải mở');
  });

  it('danh sách lịch lỗi thì báo câu dịch, thử lại được', async () => {
    const server = startServer([makeCalendar()]);
    server.nextGets.push(() =>
      Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
    );
    renderPage();
    await waitForSafe(() => pageHas('Máy chủ gặp sự cố'), 'Phải hiện câu lỗi dịch');
    expectSafe(!pageHas('raw 500'), 'Không lộ lỗi thô');
    fireEvent.click(button('Thử lại'));
    await screen.findByTestId(`sla-calendar-row-${C}`);
  });
});
