import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { EquipmentDetailDto } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  buttons,
  currentPage,
  equipmentSession,
  NOT_HANDLED,
  openPage,
  pageShows,
  queryIs,
  refetchInBackground,
  settle,
  setupEquipmentTests,
} from '../../../test/helpers/equipment';
import {
  factOf,
  makeLog,
  makeModule,
  manyLogs,
  mockEquipmentDetailApi,
  type DetailMockOptions,
} from '../../../test/helpers/equipment-detail';
import { makeEquipmentDetail, PRICES, readyCatalogs } from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import type { FakeSessionController } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { useGetEquipment } from '../../queries/equipment-detail';
import { vpmTheme } from '../../theme/theme';
import { EquipmentPartsPanel, EquipmentTicketsPanel } from './EquipmentHistoryPanels';
import { EquipmentBasicPanel, EquipmentInstallPanel } from './EquipmentInfoPanels';
import { EquipmentLogPanel } from './EquipmentLogPanel';
import { EquipmentModulesPanel } from './EquipmentModulesPanel';

interface PanelContext {
  session?: FakeSessionController;
  queryClient?: QueryClient;
}

function renderPanels(
  panels: ReactNode,
  { session = equipmentSession(), queryClient = createTestQueryClient() }: PanelContext = {},
) {
  const Wrapper = session.createWrapper(queryClient);
  render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>{panels}</Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
  return { session, queryClient };
}

const BASIC = 'equipment-basic';
const INSTALL = 'equipment-install';
const VIEW_BIOS = 'Xem mật khẩu BIOS';
const panelHasButton = (panelTestId: string, name: string) =>
  within(screen.getByTestId(panelTestId)).queryAllByRole('button', { name }).length === 1;

function renderBasic(
  overrides: Partial<EquipmentDetailDto> = {},
  { showBios = false, onReadBios = () => {} } = {},
) {
  return renderPanels(
    <EquipmentBasicPanel
      equipment={makeEquipmentDetail(overrides)}
      {...readyCatalogs()}
      showBios={showBios}
      onReadBios={onReadBios}
    />,
  );
}

/** Mỗi mục: nhãn và giá trị phải hiện. */
function expectFacts(panelTestId: string, facts: readonly (readonly [string, string])[]): void {
  for (const [label, value] of facts) {
    expectSafe(factOf(panelTestId, label) === value, 'Mỗi mục của khối phải hiện đúng giá trị');
  }
}

