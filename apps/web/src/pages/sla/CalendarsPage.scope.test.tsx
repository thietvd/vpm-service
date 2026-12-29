import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { MeDto, Permission, WorkCalendarDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import { CalendarsPage } from './CalendarsPage';
import type { StaleVersionPanelProps } from './StaleVersionPanel';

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

const ME_ID = 5;
const NOW = '2026-12-24T10:00:00+07:00';
const LIST_KEY = ['sla', 'listCalendars', ME_ID];

/** Trạm mình là 7; 98 là trạm cấp trên, không có trong danh sách trạm được xem. */
const OWN = '-:7';
const PARENT = '-:98';
const CUSTOMER = '22:-';
const DEFAULT = '-:-';
const AT_STATION: MeDto['stations'] = { all: false, ids: [7] };
const ALL_STATIONS: MeDto['stations'] = { all: true, ids: [] };
const NO_STATION: MeDto['stations'] = { all: false, ids: [] };

function makeCalendar(overrides: Partial<WorkCalendarDto> = {}): WorkCalendarDto {
  return {
    id: 41,
    customer_id: null,
    station_id: 7,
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

/** Danh sách của người theo trạm 7: chỉ lịch của trạm mình được sửa. */
const SCOPED_LIST = [
  makeCalendar({ id: 1, station_id: null, can_edit: false }),
  makeCalendar({ id: 2, station_id: null, customer_id: 22, can_edit: false }),
  makeCalendar({ id: 3, station_id: 98, can_edit: false }),
  makeCalendar(),
];

interface SentWrite {
  method: string;
  path: string;
  body: unknown;
}

/**
 * Máy chủ giả: GET trả `calendars`, lệnh ghi chỉ trả phản hồi dựng sẵn. Mỗi GET làm đồng hồ giả
 * nhích 1 giây như các tệp kiểm khác của màn này.
 */
function startServer(initial: WorkCalendarDto[]) {
  const server = {
    calendars: initial,
    gets: 0,
    writes: [] as SentWrite[],
    nextWrites: [] as Array<() => Promise<unknown>>,
    nextGets: [] as Array<() => Promise<WorkCalendarDto[]>>,
    stations: (): Promise<unknown> => Promise.resolve([{ id: 7, name: 'Trạm Bắc' }]),
  };
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (path === '/sla/calendars' && method === 'GET') {
      server.gets += 1;
      vi.setSystemTime(Date.now() + 1000);
      return server.nextGets.shift()?.() ?? Promise.resolve(server.calendars);
    }
    if (path.startsWith('/sla/')) {
      server.writes.push({ method, path, body: opts?.body });
      return server.nextWrites.shift()!();
    }
    if (path === '/stations') {
      return server.stations();
    }
    if (path === '/customers') {
      return Promise.resolve({ items: [{ id: 22, name: 'Ngân hàng A' }], total: 1 });
    }
    if (path === '/customers/22') {
      return Promise.resolve({ id: 22, name: 'Ngân hàng A' });
    }
    return Promise.resolve({ screen_code: 'SLA-02', columns_json: null, filters_json: null });
  });
  return server;
}

function renderPage(
  stations: MeDto['stations'],
  permissions: Permission[] = ['sla.manage', 'customer.view'],
) {
  const queryClient = createTestQueryClient();
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['CUSTOM_SLA'], permissions, stations }),
    scopeGeneration: 1,
  });
  const Wrapper = session.createWrapper(queryClient);
  render(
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
  return { queryClient };
}

