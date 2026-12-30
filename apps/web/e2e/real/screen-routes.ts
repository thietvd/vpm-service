/**
 * Đường dẫn của mọi màn cần đăng nhập, đúng mẫu như ở route. Bộ phân quyền lấy đường từ đây, còn
 * `management.test.tsx` so tập này với route thật: thêm route mà quên thêm ở đây thì kiểm thử đỏ.
 * Chỉ có dữ liệu thuần, không nhập gì.
 */
export const SCREEN_ROUTES = {
  'AUTH-02': '/tai-khoan',
  'AD-01': '/nguoi-dung',
  'AD-02': '/tram',
  'AD-03': '/danh-muc',
  'AD-04': '/cau-hinh',
  'AD-05': '/nhat-ky',
  'AD-06': '/nhom-ktv',
  'CU-01': '/khach-hang',
  'CU-02': '/khach-hang/:id',
  'EQ-01': '/thiet-bi',
  'EQ-02': '/thiet-bi/:id',
  'EQ-03': '/thiet-bi/nhap',
  'SLA-01': '/sla',
  'SLA-02': '/lich-lam-viec',
  'EM-01': '/hop-thu',
  'EM-01 chi tiết': '/hop-thu/:id',
  'EM-02': '/hang-doi-thu',
  'EM-03': '/kiem-tra-doc-thu',
  'EM-04': '/mau-email',
  'EM-04 chi tiết': '/mau-email/:id',
  'EM-05': '/giam-sat-thu',
} as const;

export type ScreenCode = keyof typeof SCREEN_ROUTES;