describe('Khối cơ bản và lắp đặt', () => {
  setupEquipmentTests();

  it('13-1: khối cơ bản hiện đủ mục, mã danh mục ra nhãn', () => {
    renderBasic({
      manufacturer: 'Hãng Mẫu',
      distributor: 'Phân Phối Mẫu',
      software_version: 'SW-1',
      firmware_version: 'FW-2',
      os: 'WINXP',
      os_version: 'SP3',
      note: 'Ghi chú mẫu',
    });

    expectFacts(BASIC, [
      ['Số S/N', 'SN-0101'],
      ['Terminal No.', '00101'],
      ['Loại máy', 'Máy I60XL'],
      ['Dòng máy', 'Dòng VTM'],
      ['Model', 'Model Mẫu'],
      ['Hãng sản xuất', 'Hãng Mẫu'],
      ['Nhà phân phối', 'Phân Phối Mẫu'],
      ['Khách hàng', 'Khách Hai Mươi'],
      ['Chi nhánh', 'Nhánh Một'],
      ['Trạm', 'Trạm Cha'],
      ['Trạng thái thiết bị', 'Đang sử dụng'],
      ['Trạng thái dịch vụ', 'Đang phục vụ'],
      ['Mức SLA', 'Mức Bốn'],
      ['Số hợp đồng', 'HD-0101'],
      ['Phiên bản phần mềm', 'SW-1'],
      ['Phiên bản firmware', 'FW-2'],
      ['Hệ điều hành', 'Hệ cũ'],
      ['Phiên bản hệ điều hành', 'SP3'],
      ['Số module', '3'],
      ['Ghi chú', 'Ghi chú mẫu'],
      ['Cập nhật lúc', '20/12/2026 15:00'],
    ]);
  });

  it('13-1: mục trống ra dấu gạch hoặc câu riêng', () => {
    renderBasic({
      terminal_no: null,
      equipment_line: null,
      model: null,
      branch_id: null,
      branch: null,
      equipment_status: null,
      service_status: null,
      sla_level_id: null,
      sla_level: null,
      contract_no: null,
    });

    expectFacts(BASIC, [
      ['Terminal No.', '—'],
      ['Dòng máy', '—'],
      ['Model', '—'],
      ['Hãng sản xuất', '—'],
      ['Nhà phân phối', '—'],
      ['Chi nhánh', '—'],
      ['Trạng thái thiết bị', 'Chưa khai trạng thái'],
      ['Trạng thái dịch vụ', '—'],
      ['Mức SLA', 'Chưa có mức SLA'],
      ['Số hợp đồng', '—'],
      ['Phiên bản phần mềm', '—'],
      ['Phiên bản firmware', '—'],
      ['Hệ điều hành', '—'],
      ['Phiên bản hệ điều hành', '—'],
      ['Ghi chú', '—'],
    ]);
  });

  it('13-1: số module 0 hiện 0, không phải dấu gạch', () => {
    renderBasic({ module_count: 0 });
    expectFacts(BASIC, [['Số module', '0']]);
  });

  it('13-1: khối cơ bản có bản tiếng Anh', async () => {
    renderBasic({ equipment_status: null, sla_level_id: null, sla_level: null });
    await act(() => i18n.changeLanguage('en'));

    expectSafe(
      screen.getByTestId(BASIC).querySelector('h2')?.textContent === 'Basic information',
      'Tiêu đề khối phải có bản tiếng Anh',
    );
    expectFacts(BASIC, [
      ['Machine type', 'I60XL machine'],
      ['Machine line', 'VTM line'],
      ['Equipment status', 'Status not set'],
      ['SLA level', 'No SLA level'],
    ]);
  });

  it('13-1: khối lắp đặt hiện năm ngày và một dòng bảo hành', () => {
    renderPanels(
      <EquipmentInstallPanel
        equipment={makeEquipmentDetail({
          install_date: '2025-01-02',
          service_date: '2025-02-03',
          relocation_date: '2025-03-04',
          manufacture_date: '2024-04-05',
          ship_date: '2024-05-06',
          warranty_start: '2025-12-05',
          warranty_end: '2026-12-06',
        })}
      />,
    );

    expectFacts(INSTALL, [
      ['Ngày lắp đặt', '02/01/2025'],
      ['Ngày bắt đầu dịch vụ', '03/02/2025'],
      ['Ngày di dời', '04/03/2025'],
      ['Ngày sản xuất', '05/04/2024'],
      ['Ngày xuất hàng', '06/05/2024'],
      ['Bảo hành', '05/12/2025 – 06/12/2026'],
    ]);
  });

  it.each([
    ['trống cả hai đầu', null, null, '—'],
    ['thiếu ngày hết', '2025-12-05', null, '05/12/2025 – —'],
    ['thiếu ngày đầu', null, '2026-12-06', '— – 06/12/2026'],
  ])('13-1: bảo hành %s', (_name, start, end, expected) => {
    renderPanels(
      <EquipmentInstallPanel
        equipment={makeEquipmentDetail({ warranty_start: start, warranty_end: end })}
      />,
    );
    expectFacts(INSTALL, [
      ['Ngày lắp đặt', '—'],
      ['Bảo hành', expected],
    ]);
  });

  it.each([
    [true, 'Đã đặt'],
    [false, 'Chưa đặt'],
  ])('13-4: được xem BIOS thì có dòng chỉ báo và nút xem (%s)', (hasPassword, state) => {
    const onReadBios = vi.fn();
    renderBasic({ has_bios_password: hasPassword }, { showBios: true, onReadBios });

    expectFacts(BASIC, [['Mật khẩu BIOS', state]]);
    expectSafe(panelHasButton(BASIC, VIEW_BIOS), 'Phải có nút xem mật khẩu BIOS');
    fireEvent.click(within(screen.getByTestId(BASIC)).getByRole('button', { name: VIEW_BIOS }));
    expectSafe(onReadBios.mock.calls.length === 1, 'Bấm nút phải báo cho trang đúng một lần');
  });

  it('13-4: không được xem BIOS thì không có gì về BIOS, dù máy có mật khẩu', () => {
    renderBasic({ has_bios_password: true }, { showBios: false });

    expectFacts(BASIC, [['Số S/N', 'SN-0101']]);
    const text = screen.getByTestId(BASIC).textContent ?? '';
    expectSafe(!/bios/i.test(text), 'Khối cơ bản không được nhắc tới BIOS');
    expectSafe(!text.includes('Đã đặt'), 'Khối cơ bản không được lộ máy có mật khẩu');
    expectSafe(
      within(screen.getByTestId(BASIC)).queryAllByRole('button').length === 0,
      'Khối cơ bản không được có nút',
    );
  });
});

