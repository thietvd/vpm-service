/** Cột tên của cả ba bảng luôn hiện, không khai ở đây. */
export const CU01_COLUMNS = [
  'alias',
  'register_address',
  'email',
  'level',
  'active',
  'updated_at',
] as const;

/** Khai cột của cả hai bảng, vì lần lưu tùy chọn sẽ bỏ mọi cột không khai ở đây. */
export const CU02_COLUMNS = [
  'branches.address',
  'branches.type',
  'branches.cit_company',
  'branches.coordinates',
  'branches.updated_at',
  'contacts.gender',
  'contacts.title',
  'contacts.duty',
  'contacts.mobile_phone',
  'contacts.office_phone',
  'contacts.home_phone',
  'contacts.email',
  'contacts.updated_at',
] as const;
