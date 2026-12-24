import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { EquipmentDetailDto } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { equipmentSession, setupEquipmentTests } from '../../../test/helpers/equipment';
import { factOf } from '../../../test/helpers/equipment-detail';
import { makeEquipmentDetail, readyCatalogs } from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import type { FakeSessionController } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { EquipmentBasicPanel, EquipmentInstallPanel } from './EquipmentInfoPanels';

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
    expectSafe(factOf(panelTestId, label) === value, `Mục "${label}" phải hiện đúng giá trị`);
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