const DETAIL_PATH = '/equipment/101';
const DETAIL_KEY = ['equipment', 'getEquipment', 5, 101];
const SERVER_ERROR = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';

/** Như trang: có chi tiết rồi mới dựng các khối, và chi tiết vẫn đang được theo dõi. */
function DetailSource({ children }: { children: ReactNode }) {
  const { data } = useGetEquipment(101);
  return data === undefined ? null : children;
}

/** Dựng cả ba khối tự đọc và chờ mọi khối hiện xong. */
async function renderReading(options: DetailMockOptions = {}, context: PanelContext = {}) {
  const api = mockEquipmentDetailApi(options);
  const view = renderPanels(
    <DetailSource>
      <EquipmentModulesPanel equipmentId={101} />
      <EquipmentTicketsPanel equipmentId={101} />
      <EquipmentLogPanel equipmentId={101} />
    </DetailSource>,
    context,
  );
  await waitForSafe(
    () => screen.queryByTestId('equipment-log') !== null,
    'Có chi tiết thì phải dựng các khối',
  );
  await settle();
  return { ...api, ...view };
}

const panelText = (testId: string) => screen.getByTestId(testId).textContent ?? '';
const retryIn = (testId: string) =>
  within(screen.getByTestId(testId)).queryByRole('button', { name: 'Thử lại' });

const MODULE_CANARY = 'LK-CANARY-1';
const LOG_CANARY = 'GIA-TRI-CANARY-1';
/** Ba khối tự đọc. `shown` là chữ hiện khi khối đọc xong. */
const READING_PANELS = [
  {
    name: 'module',
    testId: 'equipment-modules',
    path: '/equipment/101/modules',
    key: ['equipment', 'getEquipmentModules', 5, 101],
    shown: MODULE_CANARY,
  },
  {
    name: 'ticket',
    testId: 'equipment-tickets',
    path: '/equipment/101/tickets',
    key: ['equipment', 'getEquipmentTickets', 5, 101, { page: 1, page_size: 20 }],
    shown: 'Chưa có ticket nào.',
  },
  {
    name: 'nhật ký',
    testId: 'equipment-log',
    path: '/equipment/101/log',
    key: ['equipment', 'getEquipmentLog', 5, 101, { page: 1, page_size: 20 }],
    shown: LOG_CANARY,
  },
];
const READING_DATA: DetailMockOptions = {
  modules: [makeModule({ sparepart_code: MODULE_CANARY })],
  log: [makeLog({ new_value: LOG_CANARY })],
};