const input = (testId: string) => screen.getByTestId<HTMLInputElement>(testId);
const change = (testId: string, value: string) =>
  fireEvent.change(input(testId), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pageHas = (text: string) => document.body.textContent?.includes(text) === true;
const alertHas = (text: string) =>
  screen.queryAllByRole('alert').some((item) => item.textContent?.includes(text) === true);
const createButton = () => screen.queryByTestId<HTMLButtonElement>('sla-calendar-create-btn');
const rowOf = (key: string) => screen.getByTestId(`sla-calendar-row-${key}`);
const switchTo = (lang: 'vi' | 'en') =>
  act(async () => {
    await i18n.changeLanguage(lang);
  });

/** Tên việc của từng nút trên một dòng, bỏ phần số thứ tự và phạm vi. */
const actionsOf = (key: string) =>
  within(rowOf(key))
    .queryAllByRole('button')
    .map((item) => item.getAttribute('aria-label')?.split(',')[0]);

const EDIT_KINDS = ['hours', 'holidays'] as const;
const KINDS = ['create', ...EDIT_KINDS] as const;
type Kind = (typeof KINDS)[number];
const SENT_HOURS = {
  weekday_start: '08:00',
  weekday_end: '18:00',
  sunday_start: null,
  sunday_end: null,
  timezone: '+07:00',
};
/** Lệnh ghi đầy đủ của nháp do `fillDraft` nhập trên `makeCalendar()`. */
const WRITE_OF: Record<Kind, SentWrite> = {
  create: {
    method: 'POST',
    path: '/sla/calendars',
    body: {
      ...SENT_HOURS,
      customer_id: null,
      station_id: 7,
      saturday_start: null,
      saturday_end: null,
      holidays: [],
    },
  },
  hours: {
    method: 'PUT',
    path: '/sla/calendars/41',
    body: { ...SENT_HOURS, saturday_start: '08:00', saturday_end: '12:00', base_version: 3 },
  },
  holidays: {
    method: 'PUT',
    path: '/sla/holidays',
    body: {
      calendar_id: 41,
      base_version: 3,
      holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
    },
  },
};
const expectWrites = (server: { writes: SentWrite[] }, expected: SentWrite[]) =>
  expectSafeEqual(server.writes, expected, 'Các lệnh ghi đã gửi phải đúng cả thân');

async function openKind(kind: Kind) {
  await screen.findByTestId(`sla-calendar-row-${OWN}`);
  await waitForSafe(() => createButton()?.disabled === false, 'Màn phải mở khóa');
  if (kind === 'create') {
    fireEvent.click(createButton()!);
  } else {
    const name = kind === 'hours' ? /Sửa giờ làm/ : /Sửa ngày lễ/;
    fireEvent.click(within(rowOf(OWN)).getByRole('button', { name }));
  }
  await screen.findByRole('dialog');
}

/** Nhập một nháp hợp lệ để nút Lưu gửi được. */
async function fillDraft(kind: Kind) {
  if (kind === 'holidays') {
    fireEvent.click(await screen.findByTestId('sla-holiday-add'));
    change('sla-holiday-date-1', '2027-01-01');
    change('sla-holiday-name-1', 'Tết Dương lịch');
    return;
  }
  if (kind === 'create') {
    fireEvent.click(input('sla-calendar-scope-STATION'));
    const station = screen.getByRole<HTMLInputElement>('combobox', { name: 'Trạm' });
    await waitForSafe(() => !station.disabled, 'Ô trạm phải dùng được');
    fireEvent.click(station);
    fireEvent.click(await screen.findByRole('option', { name: 'Trạm Bắc' }));
    change('sla-calendar-weekday_start', '08:00');
    fireEvent.click(input('sla-calendar-saturday-off'));
    fireEvent.click(input('sla-calendar-sunday-off'));
  }
  change('sla-calendar-weekday_end', '18:00');
}

type DraftField = [name: string, value: string | boolean];
/** Mọi ô của hộp đang mở theo thứ tự trên màn. */
const draftOf = (): DraftField[] =>
  [...screen.getByRole('dialog').querySelectorAll<HTMLInputElement>('input')]
    .filter((item) => item.type !== 'hidden')
    .map((item) => [
      item.dataset['testid'] ?? 'ô không có mã',
      item.type === 'radio' || item.type === 'checkbox' ? item.checked : item.value,
    ]);
const FROM_NOW: DraftField[] = [
  ['sla-effective-now', true],
  ['sla-effective-at', false],
];
const DRAFT: Record<Kind, DraftField[]> = {
  create: [
    ['sla-calendar-scope-CUSTOMER_STATION', false],
    ['sla-calendar-scope-STATION', true],
    ['sla-calendar-station', 'Trạm Bắc'],
    ['sla-calendar-weekday_start', '08:00'],
    ['sla-calendar-weekday_end', '18:00'],
    ['sla-calendar-saturday-off', true],
    ['sla-calendar-saturday_start', ''],
    ['sla-calendar-saturday_end', ''],
    ['sla-calendar-sunday-off', true],
    ['sla-calendar-sunday_start', ''],
    ['sla-calendar-sunday_end', ''],
    ...FROM_NOW,
  ],
  hours: [
    ['sla-calendar-weekday_start', '08:00'],
    ['sla-calendar-weekday_end', '18:00'],
    ['sla-calendar-saturday-off', false],
    ['sla-calendar-saturday_start', '08:00'],
    ['sla-calendar-saturday_end', '12:00'],
    ['sla-calendar-sunday-off', true],
    ['sla-calendar-sunday_start', ''],
    ['sla-calendar-sunday_end', ''],
    ...FROM_NOW,
  ],
  holidays: [
    ['sla-holiday-date-1', '2027-01-01'],
    ['sla-holiday-name-1', 'Tết Dương lịch'],
    ...FROM_NOW,
  ],
};
const expectDraft = (kind: Kind) =>
  expectSafeEqual(draftOf(), DRAFT[kind], 'Nháp phải còn đủ mọi ô đã nhập');

const lockedList = () => [makeCalendar({ can_edit: false })];
const staleError = () =>
  new ApiRequestError(409, 'STALE_VERSION', 'raw stale', { current_version: 4 });
const refusal = (status: number) =>
  new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'raw refusal');

