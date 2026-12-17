import { EQUIPMENT_SENSITIVE_FIELDS } from '@vpm/shared';
import type { ColumnSpec } from '../../common/excel/excel-import.js';

export const EQUIPMENT_SENSITIVE_IMPORT_KEYS = new Set<string>([
  ...EQUIPMENT_SENSITIVE_FIELDS,
  'bios_password',
]);

export const EQUIPMENT_PRICE_KEY_SET = new Set<string>(EQUIPMENT_SENSITIVE_FIELDS);

export const EQUIPMENT_IMPORT_COLUMNS: readonly ColumnSpec[] = [
  { key: 'serial_no', header: 'Số seri (S/N)', required: true, textOnly: true },
  { key: 'terminal_no', header: 'Mã máy (Terminal No.)', required: false, textOnly: true },
  { key: 'equipment_type', header: 'Loại thiết bị', required: false },
  { key: 'model', header: 'Model', required: false },
  { key: 'manufacturer', header: 'Hãng sản xuất', required: false },
  { key: 'distributor', header: 'Nhà phân phối', required: false },
  { key: 'customer_name', header: 'Khách hàng', required: true },
  { key: 'branch_name', header: 'Chi nhánh', required: false },
  { key: 'branch_address', header: 'Địa chỉ chi nhánh', required: false },
  { key: 'branch_type', header: 'Loại chi nhánh', required: false },
  { key: 'station_name', header: 'Trạm dịch vụ', required: true },
  { key: 'equipment_status', header: 'Trạng thái thiết bị', required: false },
  { key: 'service_status', header: 'Trạng thái dịch vụ', required: false },
  { key: 'sla_level_name', header: 'Mức SLA', required: false },
  { key: 'contract_no', header: 'Số hợp đồng', required: false, textOnly: true },
  { key: 'install_date', header: 'Ngày lắp đặt', required: false },
  { key: 'service_date', header: 'Ngày dịch vụ', required: false },
  { key: 'relocation_date', header: 'Ngày di dời', required: false },
  { key: 'manufacture_date', header: 'Ngày sản xuất', required: false },
  { key: 'ship_date', header: 'Ngày xuất xưởng', required: false },
  { key: 'warranty_start', header: 'Ngày bắt đầu bảo hành', required: false },
  { key: 'warranty_end', header: 'Ngày kết thúc bảo hành', required: false },
  { key: 'software_version', header: 'Phiên bản phần mềm', required: false },
  { key: 'firmware_version', header: 'Phiên bản firmware', required: false },
  { key: 'os', header: 'Hệ điều hành', required: false },
  { key: 'os_version', header: 'Phiên bản hệ điều hành', required: false },
  { key: 'note', header: 'Ghi chú', required: false },
  { key: 'bios_password', header: 'Mật khẩu BIOS', required: false, verbatim: true },
  { key: 'list_price', header: 'Giá niêm yết', required: false },
  { key: 'sales_price', header: 'Giá bán', required: false },
  { key: 'settlement_price', header: 'Giá quyết toán', required: false },
  { key: 'cost_price', header: 'Giá vốn', required: false },
];

export function getEquipmentTemplateColumns(includeSensitive: boolean): ColumnSpec[] {
  if (includeSensitive) {
    return [...EQUIPMENT_IMPORT_COLUMNS];
  }
  return EQUIPMENT_IMPORT_COLUMNS.filter((c) => !EQUIPMENT_SENSITIVE_IMPORT_KEYS.has(c.key));
}

export function getEquipmentExportColumns(includeSensitive: boolean): ColumnSpec[] {
  return EQUIPMENT_IMPORT_COLUMNS.filter((c) => {
    if (c.key === 'bios_password') {
      return false;
    }
    if (!includeSensitive && EQUIPMENT_PRICE_KEY_SET.has(c.key)) {
      return false;
    }
    return true;
  });
}

export const MODULE_IMPORT_COLUMNS: readonly ColumnSpec[] = [
  {
    key: 'equipment_serial_no',
    header: 'Số seri thiết bị',
    aliases: ['Equipment S/N'],
    required: true,
    textOnly: true,
  },
  {
    key: 'sparepart_code',
    header: 'Mã linh kiện',
    aliases: ['Part No.'],
    required: true,
    textOnly: true,
  },
  {
    key: 'serial_no',
    header: 'Số seri module',
    required: false,
    textOnly: true,
  },
  {
    key: 'description',
    header: 'Mô tả',
    aliases: ['Part Description'],
    required: false,
  },
  {
    key: 'brand',
    header: 'Hãng',
    aliases: ['EQUIPMENT_BRAND'],
    required: false,
  },
  {
    key: 'model_type',
    header: 'Loại module',
    aliases: ['Module Type'],
    required: false,
  },
  {
    key: 'factory_serial_no',
    header: 'Số seri nhà máy',
    required: false,
  },
  {
    key: 'hardware_version',
    header: 'Phiên bản phần cứng',
    aliases: ['Hardware Version'],
    required: false,
  },
  {
    key: 'software_version',
    header: 'Phiên bản phần mềm',
    aliases: ['Software Version'],
    required: false,
  },
  {
    key: 'made_date',
    header: 'Ngày sản xuất',
    required: false,
  },
  {
    key: 'warranty_start',
    header: 'Ngày bắt đầu bảo hành',
    required: false,
  },
  {
    key: 'warranty_end',
    header: 'Ngày kết thúc bảo hành',
    required: false,
  },
];

export const CONTACT_IMPORT_COLUMNS: readonly ColumnSpec[] = [
  {
    key: 'equipment_serial_no',
    header: 'Số seri thiết bị',
    required: true,
    textOnly: true,
  },
  { key: 'name', header: 'Họ tên', required: true },
  { key: 'gender', header: 'Giới tính', required: true },
  { key: 'title', header: 'Chức danh', required: false },
  { key: 'duty', header: 'Nhiệm vụ', required: false },
  { key: 'office_phone', header: 'SĐT cơ quan', required: false },
  { key: 'mobile_phone', header: 'SĐT di động', required: true },
  { key: 'home_phone', header: 'SĐT nhà riêng', required: false },
  { key: 'email', header: 'Email', required: false },
];