describe('Khối module, ticket, linh kiện', () => {
  setupEquipmentTests();

  it('13-5: cây module ba tầng đúng cha con', async () => {
    await renderReading({
      modules: [
        makeModule({
          id: 1,
          children: [
            makeModule({
              id: 2,
              parent_id: 1,
              children: [makeModule({ id: 3, parent_id: 2 })],
            }),
            makeModule({ id: 4, parent_id: 1 }),
          ],
        }),
        makeModule({ id: 5 }),
      ],
    });

    const items = Array.from(document.querySelectorAll('li[data-module-id]'));
    const parentOf = (item: Element) =>
      item.parentElement?.closest('li')?.getAttribute('data-module-id') ?? 'gốc';
    expectSafe(
      items.map((item) => `${item.getAttribute('data-module-id')}<${parentOf(item)}`).join() ===
        '1<gốc,2<1,3<2,4<1,5<gốc',
      'Mỗi module phải nằm đúng dưới module cha',
    );
  });

  it('13-5: module hiện đủ trường, trừ mã ticket', async () => {
    await renderReading({
      modules: [
        makeModule({
          description: 'Mô tả mẫu',
          brand: 'Hãng LK',
          model_type: 'Kiểu LK',
          serial_no: 'MS-1',
          factory_serial_no: 'MF-1',
          hardware_version: 'HW-1',
          software_version: 'SW-9',
          made_date: '2024-02-03',
          warranty_start: '2025-01-02',
          warranty_end: '2027-01-02',
          ticket_id: 776655,
        }),
      ],
    });

    expectFacts('equipment-modules', [
      ['Mã linh kiện', 'LK-1'],
      ['Mô tả', 'Mô tả mẫu'],
      ['Hãng', 'Hãng LK'],
      ['Kiểu', 'Kiểu LK'],
      ['Số S/N', 'MS-1'],
      ['S/N nhà máy', 'MF-1'],
      ['Phiên bản phần cứng', 'HW-1'],
      ['Phiên bản phần mềm', 'SW-9'],
      ['Ngày sản xuất', '03/02/2024'],
      ['Bảo hành', '02/01/2025 – 02/01/2027'],
    ]);
    expectSafe(!pageShows('776655'), 'Không hiện mã ticket của module');
  });

  it('13-5: trường trống của module ra dấu gạch', async () => {
    await renderReading({ modules: [makeModule()] });
    expectFacts('equipment-modules', [
      ['Mô tả', '—'],
      ['Hãng', '—'],
      ['Kiểu', '—'],
      ['Số S/N', '—'],
      ['S/N nhà máy', '—'],
      ['Phiên bản phần cứng', '—'],
      ['Phiên bản phần mềm', '—'],
      ['Ngày sản xuất', '—'],
      ['Bảo hành', '—'],
    ]);
  });

  it('13-1: khối trống có câu riêng, có bản tiếng Anh', async () => {
    await renderReading();
    const emptyTexts = () =>
      ['equipment-modules', 'equipment-tickets', 'equipment-log'].map(panelText).join('|');

    expectSafe(
      emptyTexts() ===
        [
          'Cây moduleMáy chưa có dữ liệu module.',
          'Lịch sử ticketChưa có ticket nào.',
          'Nhật ký thay đổiCột hiển thịChưa có thay đổi nào.',
        ].join('|'),
      'Khối trống phải có câu riêng',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      emptyTexts() ===
        [
          'Module treeThis machine has no module data.',
          'Ticket historyNo tickets yet.',
          'Change logVisible columnsNo changes yet.',
        ].join('|'),
      'Câu của khối trống phải có bản tiếng Anh',
    );
  });

  it('13-3: khối linh kiện có câu báo và không gọi API nào', async () => {
    const { requests } = mockEquipmentDetailApi();
    renderPanels(<EquipmentPartsPanel />);
    await settle();

    expectSafe(
      panelText('equipment-parts').includes('Chưa có dữ liệu. Phần này có từ giai đoạn 3.'),
      'Khối linh kiện phải báo chưa có dữ liệu',
    );
    expectSafe(requests.length === 0, 'Khối linh kiện không được gọi API');
  });
});