describe('SLA-02 CalendarsPage: lịch theo phạm vi trạm (#298)', () => {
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

  describe('T09-05: phần chỉ xem', () => {
    it.each(['Sửa giờ làm', 'Sửa ngày lễ'])(
      'bảng: nút "%s" chỉ có ở lịch của trạm mình, dòng chỉ xem vẫn đủ ô',
      async (action) => {
        startServer(SCOPED_LIST);
        renderPage(AT_STATION);
        await screen.findByTestId(`sla-calendar-row-${OWN}`);
        const owners = [DEFAULT, CUSTOMER, PARENT, OWN].filter((key) =>
          actionsOf(key).includes(action),
        );
        expect(owners).toStrictEqual([OWN]);
        const cells = [DEFAULT, CUSTOMER, PARENT, OWN].map(
          (key) => rowOf(key).querySelectorAll('td').length,
        );
        const headers = screen.getAllByRole('columnheader').length;
        expect(cells).toStrictEqual([headers, headers, headers, headers]);
        expectSafe(
          rowOf(PARENT).querySelector('td:last-child')?.childElementCount === 0,
          'Ô thao tác của dòng chỉ xem phải rỗng',
        );
      },
    );

    it('thẻ điện thoại: dòng chỉ xem không còn nút lẫn vạch ngăn của phần nút', async () => {
      media.setWidth(24);
      startServer(SCOPED_LIST);
      renderPage(AT_STATION);
      await screen.findByTestId(`sla-calendar-row-${OWN}`);
      const card = (key: string) => ({
        buttons: actionsOf(key),
        separators: within(rowOf(key)).queryAllByRole('separator').length,
      });
      for (const key of [DEFAULT, CUSTOMER, PARENT]) {
        expect(card(key)).toStrictEqual({ buttons: [], separators: 1 });
      }
      expect(card(OWN)).toStrictEqual({
        buttons: ['Sửa giờ làm', 'Sửa ngày lễ'],
        separators: 2,
      });
    });

    it('lịch trạm cha hiện "Trạm cấp trên" vi/en, lịch trạm mình hiện tên', async () => {
      startServer(SCOPED_LIST);
      renderPage(AT_STATION);
      await screen.findByTestId(`sla-calendar-row-${PARENT}`);
      const rowHas = (key: string, text: string) => rowOf(key).textContent?.includes(text) === true;
      await waitForSafe(() => rowHas(OWN, 'Trạm Bắc'), 'Danh sách trạm phải tải xong');
      expectSafe(rowHas(PARENT, 'Trạm cấp trên'), 'Phải hiện câu trạm cấp trên');
      expectSafe(!pageHas('Trạm ngoài phạm vi được xem'), 'Không dùng câu dự phòng');
      expectSafe(!rowHas(PARENT, '98'), 'Không được hiện id trạm');
      await switchTo('en');
      expectSafe(rowHas(PARENT, 'Parent station'), 'Câu trạm cấp trên phải có bản tiếng Anh');
      expectSafe(!pageHas('Trạm cấp trên'), 'Tiếng Anh không còn câu tiếng Việt');
    });

    it('[Hồi quy] trạm đang tải hay lỗi thì lịch chỉ xem vẫn hiện câu tải tên', async () => {
      const server = startServer(SCOPED_LIST);
      const stations = createDeferred<unknown>();
      server.stations = () => stations.promise;
      renderPage(AT_STATION);
      await screen.findByTestId(`sla-calendar-row-${PARENT}`);
      const rowHas = (text: string) => rowOf(PARENT).textContent?.includes(text) === true;
      expectSafe(rowHas('Đang tải tên…'), 'Đang tải thì phải hiện câu đang tải');
      await act(async () => {
        stations.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw stations'));
        await stations.promise.catch(() => undefined);
      });
      await waitForSafe(() => rowHas('Chưa tải được tên'), 'Tải lỗi thì phải hiện câu lỗi');
    });

    it.each([
      { who: 'theo trạm', stations: AT_STATION, scopes: ['CUSTOMER_STATION', 'STATION'] },
      {
        who: 'có tất cả trạm',
        stations: ALL_STATIONS,
        scopes: ['CUSTOMER_STATION', 'CUSTOMER', 'STATION'],
      },
    ])('hộp tạo của người $who có đúng các phạm vi $scopes', async ({ stations, scopes }) => {
      startServer(SCOPED_LIST);
      renderPage(stations);
      await openKind('create');
      const options = () =>
        within(screen.getByTestId('sla-calendar-scope')).getAllByRole<HTMLInputElement>('radio');
      expect(options().map((item) => item.value)).toStrictEqual(scopes);
      expect(options().map((item) => item.disabled)).toStrictEqual(scopes.map(() => false));
      expect(input('sla-calendar-scope-CUSTOMER_STATION').checked).toBe(true);
    });

    it('hộp tạo của người theo trạm thiếu customer.view: chọn sẵn Trạm, khóa Khách hàng tại trạm', async () => {
      startServer(SCOPED_LIST);
      renderPage(AT_STATION, ['sla.manage']);
      await openKind('create');
      expect(screen.queryByTestId('sla-calendar-scope-CUSTOMER')).toBeNull();
      expect(input('sla-calendar-scope-CUSTOMER_STATION').disabled).toBe(true);
      expect(input('sla-calendar-scope-STATION').checked).toBe(true);
    });

    it.each([
      { who: 'không được gán trạm nào', stations: NO_STATION, shown: false },
      { who: 'theo trạm', stations: AT_STATION, shown: true },
      { who: 'có tất cả trạm, không có trạm gán riêng', stations: ALL_STATIONS, shown: true },
    ])('nút Tạo lịch của người $who: $shown', async ({ stations, shown }) => {
      startServer(SCOPED_LIST);
      renderPage(stations);
      await screen.findByTestId(`sla-calendar-row-${DEFAULT}`);
      expect(createButton() !== null).toBe(shown);
      // Các nút khác của màn vẫn còn.
      expect(button('Cột hiển thị').disabled).toBe(false);
      expect(actionsOf(OWN)).toStrictEqual(['Sửa giờ làm', 'Sửa ngày lễ']);
    });
  });

  describe('T09-06: quyền sửa mất khi hộp đang mở, lệnh lưu bị từ chối', () => {
    it.each(EDIT_KINDS)(
      '%s: danh sách mới có can_edit sai thì khóa Lưu, báo vi/en, còn nháp, 0 PUT; đúng lại thì mở',
      async (kind) => {
        const server = startServer([makeCalendar()]);
        const { queryClient } = renderPage(AT_STATION);
        await openKind(kind);
        await fillDraft(kind);
        expect(button('Lưu').disabled).toBe(false);

        server.calendars = lockedList();
        await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
        await waitForSafe(() => button('Lưu').disabled, 'Mất quyền sửa thì phải khóa Lưu');
        expectSafe(alertHas('Chưa có bản mới nhất của lịch này'), 'Phải báo chưa có bản mới');
        expectDraft(kind);
        fireEvent.click(button('Lưu'));
        await switchTo('en');
        expectSafe(alertHas('The latest version of this calendar'), 'Câu báo phải có bản en');
        await switchTo('vi');
        expect(server.gets).toBe(2);
        expectWrites(server, []);

        server.calendars = [makeCalendar()];
        fireEvent.click(screen.getByTestId('sla-calendar-retry-base'));
        await waitForSafe(() => !button('Lưu').disabled, 'Có quyền sửa lại thì phải mở Lưu');
        expectDraft(kind);
        expectWrites(server, []);
      },
    );

    it.each(EDIT_KINDS)(
      '%s: cache vừa có can_edit sai mà hộp chưa dựng lại thì bấm Lưu không gửi PUT',
      async (kind) => {
        const server = startServer([makeCalendar()]);
        const { queryClient } = renderPage(AT_STATION);
        await openKind(kind);
        await fillDraft(kind);
        const save = button('Lưu');
        act(() => {
          queryClient.setQueryData(LIST_KEY, lockedList());
          expectSafe(!save.disabled, 'Hộp phải còn chưa dựng lại');
          fireEvent.click(save);
        });
        await waitForSafe(() => button('Lưu').disabled, 'Dựng lại thì phải khóa Lưu');
        expectWrites(server, []);
        expectDraft(kind);
      },
    );

    it.each(EDIT_KINDS)(
      '%s: tải bản mới sau 409 mà can_edit sai thì báo không còn bản ghi, giữ Lưu khóa, còn nháp',
      async (kind) => {
        const server = startServer([makeCalendar()]);
        renderPage(AT_STATION);
        await openKind(kind);
        await fillDraft(kind);
        server.nextWrites.push(() => Promise.reject(staleError()));
        fireEvent.click(button('Lưu'));
        const load = await screen.findByTestId('stale-load-latest');
        server.calendars = lockedList();
        fireEvent.click(load);
        await waitForSafe(
          () => pageHas('Không tìm thấy bản ghi này trong dữ liệu mới nhất.'),
          'Phải báo không còn bản ghi',
        );
        expect(screen.queryByTestId('stale-merge')).toBeNull();
        expect(button('Lưu').disabled).toBe(true);
        expectDraft(kind);
        expect(server.gets).toBe(2);
        expectWrites(server, [WRITE_OF[kind]]);
      },
    );

    it.each(EDIT_KINDS)(
      '%s: cache vừa có can_edit sai mà bảng chưa dựng lại thì bấm nút sửa không mở hộp',
      async (kind) => {
        startServer([makeCalendar()]);
        const { queryClient } = renderPage(AT_STATION);
        await screen.findByTestId(`sla-calendar-row-${OWN}`);
        await waitForSafe(() => createButton()?.disabled === false, 'Màn phải mở khóa');
        const name = kind === 'hours' ? /Sửa giờ làm/ : /Sửa ngày lễ/;
        const edit = within(rowOf(OWN)).getByRole('button', { name });
        act(() => {
          queryClient.setQueryData(LIST_KEY, lockedList());
          expectSafe(edit.isConnected, 'Bảng phải còn chưa dựng lại');
          fireEvent.click(edit);
        });
        await waitForSafe(() => actionsOf(OWN).length === 0, 'Bảng phải bỏ nút sửa');
        expect(screen.queryByRole('dialog')).toBeNull();
      },
    );

    /** Bản 4 khác bản gốc ở ô không sửa, nên Ghép hay Bỏ đều làm nháp đổi. */
    const LATEST: Record<(typeof EDIT_KINDS)[number], Partial<WorkCalendarDto>> = {
      hours: { id: 42, version: 4, saturday_end: '11:00' },
      holidays: {
        id: 42,
        version: 4,
        holidays: [
          {
            id: 1,
            calendar_id: 42,
            date: '2027-04-30',
            name: 'Ngày Thống nhất',
            created_at: '2026-12-24T09:00:00+07:00',
            updated_at: '2026-12-24T09:00:00+07:00',
          },
        ],
      },
    };
    const hasPanel = () => screen.queryByTestId('stale-version-panel') !== null;

    /** Lưu nhận 409 rồi tải bản 4 còn được sửa: hộp chờ chọn Ghép hoặc Bỏ. */
    async function loadAfterConflict(kind: (typeof EDIT_KINDS)[number]) {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage(AT_STATION);
      await openKind(kind);
      await fillDraft(kind);
      server.nextWrites.push(() => Promise.reject(staleError()));
      fireEvent.click(button('Lưu'));
      const load = await screen.findByTestId('stale-load-latest');
      server.calendars = [makeCalendar(LATEST[kind])];
      fireEvent.click(load);
      await screen.findByTestId('stale-merge');
      const loseRight = async () => {
        server.calendars = [makeCalendar({ ...LATEST[kind], can_edit: false })];
        await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
        await waitForSafe(() => actionsOf(OWN).length === 0, 'Danh sách mới phải được dùng');
      };
      return { server, queryClient, loseRight };
    }

    it.each(EDIT_KINDS)(
      '%s: đã tải bản mới sau 409 rồi mất quyền sửa thì báo vi/en, hết Ghép/Bỏ; có quyền lại thì hiện lại',
      async (kind) => {
        const { server, loseRight } = await loadAfterConflict(kind);
        await loseRight();
        expect(hasPanel()).toBe(false);
        expectSafe(alertHas('Chưa có bản mới nhất của lịch này'), 'Phải báo chưa có bản mới');
        expect(button('Lưu').disabled).toBe(true);
        expectDraft(kind);
        fireEvent.click(button('Lưu'));
        await switchTo('en');
        expectSafe(alertHas('The latest version of this calendar'), 'Câu báo phải có bản en');
        await switchTo('vi');
        expectWrites(server, [WRITE_OF[kind]]);

        server.calendars = [makeCalendar(LATEST[kind])];
        fireEvent.click(screen.getByTestId('sla-calendar-retry-base'));
        await waitForSafe(() => actionsOf(OWN).length === 2, 'Phải có quyền sửa lại');
        expect(screen.queryByTestId('stale-discard')).not.toBeNull();
        expectSafe(!alertHas('Chưa có bản mới nhất của lịch này'), 'Có quyền lại thì hết cảnh báo');
        expectDraft(kind);
        fireEvent.click(screen.getByTestId('stale-merge'));
        await waitForSafe(() => !button('Lưu').disabled, 'Ghép xong thì phải mở Lưu');
        expectWrites(server, [WRITE_OF[kind]]);
      },
    );

    const HELD_CALLS = EDIT_KINDS.flatMap((kind) =>
      ['Ghép', 'Bỏ'].flatMap((held) =>
        ['trước khi hộp dựng lại', 'sau khi hộp dựng lại'].map((moment) => ({
          kind,
          held,
          moment,
        })),
      ),
    );

    it.each(HELD_CALLS)(
      '$kind: mất quyền rồi gọi lại $held giữ từ trước, $moment: nháp không đổi, 0 PUT thêm',
      async ({ kind, held, moment }) => {
        const { server, queryClient, loseRight } = await loadAfterConflict(kind);
        const { onMerge, onDiscard } = panelSpy.props!;
        const callHeld = held === 'Ghép' ? onMerge : onDiscard;
        if (moment === 'trước khi hộp dựng lại') {
          await act(async () => {
            queryClient.setQueryData(LIST_KEY, [
              makeCalendar({ ...LATEST[kind], can_edit: false }),
            ]);
            expectSafe(hasPanel(), 'Hộp phải còn chưa dựng lại');
            callHeld();
            await Promise.resolve();
          });
          await waitForSafe(() => actionsOf(OWN).length === 0, 'Danh sách mới phải được dùng');
        } else {
          await loseRight();
          await act(async () => {
            callHeld();
            await Promise.resolve();
          });
        }
        expect(hasPanel()).toBe(false);
        expectSafe(alertHas('Chưa có bản mới nhất của lịch này'), 'Phải báo chưa có bản mới');
        expectDraft(kind);
        expect(button('Lưu').disabled).toBe(true);
        expectWrites(server, [WRITE_OF[kind]]);
      },
    );

    /** Nháp sau khi Ghép với bản 4: thêm phần của bản mới, giữ phần đã nhập. */
    const MERGED: Record<(typeof EDIT_KINDS)[number], DraftField[]> = {
      hours: DRAFT.hours.map(([name, value]) => [
        name,
        name === 'sla-calendar-saturday_end' ? '11:00' : value,
      ]),
      holidays: [
        ['sla-holiday-date-1', '2027-01-01'],
        ['sla-holiday-name-1', 'Tết Dương lịch'],
        ['sla-holiday-date-2', '2027-04-30'],
        ['sla-holiday-name-2', 'Ngày Thống nhất'],
        ...FROM_NOW,
      ],
    };

    it.each(
      EDIT_KINDS.flatMap((kind) =>
        ['đang tải', 'lỗi', 'bị đánh dấu cũ'].map((source) => ({ kind, source })),
      ),
    )(
      '[Hồi quy] $kind: đã tải bản mới mà danh sách $source thì bảng Ghép/Bỏ còn nguyên, Ghép được',
      async ({ kind, source }) => {
        const { server, queryClient } = await loadAfterConflict(kind);
        const state = () => queryClient.getQueryState(LIST_KEY);
        const get = createDeferred<WorkCalendarDto[]>();
        if (source === 'bị đánh dấu cũ') {
          await act(() =>
            queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' }),
          );
          expect(state()?.isInvalidated).toBe(true);
        } else {
          server.nextGets.push(() => get.promise);
          act(() => {
            void queryClient.refetchQueries({ queryKey: LIST_KEY });
          });
          await waitForSafe(() => state()?.fetchStatus === 'fetching', 'GET nền phải đang chờ');
        }
        if (source === 'lỗi') {
          await act(async () => {
            get.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
            await get.promise.catch(() => undefined);
          });
          await waitForSafe(() => state()?.status === 'error', 'GET nền phải lỗi');
        }
        expectDraft(kind);
        expectWrites(server, [WRITE_OF[kind]]);
        fireEvent.click(screen.getByTestId('stale-merge'));
        await waitForSafe(() => !hasPanel(), 'Ghép không có xung đột thì bảng phải đóng');
        expectSafeEqual(draftOf(), MERGED[kind], 'Nháp phải có đủ hai phần sau khi ghép');
        expectWrites(server, [WRITE_OF[kind]]);
      },
    );

    const REFUSED = KINDS.flatMap((kind) => [403, 404].map((status) => ({ kind, status })));

    it.each(REFUSED)(
      '$kind: lưu nhận $status thì báo lỗi ngay, còn nháp, tải lại danh sách đúng một lần',
      async ({ kind, status }) => {
        const server = startServer([makeCalendar()]);
        renderPage(AT_STATION);
        await openKind(kind);
        await fillDraft(kind);
        const reload = createDeferred<WorkCalendarDto[]>();
        server.nextGets.push(() => reload.promise);
        server.nextWrites.push(() => Promise.reject(refusal(status)));
        fireEvent.click(button('Lưu'));

        const message = status === 403 ? 'Bạn không có quyền' : 'Không tìm thấy dữ liệu yêu cầu';
        await waitForSafe(() => alertHas(message), 'Phải báo lỗi khi GET còn đang chờ');
        expect(server.gets).toBe(2);
        expectDraft(kind);
        expectSafe(!pageHas('raw refusal'), 'Không lộ lỗi thô');

        await act(async () => {
          reload.resolve(lockedList());
          await reload.promise;
        });
        await waitForSafe(() => actionsOf(OWN).length === 0, 'Danh sách mới phải được dùng');
        expectDraft(kind);
        expectSafe(alertHas(message), 'Câu lỗi phải còn sau khi tải lại');
        // Tạo lịch chỉ cần danh sách mới; hai hộp sửa cần lịch còn được sửa.
        expect(button('Lưu').disabled).toBe(kind !== 'create');
        expect(server.gets).toBe(2);
        expectWrites(server, [WRITE_OF[kind]]);
      },
    );

    it('lưu nhận 403 khi GET nền phát trước đó còn chờ: thay bằng GET mới, bản về muộn không được dùng', async () => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage(AT_STATION);
      await openKind('hours');
      await fillDraft('hours');
      const put = createDeferred<unknown>();
      server.nextWrites.push(() => put.promise);
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => server.writes.length === 1, 'PUT phải đang chờ');
      const old = createDeferred<WorkCalendarDto[]>();
      server.nextGets.push(() => old.promise);
      act(() => {
        void queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      await waitForSafe(() => server.gets === 2, 'GET nền phải đang chờ');
      server.calendars = lockedList();
      await act(async () => {
        put.reject(refusal(403));
        await put.promise.catch(() => undefined);
      });
      await waitForSafe(() => server.gets === 3, 'Phải phát GET mới thay GET nền');
      await waitForSafe(() => actionsOf(OWN).length === 0, 'Phải dùng danh sách mới');
      await act(async () => {
        old.resolve([makeCalendar()]);
        await old.promise;
      });
      expect(actionsOf(OWN)).toStrictEqual([]);
      expect(server.gets).toBe(3);
      expectDraft('hours');
      expect(button('Lưu').disabled).toBe(true);
      expectWrites(server, [WRITE_OF.hours]);
    });

    const SCOPE_CHANGES = ['trước khi lỗi về', 'trong lúc chờ cancelQueries'].flatMap((moment) =>
      [403, 404].map((status) => ({ moment, status })),
    );

    it.each(SCOPE_CHANGES)(
      'đổi phạm vi $moment ($status): GET của phạm vi mới không bị hủy, không bị đánh dấu cũ',
      async ({ moment, status }) => {
        const server = startServer([makeCalendar()]);
        let liveScope = 1;
        let updates = 0;
        const pending = createDeferred<{ status: 'error'; error: unknown }>();
        const original = slaQueries.useCalendarMutations;
        vi.spyOn(slaQueries, 'useCalendarMutations').mockImplementation(() => {
          const real = original();
          return {
            ...real,
            deps: { ...real.deps, getScopeGeneration: () => liveScope },
            update: () => {
              updates += 1;
              return pending.promise;
            },
          };
        });
        const { queryClient } = renderPage(AT_STATION);
        await openKind('hours');
        await fillDraft('hours');
        const cancelled = createDeferred<void>();
        let cancels = 0;
        const cancelQueries = queryClient.cancelQueries.bind(queryClient);
        vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters, options) => {
          await cancelQueries(filters, options);
          if (filters?.exact === true) {
            cancels += 1;
            await cancelled.promise;
          }
        });
        const fresh = createDeferred<WorkCalendarDto[]>();
        /** Khóa dựng lại cho phạm vi mới, GET của nó còn đang chờ. */
        const changeScope = () => {
          liveScope = 2;
          queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
          void queryClient
            .fetchQuery({ queryKey: LIST_KEY, queryFn: () => fresh.promise })
            .catch(() => undefined);
        };
        const refuse = () =>
          act(async () => {
            pending.resolve({ status: 'error', error: refusal(status) });
            await pending.promise;
          });
        fireEvent.click(button('Lưu'));
        if (moment === 'trước khi lỗi về') {
          act(changeScope);
          await refuse();
        } else {
          await refuse();
          await waitForSafe(() => cancels === 1, 'Phải đang chờ hủy GET');
          act(changeScope);
        }
        // Màn dựng lại thì mới theo dõi GET của phạm vi mới, như khi phiên đổi thật.
        await switchTo('en');
        await switchTo('vi');
        await act(async () => {
          cancelled.resolve();
          await cancelled.promise;
        });
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Đổi phạm vi phải đóng hộp');
        const state = () => queryClient.getQueryState(LIST_KEY);
        expect(state()?.fetchStatus).toBe('fetching');
        // GET về sẽ gỡ dấu cũ, nên phải kiểm trước khi nó về.
        expect(state()?.isInvalidated).toBe(false);
        expect(server.gets).toBe(1);
        await act(async () => {
          fresh.resolve([makeCalendar({ id: 77, weekday_end: '20:00' })]);
          await fresh.promise;
        });
        await waitForSafe(() => state()?.status === 'success', 'GET của phạm vi mới phải về');
        expect(state()?.fetchStatus).toBe('idle');
        expect(state()?.isInvalidated).toBe(false);
        expectSafeEqual(
          queryClient.getQueryData(LIST_KEY),
          [makeCalendar({ id: 77, weekday_end: '20:00' })],
          'Danh sách của phạm vi mới phải còn nguyên',
        );
        expect(server.gets).toBe(1);
        expect(updates).toBe(1);
        expectWrites(server, []);
        expect(screen.queryByRole('dialog')).toBeNull();
      },
    );

    it.each(KINDS)('%s: lưu nhận 500 thì không tải lại, giữ nháp, Lưu vẫn mở', async (kind) => {
      const server = startServer([makeCalendar()]);
      const { queryClient } = renderPage(AT_STATION);
      await openKind(kind);
      await fillDraft(kind);
      server.nextWrites.push(() =>
        Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500')),
      );
      fireEvent.click(button('Lưu'));
      await waitForSafe(() => alertHas('Máy chủ gặp sự cố'), 'Phải hiện câu lỗi');
      await waitForSafe(() => !button('Lưu').disabled, 'Lưu phải mở lại');
      expectDraft(kind);
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(false);
      expect(server.gets).toBe(1);
      expectWrites(server, [WRITE_OF[kind]]);
    });
  });
});
