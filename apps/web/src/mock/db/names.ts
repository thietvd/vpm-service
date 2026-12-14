import type { SignatureStage } from '@vpm/shared';

export const STATION_SPECS = [
  {
    id: 1,
    name: 'Trạm Miền Bắc',
    code: 'MB',
    province: 'Hà Nội',
    city: 'Hà Nội',
    streets: [
      'Đường Mẫu Bắc 01, Quận Hoàn Kiếm, Hà Nội',
      'Đường Mẫu Bắc 02, Quận Ba Đình, Hà Nội',
      'Đường Mẫu Bắc 03, Quận Cầu Giấy, Hà Nội',
      'Đường Mẫu Bắc 04, Quận Đống Đa, Hà Nội',
      'Đường Mẫu Bắc 05, Quận Hai Bà Trưng, Hà Nội',
      'Đường Mẫu Bắc 06, Quận Thanh Xuân, Hà Nội',
      'Đường Mẫu Bắc 07, Quận Nam Từ Liêm, Hà Nội',
    ],
  },
  {
    id: 2,
    name: 'Trạm Miền Trung',
    code: 'MT',
    province: 'Đà Nẵng',
    city: 'Đà Nẵng',
    streets: [
      'Đường Mẫu Trung 01, Quận Hải Châu, Đà Nẵng',
      'Đường Mẫu Trung 02, Quận Thanh Khê, Đà Nẵng',
      'Đường Mẫu Trung 03, Quận Sơn Trà, Đà Nẵng',
      'Đường Mẫu Trung 04, Quận Ngũ Hành Sơn, Đà Nẵng',
      'Đường Mẫu Trung 05, Quận Cẩm Lệ, Đà Nẵng',
      'Đường Mẫu Trung 06, Thành phố Huế, Thừa Thiên Huế',
      'Đường Mẫu Trung 07, Thành phố Nha Trang, Khánh Hòa',
    ],
  },
  {
    id: 3,
    name: 'Trạm Miền Nam',
    code: 'MN',
    province: 'TP. Hồ Chí Minh',
    city: 'TP. Hồ Chí Minh',
    streets: [
      'Đường Mẫu Nam 01, Quận 1, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 02, Quận 3, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 03, Quận 5, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 04, Quận 7, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 05, Quận Bình Thạnh, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 06, Thành phố Thủ Đức, TP. Hồ Chí Minh',
      'Đường Mẫu Nam 07, Thành phố Biên Hòa, Đồng Nai',
    ],
  },
] as const;

export const CUSTOMER_SPECS: readonly {
  id: number;
  name: string;
  alias: string;
  emailDomainPrefix: string;
  signature_stage: SignatureStage;
}[] = [
  {
    id: 1,
    name: 'Ngân hàng A',
    alias: 'NHA',
    emailDomainPrefix: 'tms.nha',
    signature_stage: 'BOTH',
  },
  {
    id: 2,
    name: 'Ngân hàng B',
    alias: 'NHB',
    emailDomainPrefix: 'tms.nhb',
    signature_stage: 'BEFORE_SUBMIT',
  },
  {
    id: 3,
    name: 'Ngân hàng C',
    alias: 'NHC',
    emailDomainPrefix: 'tms.nhc',
    signature_stage: 'AT_APPROVAL',
  },
] as const;

export const EQUIPMENT_TYPES = ['VTM', 'ATM', 'CDM', 'CRS'] as const;

export const SYNTHETIC_MODELS: Record<(typeof EQUIPMENT_TYPES)[number], readonly string[]> = {
  VTM: ['VPM-V100', 'VPM-V200'],
  ATM: ['VPM-A100', 'VPM-A200'],
  CDM: ['VPM-C100', 'VPM-C200'],
  CRS: ['VPM-R100', 'VPM-R200'],
};

export const FAULT_DESCRIPTIONS = [
  'Màn hình cảm ứng không phản hồi thao tác chạm',
  'Kẹt tiền tại khay trả tiền mặt số 2',
  'Đầu đọc thẻ từ báo lỗi không nhận thẻ',
  'Máy in hóa đơn hết giấy kéo và báo kẹt cảm biến',
  'Mất kết nối mạng nội bộ với hệ thống giám sát',
  'Cụm nhận tiền mặt báo lỗi cảm biến đường dẫn',
  'Bàn phím mã hóa EPP không nhận tín hiệu',
  'Cửa két phụ báo trạng thái mở bất thường',
  'Thiết bị khởi động lại liên tục khi giao dịch',
  'Bảo trì định kỳ vệ sinh cụm đọc thẻ và khay tiền',
] as const;

export const PROBLEM_DESCRIPTIONS = [
  'Cảm biến đường dẫn tiền bám bụi gây dừng giao dịch',
  'Cáp tín hiệu màn hình cảm ứng lỏng tại đầu nối',
  'Bánh răng kéo giấy máy in hóa đơn bị mòn',
  'Đầu đọc thẻ bẩn làm giảm độ nhạy khi đọc chip',
  'Nguồn cấp phụ dao động khiến cụm mô-đun ngắt đột ngột',
  'Bộ phận nạp tiền lệch trục dẫn hướng',
] as const;

export const SERVICE_DETAILS = [
  'Vệ sinh toàn bộ cụm cảm biến, kiểm tra chạy thử 10 giao dịch ổn định',
  'Thay mới linh kiện hỏng, hiệu chuẩn lại hệ thống và bàn giao chi nhánh',
  'Cố định lại cáp kết nối, kiểm tra điện áp và xác nhận máy hoạt động bình thường',
  'Bảo dưỡng định kỳ, làm sạch đầu đọc thẻ và cập nhật cấu hình kiểm tra',
] as const;

export const SPAREPART_SAMPLES = [
  { code: 'SP-SENS-01', description: 'Cảm biến đường dẫn tiền mặt', module_level: 'Level 1' },
  {
    code: 'SP-ROLL-02',
    description: 'Con lăn kéo giấy máy in hóa đơn',
    module_level: 'Consumable',
  },
  { code: 'SP-CABL-03', description: 'Cáp kết nối màn hình cảm ứng', module_level: 'Level 1' },
  { code: 'SP-CARD-04', description: 'Cụm đầu đọc thẻ chip/từ', module_level: 'Level 2' },
] as const;

export const SAMPLE_SIGN_PATH_ENG = 'M 40 160 L 110 85 L 170 145 L 250 95 L 320 130';
export const SAMPLE_SIGN_PATH_CUSTOMER = 'M 60 150 L 140 90 L 210 155 L 290 105 L 360 140';

export function maskedPhone(seq: number): string {
  const tail = String(100 + (seq % 900)).padStart(3, '0');
  return `09xx xxx ${tail}`;
}