describe('Khối nhật ký', () => {
  setupEquipmentTests();

  const LOG_PATH = '/equipment/101/log';
  const logHeaders = () =>
    Array.from(
      screen.getByTestId('equipment-log').querySelectorAll('th'),
      (item) => item.textContent,
    ).join('|');
  const logIds = () =>
    screen.queryAllByTestId('audit-log-row').map((row) => Number(row.dataset['auditId']));
  const logCell = (id: number, column: string) =>
    document.querySelector(`[data-audit-id="${id}"] [data-audit-col="${column}"]`)?.textContent;

  it('13-6: không có cột mã đối tượng', async () => {
    await renderReading({ log: [makeLog({ entity_id: 'MA-DOI-TUONG-1' })] });
    expectSafe(
      logHeaders() === 'Thời điểm|Người thực hiện|Nguồn|Thực thể|Trường|Giá trị cũ|Giá trị mới',
      'Nhật ký phải có đúng bảy cột',
    );
    expectSafe(!pageShows('MA-DOI-TUONG-1'), 'Không hiện mã đối tượng');
  });

  it('13-6: mỗi trang 20 dòng, chỉ gửi trang và cỡ trang', async () => {
    const { gets } = await renderReading({ log: manyLogs(21) });
    expectExactIdSet(
      logIds(),
      Array.from({ length: 20 }, (_, index) => index + 1),
      'Trang đầu của nhật ký',
      { ordered: true },
    );

    await openPage(2);
    await waitForSafe(() => logIds().join() === '21', 'Trang 2 phải còn một dòng');
    expectSafe(gets(LOG_PATH).length === 2, 'Mỗi trang đọc đúng một lần');
    expectSafe(
      queryIs(gets(LOG_PATH)[0]?.query, { page: 1, page_size: 20 }) &&
        queryIs(gets(LOG_PATH)[1]?.query, { page: 2, page_size: 20 }),
      'Nhật ký chỉ được gửi trang và cỡ trang',
    );
  });

  it('13-6: cột hiện theo tùy chọn đã lưu của bảng nhật ký', async () => {
    await renderReading({
      log: [makeLog()],
      handler: ({ method, path }) =>
        method === 'GET' && path === '/me/preferences'
          ? {
              screen_code: 'EQ-02',
              columns_json: ['contacts.title', 'log.at', 'log.field'],
              filters_json: null,
            }
          : NOT_HANDLED,
    });
    expectSafe(logHeaders() === 'Thời điểm|Trường', 'Nhật ký phải theo cột đã lưu của nó');
  });

  const logKey = (page: number) => [
    'equipment',
    'getEquipmentLog',
    5,
    101,
    { page, page_size: 20 },
  ];
  const PAGE_TWO = Array.from({ length: 20 }, (_, index) => index + 21).join();
  /** Đứng ở trang 3 thì dòng cuối mất, đọc lại xong khối phải lùi về trang 2. */
  async function shrinkFromPageThree() {
    const log = manyLogs(41);
    const { queryClient, session } = await renderReading({ log });
    await openPage(3);
    await waitForSafe(() => logIds().join() === '41', 'Phải tới được trang 3');
    log.pop();
    act(() => refetchInBackground(queryClient, logKey(3)));
    await waitForSafe(() => logIds().join() === PAGE_TWO, 'Phải về trang cuối còn lại');
    return { log, queryClient, session };
  }

  it('13-6: trang vượt trang cuối thì về trang cuối', async () => {
    await shrinkFromPageThree();
    expectSafe(currentPage() === '2', 'Phải ở trang 2');
  });

  it('13-6: nhật ký dài lại thì mở được trang 3, không bị tổng cũ trong cache đẩy về trang 2', async () => {
    const { log, queryClient } = await shrinkFromPageThree();
    log.push(makeLog({ id: 41 }));
    act(() => refetchInBackground(queryClient, logKey(2)));
    await openPage(3);
    await settle();
    expectSafe(logIds().join() === '41' && currentPage() === '3', 'Phải ở lại trang 3');
  });

  it('13-6: tổng trong cache đã bị đánh dấu cũ, phiên chưa sẵn sàng để đọc lại thì chưa lùi trang', async () => {
    const { log, queryClient, session } = await shrinkFromPageThree();
    log.push(makeLog({ id: 41 }));
    act(() => refetchInBackground(queryClient, logKey(2)));
    await waitForSafe(() => buttons('Trang 3').length === 1, 'Trang 2 phải biết có trang 3');
    await act(() => queryClient.invalidateQueries({ queryKey: logKey(3), exact: true }));
    act(() => session.update({ isRevalidating: true }));
    await openPage(3);
    await settle();
    act(() => session.update({ isRevalidating: false }));
    await settle();
    expectSafe(logIds().join() === '41' && currentPage() === '3', 'Phải ở lại trang 3');
  });

  it('13-6b: [Hồi quy] dòng đổi giá hiện đúng dữ liệu máy chủ trả, không lọc dòng nào', async () => {
    await renderReading({
      log: [
        makeLog({
          id: 11,
          field: 'list_price',
          old_value: String(PRICES.settlement_price),
          new_value: String(PRICES.cost_price),
        }),
        makeLog({ id: 12, field: 'cost_price', old_value: '***', new_value: '***' }),
        makeLog({ id: 13 }),
      ],
    });

    expectExactIdSet(logIds(), [11, 12, 13], 'Dòng nhật ký', { ordered: true });
    expectSafe(
      logCell(11, 'old_value') === '99.5' && logCell(11, 'new_value') === '12.25',
      'Dòng đổi giá phải hiện cả giá trị cũ và mới',
    );
    expectSafe(
      logCell(12, 'old_value') === '***' && logCell(12, 'new_value') === '***',
      'Dòng máy chủ đã che phải hiện dấu che',
    );
    expectSafe(
      screen.getByTestId('audit-table-total').textContent === 'Tổng 3 bản ghi',
      'Tổng số phải đúng như máy chủ trả',
    );
  });
});

describe('Ba khối tự đọc nguồn', () => {
  setupEquipmentTests();

  it.each(READING_PANELS)(
    '13-7: khối $name lỗi 500 thì chỉ khối đó báo lỗi, thử lại chỉ gọi khối đó',
    async ({ testId, path, shown }) => {
      let isFailing = true;
      const { requests } = await renderReading({
        ...READING_DATA,
        handler: (request) => {
          if (request.path === path && isFailing) throw apiError(500, 'INTERNAL_ERROR');
          return NOT_HANDLED;
        },
      });

      expectSafe(panelText(testId).includes(SERVER_ERROR), 'Khối lỗi phải hiện câu lỗi');
      for (const other of READING_PANELS.filter((item) => item.testId !== testId)) {
        expectSafe(panelText(other.testId).includes(other.shown), 'Khối khác phải còn nguyên');
      }

      isFailing = false;
      const before = requests.length;
      fireEvent.click(retryIn(testId)!);
      await waitForSafe(() => panelText(testId).includes(shown), 'Thử lại phải hiện dữ liệu');
      await settle();
      expectSafe(
        requests
          .slice(before)
          .map((item) => `${item.method} ${item.path}`)
          .join() === `GET ${path}`,
        'Thử lại chỉ được gọi đúng nguồn của khối',
      );
    },
  );

  it.each(READING_PANELS)(
    '13-7: khối $name lỗi, phiên chưa sẵn sàng thì thử lại không gửi GET',
    async ({ testId, path }) => {
      const { requests, session } = await renderReading({
        ...READING_DATA,
        handler: (request) => {
          if (request.path === path) throw apiError(500, 'INTERNAL_ERROR');
          return NOT_HANDLED;
        },
      });
      expectSafe(retryIn(testId) !== null, 'Khối lỗi phải có nút thử lại');

      act(() => session.update({ isRevalidating: true }));
      const before = requests.length;
      fireEvent.click(retryIn(testId)!);
      await settle();
      expectSafe(requests.length === before, 'Phiên chưa sẵn sàng không được gửi GET');
    },
  );

  const FORBIDDEN = 'Bạn không có quyền thực hiện thao tác này.';

  it.each(READING_PANELS)(
    '13-8: khối $name nhận 403 sau khi đã hiện thì xóa dữ liệu và đọc lại chi tiết đúng một lần',
    async ({ testId, path, key, shown }) => {
      let isDenied = false;
      const { gets, queryClient } = await renderReading({
        ...READING_DATA,
        handler: (request) => {
          if (request.path === path && isDenied) throw apiError(403, 'FORBIDDEN');
          return NOT_HANDLED;
        },
      });
      expectSafe(panelText(testId).includes(shown), 'Khối phải hiện dữ liệu trước đã');
      expectSafe(queryClient.getQueryData(key) !== undefined, 'Khối phải đọc đúng khóa');
      const before = gets(DETAIL_PATH).length;

      isDenied = true;
      act(() => refetchInBackground(queryClient, key));
      await waitForSafe(() => panelText(testId).includes(FORBIDDEN), 'Khối phải báo bị từ chối');
      await settle();

      expectSafe(!pageShows(shown), 'Dữ liệu cũ không được còn trên màn');
      expectSafe(queryClient.getQueryData(key) === undefined, 'Cache không được giữ dữ liệu cũ');
      expectSafe(gets(DETAIL_PATH).length === before + 1, 'Phải đọc lại chi tiết đúng một lần');
      expectSafe(
        queryClient.getQueryState(DETAIL_KEY)?.status === 'success',
        'Chi tiết phải còn nguyên khi chỉ khối bị từ chối',
      );
    },
  );

  it.each(READING_PANELS)(
    '13-8: [Hồi quy] khối $name bị từ chối rồi thử lại gặp lỗi 500 thì dữ liệu cũ không hiện lại',
    async ({ testId, path, key, shown }) => {
      let failure: [number, string] | null = null;
      const { queryClient } = await renderReading({
        ...READING_DATA,
        handler: (request) => {
          if (request.path === path && failure !== null) throw apiError(...failure);
          return NOT_HANDLED;
        },
      });
      expectSafe(panelText(testId).includes(shown), 'Khối phải hiện dữ liệu trước đã');

      failure = [403, 'FORBIDDEN'];
      act(() => refetchInBackground(queryClient, key));
      await waitForSafe(() => panelText(testId).includes(FORBIDDEN), 'Khối phải báo bị từ chối');

      failure = [500, 'INTERNAL_ERROR'];
      fireEvent.click(retryIn(testId)!);
      expectSafe(!pageShows(shown), 'Đang đọc lại không được hiện dữ liệu cũ');
      await waitForSafe(() => panelText(testId).includes(SERVER_ERROR), 'Khối phải báo lỗi mới');
      expectSafe(!pageShows(shown), 'Đọc lại lỗi không được hiện dữ liệu cũ');
    },
  );
});
